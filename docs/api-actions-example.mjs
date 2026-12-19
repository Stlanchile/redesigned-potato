// Copy alongside agent-team-example.mjs. No UI, credentials or background writes.
import {assistant, parseJSON, session} from './agent-team-example.mjs';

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

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

// Compare the decision, not refresh times, UI copy, counters or unrelated raw events.
function basis(view) {
  const {session_id, incident_id, status, mission_binding, provenance, initial_risk, assessment,
    evidence, work_order, pending_action, next_step, hazard_verification, device_verification} = view;
  return {session_id, incident_id, status, mission_binding, provenance, initial_risk, assessment,
    evidence, work_order, pending_action, owner:next_step?.owner, required_inputs:next_step?.required_inputs,
    hazard_verification, device_verification};
}

function equal(a,b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a)!==Array.isArray(b)) return false;
  return Object.keys(a).length===Object.keys(b).length && Object.keys(a).every(k=>Object.hasOwn(b,k) && equal(a[k],b[k]));
}

function input(decision, {action,note,evidence_refs=[]}) {
  const pending = decision.pending_action;
  const required = decision.required_inputs?.[action];
  const photo = action==='feedback' || action==='supply_photo';
  const withOrder = decision.status==='waiting_human';
  if (typeof pending.interrupt_id!=='string' || !pending.interrupt_id ||
      !['waiting_human','waiting_evidence','needs_review'].includes(decision.status) ||
      ['work_order_id','expected_version'].some(k=>Object.hasOwn(pending,k)!==withOrder) ||
      withOrder && (!Number.isSafeInteger(pending.expected_version) || pending.expected_version<1 ||
        typeof pending.work_order_id!=='string' || !pending.work_order_id ||
        pending.work_order_id!==decision.work_order?.order_id || pending.expected_version!==decision.work_order.version)) {
    throw new TypeError('请刷新并核对中断和工单');
  }
  if (typeof action!=='string' || !Array.isArray(pending.actions) || !pending.actions.includes(action) ||
      !Array.isArray(required) || !required.includes('note') ||
      required.some(k=>!['note','evidence_refs'].includes(k)) || required.includes('evidence_refs')!==photo ||
      typeof note!=='string' || !note.trim() || [...note].length>2000) throw new TypeError('请核对动作和说明');
  if (!Array.isArray(evidence_refs) || !!evidence_refs.length!==photo ||
      photo && !Array.isArray(decision.evidence?.photos) ||
      new Set(evidence_refs).size!==evidence_refs.length || evidence_refs.some(ref=>
        typeof ref!=='string' || !/^EV-[A-F0-9]{32}$/.test(ref) || decision.evidence.photos.some(p=>p.id===ref))) {
    throw new TypeError(messages.INVALID_EVIDENCE);
  }
  const body = {interrupt_id:pending.interrupt_id, action, note};
  if (photo) body.evidence_refs = [...evidence_refs];
  for (const key of ['work_order_id','expected_version']) if (Object.hasOwn(pending,key)) body[key]=pending[key];
  return body;
}

function discard(response) {
  if (response?.body && !response.body.locked) response.body.cancel().catch(()=>{});
}

function sequence(value) {
  return (typeof value==='bigint' || Number.isSafeInteger(value)) && value>=0 && value<2n**63n;
}

async function received(response, submission, signal) {
  if (response.status!==200 || response.headers.get('Content-Type')?.split(';')[0]!=='text/event-stream') {
    discard(response);
    return false;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let buffer = '', cursor = BigInt(submission.after);
  const stop = () => reader.cancel().catch(()=>{});
  signal.addEventListener('abort',stop,{once:true});
  try {
    while (!signal.aborted) {
      const {done,value} = await reader.read();
      if (done) break;
      buffer += decoder.decode(value,{stream:true});
      let end;
      while ((end=buffer.indexOf('\n\n'))>=0) {
        const frame = buffer.slice(0,end);
        buffer = buffer.slice(end+2);
        if (frame.startsWith(':')) continue;
        const match = /^id: (\d+)\ndata: (.+)$/.exec(frame);
        if (!match || BigInt(match[1])!==cursor+1n) return false;
        const event = parseJSON(match[2]);
        cursor++;
        if (event.session_id!==submission.sid || event.incident_id!==submission.incident ||
            event.event_id!==submission.sid+'/'+cursor || !sequence(event.sequence) ||
            BigInt(event.sequence)!==cursor) return false;
        if (event.type==='approval.received' && event.payload?.client_action_id===submission.id) {
          return event.payload.action===JSON.parse(submission.body).action;
        }
      }
      if (buffer.length>2**20) break;
    }
    return false;
  } finally {
    signal.removeEventListener('abort',stop);
    stop();
  }
}

function waitForRead(ms,signal) {
  return new Promise(resolve=>{
    const timer = setTimeout(finish,ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort',finish);
      resolve();
    }
    signal.addEventListener('abort',finish,{once:true});
    if (signal.aborted) finish();
  });
}

export function actionClient(send = (path,init)=>fetch(path,init), timeoutMs = 5000) {
  const decisions = new WeakSet(), submissions = new WeakSet();
  const deadline = signal => AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
  const request = (path,options) => send(path,{credentials:'same-origin',cache:'no-store',redirect:'error',...options});

  async function get(path, signal, delays = []) {
    for (let attempt=0; ; attempt++) {
      let response;
      try {
        response = await request(path,{signal});
        if (response.ok && response.headers.get('Content-Type')?.split(';')[0]==='application/json') {
          return parseJSON(await response.text());
        }
      } catch { /* Translate connection and parse errors below. */ }
      discard(response);
      const error = parseError(response);
      if (attempt < delays.length && error.status===503 && error.requestId &&
          error.recovery==='RETRY_LATER' && response.headers.get('Content-Type')?.split(';')[0]==='application/json') {
        await waitForRead(delays[attempt],signal);
        if (!signal.aborted) continue;
      }
      throw Object.assign(new Error(error.message),error);
    }
  }

  // Only this passive snapshot opts into backoff. Keep the original deadline
  // and compare the fresh decision again before making any write.
  const overview = (sid,signal) => assistant(sid,path=>get(path,signal,[250,500]));
  async function inspectAction(sid,{signal}={}) {
    const view = await overview(sid,deadline(signal));
    if (view.session_id!==sid || typeof view.incident_id!=='string' || !view.incident_id) throw new Error('会话或事件编号不符');
    if (!view.pending_action || view.next_step?.owner!=='operator') return null;
    const decision = freeze(basis(view));
    decisions.add(decision);
    return decision;
  }

  async function submitAction(decision, fields, {signal}={}) {
    if (!decisions.has(decision)) throw new TypeError('请先读取待办并确认');
    const body = input(decision,fields);
    decisions.delete(decision); // Two clicks on one decision cannot create two IDs.
    const sid = decision.session_id;
    const fresh = await overview(sid,deadline(signal));
    if (!equal(decision,basis(fresh))) return {state:'stale',overview:fresh};
    if (signal?.aborted) throw new Error('已取消提交');
    if (!sequence(fresh.last_sequence)) throw new Error('原始事件水位无效');
    const id = crypto.randomUUID();
    const submission = Object.freeze({sid,incident:fresh.incident_id,after:fresh.last_sequence,id,
      body:JSON.stringify({action_id:id,...body})});
    submissions.add(submission);
    return post(submission,signal);
  }

  async function post(submission, signal) {
    if (signal?.aborted) throw new Error('已取消提交');
    let response;
    try {
      response = await request(session(submission.sid)+'/actions', {method:'POST',signal:deadline(signal),
        headers:{'Content-Type':'application/json'}, body:submission.body});
      if (response.status===202 && response.headers.get('Content-Type')?.split(';')[0]==='application/json') {
        const receipt = parseJSON(await response.text());
        if (receipt.session_id===submission.sid && receipt.incident_id===submission.incident) {
          const result = {state:'registered',submission};
          try { result.overview = await overview(submission.sid,deadline(signal)); }
          catch (error) { result.refreshError = error; } // Registration is already confirmed.
          return result;
        }
      }
    } catch { /* A lost response never triggers a second POST. */ }
    discard(response);
    const error = parseError(response,{write:true});
    return {state:error.recovery==='CHECK_RESULT' ? 'check_result' : 'rejected',submission,error};
  }

  async function checkAction(submission,{signal}={}) {
    if (!submissions.has(submission)) throw new TypeError('缺少原始提交');
    const result = {state:'check_result',submission};
    const limit = deadline(signal);
    const base = session(submission.sid);
    try {
      result.overview = await overview(submission.sid,limit);
      result.session = await get(base,limit);
      if ([result.overview,result.session].some(value=>value.session_id!==submission.sid ||
          value.incident_id!==submission.incident)) return result;
      const stream = await request(base+'/stream?after='+submission.after,{signal:limit});
      if (await received(stream,submission,limit)) result.state = 'registered';
    } catch { /* An unavailable, incomplete or expired stream is not proof. */ }
    return result;
  }

  function replayAction(submission,{confirmed=false,signal}={}) {
    if (!submissions.has(submission) || confirmed!==true) throw new Error('重放需要操作员明确确认和原始提交');
    return post(submission,signal);
  }

  return {inspectAction,submitAction,checkAction,replayAction};
}

export const {inspectAction,submitAction,checkAction,replayAction} = actionClient();
