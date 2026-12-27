import {request} from './receipts.mjs';
import {missionID, photoID, incidentID, route as dispatchRoute} from './dispatch-ui.mjs';

export const observationID = /^OBS-[0-9a-f]{32}$/;
export const pages = {region:'region', scene:'xrx1', inspect:'inspection', data:'data', detect:'detect',
  risk:'risk', team:'team', command:'command', orders:'orders', knowledge:'knowledge'};
const legacyEvents = /^EVT-(?:\d{5}|API-[0-9A-F]{12}|[0-9A-Z]{8}-[0-9A-Z]{3})$/;

// Preserve the validated filters when moving between the queue, phase cards and ledger.
function orderScope(query) {
  const fields = {
    mission_id:missionID, related_incident_id:incidentID,
    status:/^(draft|approved|acknowledged|awaiting_acceptance|resolved|rejected|needs_review)$/,
    priority:/^(low|normal|high|urgent)$/, source:/^(manual|swarm)$/, pending:/^(true|false)$/,
    target_id:/^[^<>\x00-\x1f]{1,100}$/u, owner_role:/^[^<>\x00-\x1f]{1,64}$/u,
  };
  const scope = {};
  for (const [key, value] of new URLSearchParams(query)) {
    if (!Object.hasOwn(fields,key) || Object.hasOwn(scope,key) || !fields[key].test(value)) return;
    scope[key] = value;
  }
  return scope;
}

// Keep login redirects and bookmarks supplied by the bundled and external dashboards.
export function route({pathname, search, hash}) {
  if (search) {
    const match = /^\?mission=(MIS-[a-f0-9]{32})(&view=report)?$/.exec(search);
    if (pathname !== '/index.html' || hash !== '#tunnel' || !match) return;
    hash = '#/missions/' + match[1] + (match[2] ? '/report' : '');
  }
  if (!hash) hash = '#region';
  if (hash === '#tunnel' || hash === '#/missions') hash = '#inspection';
  if (hash === '#orders') hash = '#/work-orders';
  const telemetry = /^#\/telemetry(?:\?alert_id=(TEL-[0-9a-f]{32}))?$/.exec(hash);
  if (telemetry) return {key:'data', section:'env', alert:telemetry[1], hash};
  const tab = /^#data\/(access|image|feedback|event|find)$/.exec(hash);
  if (tab) return {key:'data', section:tab[1], hash};
  const query = /^#\/knowledge\?q=([^&]+)$/.exec(hash);
  if (query) {
    const q = new URLSearchParams('q='+query[1]).get('q');
    if (q.trim() && q.length<=200) return {key:'knowledge',q,hash};
    return;
  }
  const desk = /^#orders\/(mine|ledger|stats|new|filter|messages)(?:\/(draft|approved|acknowledged|awaiting_acceptance|resolved|other))?(\?[^#]+)?$/.exec(hash);
  if (desk) {
    const [, view, phase, scope=''] = desk;
    if (phase && !['mine','ledger'].includes(view)) return;
    if (scope && ['messages','new'].includes(view)) return;
    const preset = orderScope(scope);
    if (!preset) return;
    const dispatch = dispatchRoute(view==='messages'?'#/notifications':'#/work-orders');
    return {key:'orders', view, phase, dispatch:{...dispatch,preset}, hash};
  }
  const dispatch = dispatchRoute(hash);
  if (dispatch) return {key:'orders', dispatch, hash};
  const entry = Object.entries(pages).find(([, v]) => '#' + v === hash);
  if (entry) return {key:entry[0], hash};
  const event = /^#(?:event|\/events)\/([^/]+)$/.exec(hash)?.[1];
  if (legacyEvents.test(event)) {
    if (incidentID.test(event)) return route({hash:'#/work-orders?incident_id=' + event});
    return {key:'orders', event, hash};
  }
  if (hash === '#/missions/new' || hash === '#/missions/pending') {
    return {key:'inspect', ref:hash.split('/').pop(), hash};
  }
  const match = /^#\/(missions|data|detect|risk)\/([^/]+)(?:\/([^/]+))?$/.exec(hash);
  if (!match || !missionID.test(match[2])) return;
  const [, section, mid, ref] = match;
  if (ref && !({missions:/^report$/, data:photoID, detect:photoID, risk:observationID})[section].test(ref) &&
      !(section === 'risk' && photoID.test(ref))) return;
  return {key:section === 'missions' ? 'inspect' : section, mid, ref, hash};
}

export function imageURL(photo) {
  if (!photoID.test(photo.evidence_id) || photo.image_url !== '/api/evidence/' + photo.evidence_id + '/image') {
    throw Error('原图路径与证据编号不一致');
  }
  return photo.image_url;
}

export function client(signal) {
  const get = async (path, data) => {
    if (!path.startsWith('/api/')) throw Error('接口路径无效');
    const options = data ? {method:'POST', body:JSON.stringify(data)} : {};
    const {value} = await request(path, signal, options);
    signal.throwIfAborted();
    return value;
  };
  async function mission(mid) {
    if (!missionID.test(mid)) throw Error('任务编号无效');
    const data = await get('/api/missions/' + mid);
    if (data.mission_id !== mid || data.mode !== 'exercise') throw Error('任务编号不匹配');
    return data;
  }
  async function list() {
    const {missions} = await get('/api/missions');
    return missions.filter(m => m.mode === 'exercise');
  }
  // Details own the managed originals and incidents. The legacy event feed excludes both.
  async function details(rows) {
    const result = new Array(rows.length);
    let position = 0;
    async function next() {
      while (position < rows.length) {
        const index = position++;
        result[index] = await mission(rows[index].mission_id);
      }
    }
    await Promise.all(Array.from({length:Math.min(rows.length, 4)}, next));
    return result;
  }
  return {get, mission, list, details};
}

// Retain only the unconfirmed request. The server remains authoritative across reloads.
const key = 'fusion01.session.pending.v2';
const actions = new Set(['actions', 'captures', 'incidents', 'observations', 'follow-ups']);
export function destination({mid, resource, body}) {
  if (typeof body !== 'string') throw Error('待核对操作缺少原文');
  const data = JSON.parse(body);
  if (!Number.isSafeInteger(data.expected_revision) || data.expected_revision < 0 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(data.action_id)) throw Error('待核对操作号或版本不完整');
  if (resource === 'create' && !mid && data.expected_revision === 0 && data.mode === 'exercise') return '/api/missions';
  if (typeof mid !== 'string' || !missionID.test(mid) || !actions.has(resource) || data.expected_revision < 1) throw Error('待核对任务路径不完整');
  if (resource === 'follow-ups') {
    if (mid !== data.mission_id) throw Error('复检任务编号不匹配');
    return '/api/missions/follow-ups';
  }
  return '/api/missions/' + mid + '/' + resource;
}

export function verifyReceipt(operation, status, value) {
  const {resource, body, mid} = operation;
  const data = JSON.parse(body);
  if (status !== (['actions','follow-ups'].includes(resource) ? 200 : 201)) return false;
  if (!missionID.test(value?.mission_id) || (mid && value.mission_id !== mid) ||
      value.revision !== data.expected_revision + 1) return false;
  switch (resource) {
    case 'create': return value.status === 'planned';
    case 'captures': return photoID.test(value.evidence_id) && /^[a-f0-9]{64}$/.test(value.sha256) &&
      value.image_url === '/api/evidence/' + value.evidence_id + '/image';
    case 'incidents': return value.status === 'active' && incidentID.test(value.event_id) && value.evidence_id === data.evidence_id &&
      value.observation_id === data.observation_id;
    case 'observations': return value.status === 'active' && observationID.test(value.observation_id);
    case 'follow-ups': return value.follow_up_id === data.follow_up_id;
    case 'actions':
      return value.status === ({activate:'active', close:'closed', cancel:'cancelled', edit:'planned'})[data.action] &&
        (data.action !== 'close' || /^[a-f0-9]{64}$/.test(value.report_sha256));
    default: return false;
  }
}

export function journal(storage, send = request) {
  let pending, writing = false;
  try {
    const saved = JSON.parse(storage?.getItem(key) || 'null');
    if (saved) {
      destination(saved);
      pending = saved;
    }
  } catch { /* Never send a malformed or foreign envelope. */ }
  function remember(operation) {
    pending = operation;
    try {
      if (operation) storage?.setItem(key, JSON.stringify(operation));
      else storage?.removeItem(key);
    } catch { /* The in-memory copy is still available in this document. */ }
  }
  async function submit(replay = false) {
    if (writing || !pending) throw Error('正在核对本次写入，请勿重复操作。');
    writing = true;
    const operation = pending;
    try {
      const {status, value} = await send(destination(operation), AbortSignal.timeout(15000), {
        method:'POST', body:operation.body, capture:operation.resource === 'captures',
      });
      if (!verifyReceipt(operation, status, value)) throw Error('操作回执不匹配');
      remember();
      return {operation, value};
    } catch (error) {
      // The mission service checks the original action_id before rejecting a repeated
      // capture. A confirmed camera failure leaves the operator free to record text.
      const definitive = ['REVISION_CONFLICT','INVALID_REQUEST','EVIDENCE_CONFLICT','INVALID_EVIDENCE',
        'STATE_CONFLICT','ACTION_ID_CONFLICT','CAMERA_UNAVAILABLE','BODY_SIZE_INVALID'];
      if (error.rejected && (!replay || definitive.includes(error.code))) remember();
      if (pending && error.code !== 'AUTH_REQUIRED') {
        throw Error('回执中断或不完整。请核对原操作号，保留原文重试。');
      }
      throw error;
    } finally {
      writing = false;
    }
  }
  return {
    get pending() { return pending; },
    get writing() { return writing; },
    retry:() => submit(true),
    write(m, resource, fields) {
      if (pending) throw Error('有待核对的提交，请先核对原操作。');
      const mid = m?.mission_id;
      const data = {...fields, action_id:crypto.randomUUID(), expected_revision:m?.revision ?? 0};
      const operation = {mid, resource, body:JSON.stringify(data)};
      destination(operation);
      remember(operation);
      return submit();
    },
  };
}
