// Keep the exact request in memory. Never infer a receipt from an overview or a request ID.
export function parse(text) {
  return JSON.parse(text, (key, value, context) => {
    if (['sequence','last_sequence'].includes(key) && typeof value === 'number' && !Number.isSafeInteger(value)) {
      if (!context?.source) throw Error('浏览器无法无损读取序号');
      return BigInt(context.source);
    }
    return value;
  });
}

export function equal(left, right) {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object' ||
      Array.isArray(left) !== Array.isArray(right)) return false;
  return Object.keys(left).length === Object.keys(right).length &&
    Object.keys(left).every(k => Object.hasOwn(right, k) && equal(left[k], right[k]));
}

export function basis(view) {
  const {session_id, incident_id, status, mission_binding, assessment, evidence, pending_action,
    work_order, next_step, provenance, initial_risk, device_verification, hazard_verification} = view;
  return {session_id, incident_id, status, mission_binding, assessment, evidence, pending_action,
    work_order, owner:next_step.owner, required_inputs:next_step.required_inputs,
    provenance, initial_risk, device_verification, hazard_verification};
}

export function confirmation(order, view, action, note, refs) {
  const decision = basis(view);
  const {session_id, incident_id, pending_action:interrupt, work_order:work, required_inputs:inputs} = decision;
  if (!equal(decision, order.decision) || decision.status !== 'waiting_human' || decision.owner !== 'operator' ||
      session_id !== order.session_id || incident_id !== order.incident_id ||
      !equal(decision.mission_binding, order.mission_binding) ||
      work?.order_id !== order.order_id || work?.version !== order.version ||
      interrupt?.work_order_id !== work.order_id || interrupt.expected_version !== work.version ||
      !interrupt.actions.includes(action) || !inputs[action]?.includes('note') ||
      inputs[action].some(k => !['note','evidence_refs'].includes(k)) ||
      inputs[action].includes('evidence_refs') !== !!refs.length || !note.trim() ||
      refs.some(id => !/^EV-[A-F0-9]{32}$/.test(id) || view.evidence.photos.some(p => p.id === id)) ||
      !['number','bigint'].includes(typeof view.last_sequence) || BigInt(view.last_sequence) < 0n ||
      BigInt(view.last_sequence) >= 2n ** 63n) {
    throw Error('办理依据或输入已变化，请刷新并重新确认。');
  }
  const data = {action_id:crypto.randomUUID(), action, note, session_id, interrupt_id:interrupt.interrupt_id,
    work_order_id:work.order_id, expected_version:work.version};
  if (refs.length) data.evidence_refs = refs;
  return Object.freeze({session_id, incident_id, after:String(view.last_sequence),
    path:'/api/work-orders/' + work.order_id + '/actions', body:JSON.stringify(data)});
}

export async function registered(submission, signal, send = fetch) {
  const {session_id:sid, incident_id:incident, body, after} = submission;
  const data = JSON.parse(body);
  const stop = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
  let reader;
  try {
    const response = await send('/api/swarm/sessions/' + sid + '/stream?after=' + after,
      {credentials:'same-origin', cache:'no-store', redirect:'error', signal:stop});
    if (response.status !== 200 || response.headers.get('Content-Type')?.split(';')[0] !== 'text/event-stream') {
      await response.body?.cancel();
      return false;
    }
    reader = response.body.pipeThrough(new TextDecoderStream('utf-8', {fatal:true})).getReader();
    let buffer = '', cursor = BigInt(after);
    while (!stop.aborted) {
      const {value, done} = await reader.read();
      if (done) break;
      buffer += value;
      const frames = buffer.split('\n\n');
      buffer = frames.pop();
      if (buffer.length > 2 ** 20) break;
      for (const frame of frames) {
        if (frame.startsWith(':')) continue;
        const match = /^id: (\d+)\ndata: (.+)$/.exec(frame);
        if (!match || BigInt(match[1]) !== ++cursor) return false;
        const event = parse(match[2]);
        if (event.schema_version !== 1 || event.session_id !== sid || event.incident_id !== incident ||
            event.event_id !== sid + '/' + cursor || !['number','bigint'].includes(typeof event.sequence) ||
            BigInt(event.sequence) !== cursor) return false;
        if (event.type === 'approval.received' && event.payload?.client_action_id === data.action_id) {
          const {action, update} = event.payload;
          return action === data.action && update?.action === action && update.order_id === data.work_order_id &&
            update.note === data.note && equal(update.evidence_refs, data.evidence_refs ?? []);
        }
      }
    }
  } catch { /* A missing frame or a timeout is inconclusive. */ }
  finally { await reader?.cancel().catch(() => {}); }
  return false;
}
const guidance = {
  FIX_INPUT: 'INVALID_REQUEST INVALID_JSON INVALID_CURSOR BODY_SIZE_INVALID UNSUPPORTED_MEDIA_TYPE CAPTURE_HEADER_REQUIRED INVALID_EVIDENCE',
  REAUTHENTICATE: 'AUTH_REQUIRED',
  REFRESH_STATE: 'STALE_ACTION_CONTEXT REVISION_CONFLICT REVIEW_CONFLICT STATE_CONFLICT',
  MANUAL_REVIEW: 'ORIGIN_REJECTED ACTION_ID_CONFLICT EVIDENCE_CONFLICT AUTHORIZATION_INVALID DEVICE_CONFLICT ASSESSMENT_BLOCKED LIVE_DISABLED MODEL_CONFIG_INVALID MODEL_POLICY_DENIED SERVICE_UNAVAILABLE STORAGE_UNAVAILABLE CAMERA_UNAVAILABLE',
  RETRY_LATER: 'STORAGE_BUSY CHECK_TIMEOUT',
  CHECK_RESULT: 'WRITE_RESULT_UNKNOWN',
  NONE: 'NOT_FOUND UNCLASSIFIED_ERROR',
};
const actions = new Map(Object.entries(guidance).flatMap(([action, codes]) =>
  codes.split(' ').map(code => [code, action])));
const messages = {
  FIX_INPUT:'请核对输入和必填项', REAUTHENTICATE:'请重新登录',
  MANUAL_REVIEW:'请核对授权、配置或原始记录', REFRESH_STATE:'请刷新状态并重新决定',
  RETRY_LATER:'本次读取暂不可用，请稍后再查', CHECK_RESULT:'提交结果待核查，请勿重复提交',
  NONE:'请求未完成，请核对服务与资源',
  STALE_ACTION_CONTEXT:'中断或工单版本已变化', ACTION_ID_CONFLICT:'操作编号冲突',
  INVALID_EVIDENCE:'请提供本次中断后的同点位新证据', NOT_FOUND:'未找到所请求的资源',
};

// Treat even a JSON error message as untrusted. Never render a proxy page or a raw exception.
export function parseError(response, {write=false} = {}) {
  const status = Number.isInteger(response?.status) ? response.status : 0;
  const header = name => response?.headers?.get(name);
  const id = header('X-Request-ID');
  const requestId = /^[a-f0-9]{32}$/.test(id) ? id : null;
  let code = header('X-RoadWatch-Error-Code');
  let recovery = header('X-RoadWatch-Recovery');
  if (status < 400 || !actions.has(code) || actions.get(code) !== recovery ||
      (write && (recovery==='RETRY_LATER' || code==='UNCLASSIFIED_ERROR'))) {
    code = write && (status < 400 || status >= 500) ? 'WRITE_RESULT_UNKNOWN' : 'UNCLASSIFIED_ERROR';
    recovery = actions.get(code);
  }
  return {status, requestId, code, recovery, message:messages[code] ?? messages[recovery]};
}


export async function request(path, signal, {method='GET', body, capture=false} = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (capture) headers['X-RoadWatch-Capture'] = '1';
  const response = await fetch(path, {method, headers, body, credentials:'same-origin', redirect:'error',
    cache:'no-store', signal:AbortSignal.any([signal, AbortSignal.timeout(6000)])});
  if (!response.ok) {
    const {message, code, requestId, recovery} = parseError(response, {write:method !== 'GET'});
    const error = Error([message, code, requestId && '请求 ' + requestId].filter(Boolean).join(' · '));
    if (code === 'SERVICE_UNAVAILABLE' && path.startsWith('/api/knowledge/') &&
        /^application\/json\b/i.test(response.headers.get('Content-Type'))) {
      // The knowledge service distinguishes an uninitialized index from a read failure.
      const detail = await response.json().catch(() => null);
      error.indexNotReady = detail?.code === 'index_not_ready';
    } else await response.body?.cancel();
    error.rejected = !['CHECK_RESULT','RETRY_LATER'].includes(recovery) && code !== 'UNCLASSIFIED_ERROR';
    error.code = code;
    throw error;
  }
  if (!/^application\/json\b/i.test(response.headers.get('Content-Type'))) throw Error('无法核实回执');
  return {status:response.status, value:parse(await response.text())};
}

const paths = {read:'/api/notifications/read', publish:'/api/notifications', create_order:'/api/work-orders'};
export function manualSubmission(scope, values, oid) {
  const path = scope === 'order_action' ? paths.create_order + '/' + oid + '/actions' : paths[scope];
  return Object.freeze({scope, path, body:JSON.stringify({...values, action_id:crypto.randomUUID()}),
    lookup:JSON.stringify({scope, order_id:oid})});
}

const filled = value => typeof value === 'string' && value.trim().length > 0;
const versioned = data => filled(data.note) && filled(data.action) &&
  Number.isSafeInteger(data.expected_version) && data.expected_version > 0;

// Only pending POSTs survive a reload. Reconstruct the fixed URL from typed identifiers
// and ignore any destination or extra fields supplied by browser storage.
export function restore(value) {
  if (typeof value?.body !== 'string') throw Error();
  const data = JSON.parse(value.body);
  if (typeof data?.action_id !== 'string' || !/^[a-f0-9-]{36}$/.test(data.action_id)) throw Error();
  const {body,scope} = value;
  if (scope) {
    if (typeof scope !== 'string' || typeof value.lookup !== 'string') throw Error();
    const {order_id:id,scope:target} = JSON.parse(value.lookup);
    if (target !== scope || (scope === 'order_action' ?
      typeof id !== 'string' || !/^WO-MAN-[0-9a-f]{32}$/.test(id) : !Object.hasOwn(paths,scope) || id !== undefined)) throw Error();
    if (scope === 'order_action' && (!versioned(data) || (data.action === 'edit' && !data.changes)) ||
        scope === 'create_order' && ![data.title,data.owner_role,data.requirements].every(filled) ||
        scope === 'publish' && ![data.title,data.content].every(filled) ||
        scope === 'read' && (!Array.isArray(data.notification_ids) || !data.notification_ids.length ||
          !data.notification_ids.every(filled))) throw Error();
    const path = id ? paths.create_order + '/' + id + '/actions' : paths[scope];
    return [id || scope,Object.freeze({scope,body,path,lookup:JSON.stringify({scope,order_id:id})})];
  }
  const {session_id,incident_id,after} = value;
  if (![session_id,incident_id,after,data.interrupt_id].every(filled) || !versioned(data) ||
      data.action === 'feedback' && !(Array.isArray(data.evidence_refs) &&
        data.evidence_refs.length && data.evidence_refs.every(filled))) throw Error();
  if (!/^SWARM-[a-f0-9]{32}$/.test(session_id) || !/^EVT-API-[A-F0-9]{12}$/.test(incident_id) ||
      !/^\d{1,19}$/.test(after) || BigInt(after) >= 2n**63n || data.session_id !== session_id ||
      data.work_order_id !== 'WO-' + incident_id) throw Error();
  return [data.work_order_id,Object.freeze({body,session_id,incident_id,after,
    path:paths.create_order + '/' + data.work_order_id + '/actions'})];
}

export function verified(receipt, submission) {
  const req = JSON.parse(submission.body);
  const {scope, order_id} = JSON.parse(submission.lookup);
  if (receipt?.scope !== scope || receipt.action_id !== req.action_id || !receipt.at || !receipt.actor) return false;
  if (scope === 'read') return equal(req.notification_ids, receipt.notification_ids);
  if (scope === 'publish') return /^N-P-[0-9a-f]{32}$/.test(receipt.notification_id);
  return /^WO-MAN-[0-9a-f]{32}$/.test(receipt.order_id) &&
    receipt.notification_id === 'N-M-' + receipt.order_id.slice(7) + '-V' + receipt.version &&
    (scope === 'create_order' ? receipt.version === 1 && receipt.action === 'create' :
      receipt.order_id === order_id && receipt.action === req.action &&
      receipt.previous_version === req.expected_version && receipt.version === req.expected_version + 1);
}
