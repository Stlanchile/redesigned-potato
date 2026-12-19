import {canonical, check, fields, integer, interval, query, readJson, send} from './mock-http.mjs';
import {catalog} from './mock-spatial.mjs';

const operator = '部署授权操作席';
const asset = 'P04-SENSOR';
const values = ['off','amber','green'];
const capability = {action:'set_indicator', parameters:{indicator:values}, expectation:'indicator', requires_authorization:true};
const scope = {registration_revision:1, asset_id:asset, catalog_version:catalog.version, capability};
const choices = new Map([
  ['submit',['proposed','pending_authorization']], ['authorize',['pending_authorization','authorized']],
  ['revoke',['authorized','revoked']], ['reject',['pending_authorization','rejected']], ['dispatch',['authorized','dispatched']],
]);
const valid = id => typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(id);
const iso = ms => new Date(ms).toISOString();
const conflicts = {
  invalid_transition:'STATE_CONFLICT', invalid_evidence:'INVALID_EVIDENCE',
  action_conflict:'ACTION_ID_CONFLICT', expired:'AUTHORIZATION_INVALID',
  device_conflict:'DEVICE_CONFLICT', scope_conflict:'AUTHORIZATION_INVALID',
  revision_conflict:'REVISION_CONFLICT', assessment_blocked:'ASSESSMENT_BLOCKED',
};
const conflict = (ok, code) => check(ok,code,409,conflicts[code],code);
const found = item => check(item,'not_found',404,'NOT_FOUND','not_found');
const number = (value, min=0, max=Number.MAX_SAFE_INTEGER) => {
  check(/^[0-9]{1,16}$/.test(value) && integer(Number(value),min,max), '请求字段无效', 400, 'INVALID_CURSOR');
  return Number(value);
};

const reviewable = new Set(['failed','verification_failed','timed_out','unknown']);
const timeouts = {dispatched:'ack_timeout',acknowledged:'readback_timeout',readback_received:'verification_timeout'};

function summary(op,terminal_at,reason_code) {
  const {command:{command_id,desired:expected},revision:terminal_revision,readback:r} = op;
  const keys = ['correlation','source','quality','timestamp','state'];
  const checks = Object.fromEntries(keys.map(k=>[k,r?'passed':'not_run']));
  checks.comparison = 'not_run';
  const failed = reason_code==='correlation_mismatch'?'correlation':reason_code.replace(/^invalid_/,'');
  if (!r && keys.includes(failed)) {
    for (const k of keys) {
      if (k===failed) {
        checks[k]='failed';
        break;
      }
      if (k==='correlation' || op.verification) checks[k]='passed';
    }
  } else if (op.acknowledgment) {
    checks.correlation = checks.timestamp = 'passed';
  }
  const observed = r?.state ?? null;
  const differences = [];
  if (reason_code==='match') checks.comparison='passed';
  if (reason_code==='mismatch') {
    checks.comparison='failed';
    differences.push({field:'indicator',expected:expected.indicator,observed:observed.indicator});
  }
  return {origin:'recorded',command_id,terminal_revision,terminal_at,reason_code,expected,observed,
    readback_sequence:r?terminal_revision-1:null,observed_at:r?.observed_at??null,
    source:r?.source??null,quality:r?.quality??null,checks,differences};
}


export function makeDevices(evidence, missions, makeId, now, deliver, verify) {
  const summaries = new Map(), reviews = new Map();
  const devices = new Map(), operations = new Map(), journals = new Map(), receipts = new Map();
  const active = new Set(['dispatched','acknowledged','readback_received']);
  let seed;
  for (const scenario of ['success','refusal','timeout','ambiguous','mismatch','unavailable']) {
    const device_id = 'sim-'+scenario;
    devices.set(device_id, {...scope, device_id, provenance:'simulation', revision:1,
      available:scenario!=='unavailable', hold:false, outstanding:null, desired:null, reported:null});
  }

  function context(incident) {
    const photo = evidence.records.get(evidence.eventsById.get(incident)?.evidence_id);
    conflict(photo?.event_id === incident && photo.status === 'reported' && photo.source_type === 'mock_robot'
      && photo.inspection_point_id === asset && evidence.intact(photo),'invalid_evidence');
    const mission = photo.managed ? missions.binding(incident,true) : null;
    if (photo.managed) conflict(mission?.mode === 'exercise' && mission.mission_id === photo.mission_id &&
      mission.target_id === asset && mission.catalog_version === catalog.version,'invalid_evidence');
    return {evidence_id:photo.evidence_id, sha256:photo.sha256, source_type:photo.source_type, mission};
  }

  function record(op,state,at,actor='simulator',action_id=null) {
    const {operation_id,proposal:{device_id,incident_id}} = op;
    const sequence = ++op.revision;
    journals.get(operation_id).push({operation_id, sequence, event_id:operation_id+'/'+sequence, at,
      actor, previous:op.state ?? null, state, action_id, command_id:op.command?.command_id ?? null,
      provenance:'simulation', device_id, incident_id});
    op.state = state;
  }

  function finish(op,state,at,reason=timeouts[op.state]) {
    const device = devices.get(op.proposal.device_id);
    if (!active.has(op.state) || device.outstanding !== op.command.command_id ||
        op.authorization.consumed_by !== op.command.command_id) return;
    device.revision++;
    device.outstanding = null;
    device.hold = ['unknown','timed_out'].includes(state);
    if (['verified','verification_failed'].includes(state)) device.reported = op.readback.state;
    record(op,state,at);
    summaries.set(op.operation_id,summary(op,at,reason));
  }

  function sweep(at, targets=operations.values()) {
    for (const op of targets) {
      if (['proposed','pending_authorization','authorized'].includes(op.state) && at >= op.proposal.expires_at)
        record(op,'expired',at,'clock');
      if (active.has(op.state) && at >= op.command.deadline) finish(op,'timed_out',at);
    }
  }

  function simulate({device_id,command_id,desired}, feedback) {
    if (device_id === 'sim-ambiguous') return feedback.uncertain();
    feedback.acknowledge({command_id,accepted:device_id!=='sim-refusal',at:iso(now())});
    if (device_id === 'sim-timeout' || device_id === 'sim-refusal') return;
    const indicator = device_id === 'sim-mismatch' ? values[(values.indexOf(desired.indicator)+1)%3] : desired.indicator;
    feedback.readback({command_id,device_id,source:'simulation',quality:'good',observed_at:iso(now()),state:{indicator}});
  }

  function dispatch(op) {
    const cmd = op.command;
    const {command_id,device_id,desired,dispatched_at} = cmd;
    const early = new Map();
    const current = at => {
      sweep(at,[op]);
      return active.has(op.state) && devices.get(device_id).outstanding === command_id &&
        op.authorization.consumed_by === command_id;
    };
    const bound = data =>
      ['device_id','operation_id','authorization_id'].every(k=>!(k in data) || data[k]===cmd[k]) &&
      (!('incident_id' in data) || data.incident_id === op.proposal.incident_id);
    const related = data => data?.command_id === command_id && bound(data);
    const fresh = (value,at) => typeof value === 'string' && value.length === 24 &&
      Number.isFinite(Date.parse(value)) && iso(Date.parse(value)) === value && dispatched_at <= value && value <= at;

    function unknown(reason, insufficient=false) {
      const at = iso(now());
      if (!current(at)) return;
      if (insufficient) op.verification = {expected:desired,observed:null,result:'unknown',reason:'insufficient',readback:null};
      finish(op,'unknown',at,reason);
    }

    function acknowledge(data) {
      const at = iso(now());
      if (!current(at)) return;
      const fields = data && typeof data==='object' ? data : {};
      const reason = !bound(fields) || ('command_id' in fields && fields.command_id!==command_id)
        ? 'correlation_mismatch' : !fields.command_id || typeof fields.accepted !== 'boolean' ? 'invalid_ack' :
        !fresh(data.at,at) ? 'invalid_timestamp' : null;
      const ack = {command_id,accepted:data?.accepted,at:data?.at};
      if (op.acknowledgment) {
        if (reason || canonical(op.acknowledgment)!==canonical(ack)) unknown('conflicting_ack');
        return;
      }
      if (reason) return unknown(reason);
      op.acknowledgment = ack;
      if (!ack.accepted) return finish(op,'failed',at,'device_refused');
      record(op,'acknowledged',at);
    }

    function readback(data) {
      const at = iso(now());
      if (!current(at)) return;
      const indicator = data?.state?.indicator;
      const observed_at = data?.observed_at;
      const reason = !related(data) || data.device_id!==device_id ? 'correlation_mismatch' :
        data.source!=='simulation' ? 'invalid_source' : data.quality!=='good' ? 'invalid_quality' :
        !fresh(observed_at,at) ? 'invalid_timestamp' :
        !values.includes(indicator) || Object.keys(data.state).length!==1 ? 'invalid_state' : null;
      const observed = {indicator};
      const reading = {command_id,device_id,source:'simulation',quality:'good',observed_at,state:observed};
      if (op.readback) {
        if (reason || canonical(reading)!==canonical(op.readback)) unknown('conflicting_readback');
        return;
      }
      if (reason) return unknown(reason,true);
      if (observed_at <= (early.get(indicator) ?? '')) return;
      if (!op.acknowledgment) {
        early.set(indicator,observed_at);
        return;
      }
      if (observed_at < op.acknowledgment.at) return unknown('invalid_timestamp',true);
      op.readback = reading;
      record(op,'readback_received',at);
      const match = indicator === desired.indicator;
      const result = match ? 'verified' : 'verification_failed';
      const expected = {expected:desired,observed,result,reason:match?'match':'mismatch',readback:reading};
      if (verify) {
        let candidate;
        try {
          candidate = verify(structuredClone(expected));
        } catch {
          return unknown('verifier_error',true);
        }
        if (canonical(candidate)!==canonical(expected)) return unknown('verifier_inconsistent',true);
      }
      const end = iso(now());
      if (!current(end)) return;
      op.verification = expected;
      finish(op,result,end,expected.reason);
    }

    if (!current(iso(now()))) return;
    const uncertain = () => unknown('reported_uncertain');
    const failed = () => unknown('outcome_unknown');
    try {
      const pending = (deliver ?? simulate)(structuredClone(cmd), {acknowledge,readback,uncertain});
      if (pending instanceof Promise) pending.catch(failed);
    } catch {
      failed();
    }
  }

  // No await between checking a receipt, consuming approval and recording an intent.
  function mutate(id,body) {
    const ms = now(), at = iso(ms);
    sweep(at);
    const {action_id, expected_revision, action} = body;
    fields(body,['action_id','expected_revision',...(id?['action']:['device_id','incident_id','capability','parameters'])]);
    check(valid(action_id) && integer(expected_revision,1));
    if (id) check(choices.has(action));
    else {
      fields(body.parameters,['indicator']);
      check(valid(body.device_id) && valid(body.incident_id) && body.capability === capability.action &&
        values.includes(body.parameters.indicator));
    }
    const request = canonical([id,body]);
    const prior = receipts.get(action_id);
    if (prior) {
      conflict(request===prior.request,'action_conflict');
      return prior.response;
    }
    let op, state;
    if (!id) {
      const {device_id,incident_id,parameters} = body;
      const device = devices.get(device_id);
      found(device);
      conflict(device.available && !device.hold && !device.outstanding && device.revision===expected_revision,'device_conflict');
      const proposal = {device_id,incident_id,parameters,expected_revision,capability:body.capability,
        scope:structuredClone(scope),context:context(incident_id),expires_at:iso(ms+300000)};
      id = makeId('DOP');
      op = {operation_id:id,proposal,revision:0,provenance:'simulation'};
      operations.set(id,op);
      journals.set(id,[]);
      state = 'proposed';
    } else {
      op = operations.get(id);
      found(op);
      const [before,next] = choices.get(action);
      state = next;
      conflict(op.state!=='expired','expired');
      conflict(op.revision===expected_revision,'revision_conflict');
      conflict(op.state===before,'invalid_transition');
      const {proposal} = op;
      if (['submit','authorize'].includes(action)) {
        const d=devices.get(proposal.device_id);
        conflict(d.available && !d.hold && !d.outstanding && d.revision===proposal.expected_revision,'device_conflict');
        conflict(canonical(context(proposal.incident_id))===canonical(proposal.context),'scope_conflict');
      }
      if (action==='authorize' || action==='reject') {
        op.authorization = {authorization_id:makeId('AUTH'),actor:operator,decision:state,operation_id:id,
          revision:op.revision,proposal:structuredClone(proposal),at,expires_at:proposal.expires_at,consumed_by:null};
      }
      if (action==='dispatch') {
        const device = devices.get(proposal.device_id), auth = op.authorization;
        conflict(device.available && !device.hold && !device.outstanding &&
          device.revision===proposal.expected_revision && device.device_id===proposal.device_id &&
          device.provenance==='simulation' && Object.keys(scope).every(k=>canonical(device[k])===canonical(scope[k])),
          'device_conflict');
        conflict(auth.operation_id===id && auth.decision==='authorized' && !auth.consumed_by &&
          auth.at<=at && at<auth.expires_at && auth.revision+1===op.revision && canonical(auth.proposal)===canonical(proposal) &&
          canonical(proposal.scope)===canonical(scope) &&
          proposal.capability===device.capability.action && values.includes(proposal.parameters.indicator) &&
          canonical(context(proposal.incident_id))===canonical(proposal.context),'scope_conflict');
        const command_id = makeId('CMD');
        auth.consumed_by = device.outstanding = command_id;
        device.revision++;
        device.desired = proposal.parameters;
        op.command = {command_id,operation_id:id,authorization_id:auth.authorization_id,device_id:device.device_id,
          desired:device.desired,dispatched_at:at,deadline:iso(Math.min(ms+30000,Date.parse(auth.expires_at)))};
      }
    }
    record(op,state,at,operator,action_id);
    const response = structuredClone(op);
    receipts.set(action_id,{request,response});
    if (state==='dispatched') dispatch(op);
    return response;
  }

  function review(id,body) {
    fields(body,['action_id','command_id','expected_revision','opinion','note']);
    const {action_id,command_id,expected_revision,opinion} = body;
    check(valid(action_id) && valid(command_id) && integer(expected_revision,1) &&
      ['consistent','inconsistent','inconclusive'].includes(opinion) && typeof body.note==='string');
    const note = body.note.trim();
    check(note && [...note].length<=500 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]/u.test(note));
    const request = canonical([id,{...body,note}]);
    const prior = receipts.get(action_id);
    if (prior) {
      conflict(prior.request===request,'action_conflict');
      return prior.response;
    }
    const op = operations.get(id);
    found(op);
    conflict(reviewable.has(op.state),'invalid_transition');
    conflict(op.revision===expected_revision,'revision_conflict');
    conflict(op.command.command_id===command_id,'scope_conflict');
    const history = reviews.get(id) ?? [];
    const response = {review_id:makeId('DREV'),sequence:history.length+1,operation_id:id,command_id,
      terminal_revision:op.revision,actor:operator,at:iso(now()),opinion,note};
    history.push(response);
    reviews.set(id,history);
    receipts.set(action_id,{request,response});
    return response;
  }


  return async function handle(req,res,url,authorized) {
    const get = req.method==='GET';
    if (url.pathname==='/api/devices') {
      check(get && !url.search);
      sweep(iso(now()));
      seed ??= evidence.report(evidence.capture(),{inspection_point_id:asset,category:'other',
        description:'模拟指示灯演练',risk_level:'low'}).id;
      return send(res,200,{incident_id:seed,devices:[...devices.values()]});
    }
    const route = /^\/api\/device-operations(?:\/(DOP-[a-f0-9]{32})(?:\/(actions|reviews|stream))?)?$/.exec(url.pathname);
    found(route);
    const [,id,resource] = route;
    if (!get) {
      check(req.method==='POST' && !url.search && (!id || resource==='actions' || resource==='reviews') && !req.headers['transfer-encoding']);
      const data = await readJson(req,16384);
      check(authorized(),'unauthorized',403,res.denial,'unauthorized');
      res.writeStarted = true;
      if (resource==='reviews') return send(res,201,review(id,data));
      return send(res,id?200:201,mutate(id,data));
    }
    if (!id) {
      sweep(iso(now()));
      const {limit='25',...filters} = query(url,['device_id','incident_id','limit']);
      check(Object.values(filters).every(valid));
      const rows = [...operations.values()].reverse().filter(op=>
        Object.entries(filters).every(([k,v])=>op.proposal[k]===v));
      return send(res,200,{operations:rows.slice(0,number(limit,1,100))});
    }

    if (resource==='stream') {
      const {after='0'} = query(url,['after']);
      let cursor = number(req.headers['last-event-id'] ?? after);
      const op = operations.get(id);
      found(op);
      const events = journals.get(id);
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
      res.setTimeout?.(12000, () => res.destroy());
      const step = () => {
        if (!authorized()) return res.end();
        sweep(iso(now()), [op]);
        for (const event of events.slice(cursor)) {
          cursor = event.sequence;
          if (!res.write('id: '+cursor+'\ndata: '+JSON.stringify(event)+'\n\n')) return res.destroy();
        }
        if (!res.write(': heartbeat\n\n')) res.destroy();
      };
      step();
      if (!res.destroyed && !res.writableEnded) interval(res,step,500);
      return;
    }
    check(!resource && !url.search);
    const op = operations.get(id);
    found(op);
    sweep(iso(now()), [op]);
    const history = reviews.get(id) ?? [];
    const review_status = history.length?'recorded':reviewable.has(op.state)?'pending':'not_required';
    send(res,200,{...op,events:journals.get(id),verification_summary:summaries.get(id)??null,
      review_status,reviews:history});
  };
}
