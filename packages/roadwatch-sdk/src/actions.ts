import {protocol, requireInput, RoadWatchError, safeError} from './errors.js';
import {consume} from './stream.js';
import {active, deadline, type Transport} from './transport.js';
import type {
  ActionDecision, ActionFields, ActionSubmission, CheckResult, RequestOptions, RoadWatchClient,
  Submitted, SwarmOverview,
} from './types.js';
import {equal, is, record, sessionPath} from './validation.js';

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

// Keep the V0.10.7 decision facts, excluding presentation, sample time and
// unrelated raw events. No pending work can be inferred from an order alone.
function basis(view: SwarmOverview): ActionDecision | null {
  const {session_id, incident_id, status, mission_binding, provenance, initial_risk, assessment,
    evidence, work_order, pending_action, next_step, hazard_verification, device_verification} = view;
  if (!pending_action || next_step.owner !== 'operator') return null;
  if (status !== 'waiting_human' && status !== 'waiting_evidence' && status !== 'needs_review') return null;
  return {session_id, incident_id, status, mission_binding, provenance, initial_risk, assessment,
    evidence, work_order, pending_action, owner:next_step.owner, required_inputs:next_step.required_inputs,
    hazard_verification, device_verification};
}

function validate(decision: ActionDecision, fields: ActionFields) {
  requireInput(record(fields) && Object.keys(fields).every(k => ['action','note','evidence_refs'].includes(k)));
  const {action, note, evidence_refs} = fields;
  const {actions, interrupt_id, expected_version, work_order_id} = decision.pending_action;
  const photo = action === 'feedback' || action === 'supply_photo';
  const withOrder = decision.status === 'waiting_human';
  requireInput(typeof action === 'string' && actions.includes(action) && interrupt_id &&
    typeof note === 'string' && note.trim() && [...note].length <= 2000);
  requireInput(equal(decision.required_inputs[action], photo ? ['note','evidence_refs'] : ['note']));
  if (withOrder) {
    requireInput(work_order_id && work_order_id === decision.work_order?.order_id &&
      expected_version === decision.work_order.version);
  } else requireInput(!work_order_id && expected_version === undefined);

  let refs: string[] | undefined;
  if (photo) {
    requireInput(Array.isArray(evidence_refs) && evidence_refs.length > 0);
    refs = [...evidence_refs];
    requireInput(new Set(refs).size === refs.length && refs.every(ref =>
      is('EvidenceId', ref) && !decision.evidence.photos.some(p => p.id === ref)));
  } else requireInput(evidence_refs === undefined);
  return {interrupt_id, action, note, ...(refs && {evidence_refs:refs}),
    ...(withOrder && {work_order_id, expected_version})};
}

interface Pending {
  readonly body: string;
  busy: boolean;
}

export function actions(http: Transport, swarm: RoadWatchClient['swarm']): RoadWatchClient['actions'] {
  const {overview, get} = swarm;
  let decisions = new WeakMap<ActionDecision, string>();
  let pending = new WeakMap<ActionSubmission, Pending>();
  if (!http.lifetime.aborted) http.lifetime.addEventListener('abort', () => {
    decisions = new WeakMap();
    pending = new WeakMap();
  }, {once:true});

  function acquire(submission: ActionSubmission): Pending {
    active(http.lifetime);
    const entry = pending.get(submission);
    requireInput(entry && !entry.busy);
    entry.busy = true;
    return entry;
  }

  async function post(submission: ActionSubmission, entry: Pending, options: RequestOptions): Promise<Submitted> {
    const {sid, incident} = submission;
    try {
      active(http.signalFor(options.signal));
      const session = await http.request({operation:'postSwarmAction', schema:'SwarmSession',
        path:sessionPath(sid) + '/actions', body:entry.body,
        verify: v => v.session_id === sid && v.incident_id === incident}, options);
      pending.delete(submission);
      try {
        const current = await overview(sid, options);
        protocol(current.incident_id === incident);
        return {state:'registered', submission, session, overview:current};
      } catch (cause) {
        return {state:'registered', submission, session, refreshError:safeError(cause)};
      }
    } catch (cause) {
      const error = safeError(cause);
      if (error.recovery === 'CHECK_RESULT') {
        if (!http.lifetime.aborted) pending.set(submission, entry);
        return {state:'check_result', submission, error};
      }
      if (error.status < 400) throw error;
      pending.delete(submission);
      return {state:'rejected', submission, error};
    } finally {
      entry.busy = false;
    }
  }

  return {
    async inspect(sid, options) {
      const decision = basis(await overview(sid, options));
      if (!decision) return null;
      decisions.set(decision, sid);
      return freeze(decision);
    },
    async submit(decision, fields, options = {}) {
      active(http.lifetime);
      const sid = decisions.get(decision);
      requireInput(sid);
      const data = validate(decision, fields);
      requireInput(decisions.delete(decision));
      const fresh = await overview(sid, options);
      if (!equal(decision, basis(fresh))) return {state:'stale', overview:fresh};
      active(http.signalFor(options.signal));
      if (!globalThis.crypto?.randomUUID) throw new RoadWatchError('unsupported');
      const id = crypto.randomUUID();
      const body = JSON.stringify({action_id:id, ...data});
      requireInput(new TextEncoder().encode(body).length <= 16384);
      const submission = Object.freeze({sid, incident:fresh.incident_id, after:fresh.last_sequence,
        id, action:data.action});
      return post(submission, {body, busy:true}, options);
    },
    async check(submission, options = {}) {
      const scope = deadline(http.signalFor(options.signal), options.timeoutMs ?? http.timeout);
      const read = {...options, signal:scope.signal};
      let entry: Pending | undefined;
      try {
        entry = acquire(submission);
        const {sid, incident, after, id, action} = submission;
        const result: CheckResult = {state:'check_result', submission,
          error:new RoadWatchError('protocol', 0, null, 'WRITE_RESULT_UNKNOWN')};
        try {
          const current = await overview(sid, read);
          protocol(current.incident_id === incident);
          result.overview = current;
          const session = await get(sid, read);
          protocol(session.incident_id === incident);
          result.session = session;
          await consume(http, sid, incident, after, read, () => {}, event => {
            if (event.type !== 'approval.received') return false;
            const payload = event.payload;
            protocol(is('ApprovalReceived', payload));
            if (payload.client_action_id !== id) return false;
            protocol(payload.action === action && payload.update.action === action);
            return true;
          });
          pending.delete(submission);
          return {state:'registered', submission, session, overview:current};
        } catch (cause) {
          const failure = safeError(cause);
          result.error = new RoadWatchError(failure.kind, failure.status, failure.requestId, 'WRITE_RESULT_UNKNOWN');
          return result;
        }
      } finally {
        if (entry) entry.busy = false;
        scope.clear();
      }
    },
    async replay(submission, options) {
      requireInput(options?.confirmed === true);
      return post(submission, acquire(submission), options);
    },
  };
}
