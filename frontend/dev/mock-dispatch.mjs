// Process-local office records. Swarm facts always come from this listener's native session objects.
import {randomBytes} from 'node:crypto';
import {canonical, check, digest, fields, integer, query, readJson, send} from './mock-http.mjs';
import {overview} from './mock-overview.mjs';

const actor = '部署授权操作席';
const mid = /^MIS-[a-f0-9]{32}$/;
const event = /^EVT-API-[0-9A-F]{12}$/;
const manual = /^WO-MAN-[0-9a-f]{32}$/;
const order = /^WO-(?:EVT-API-[0-9A-F]{12}|MAN-[0-9a-f]{32})$/;
const notice = /^N-(?:[SM]-[0-9a-f]{32}-(?:V[1-9][0-9]{0,18}|I[0-9a-f]{32})|P-[0-9a-f]{32})$/;
const transitions = {draft:{reject:'rejected',approve:'approved'}, approved:{acknowledge:'acknowledged'},
  acknowledged:{feedback:'awaiting_acceptance'}, awaiting_acceptance:{return_for_followup:'acknowledged',accept:'resolved'}};
const names = {draft:'待审批', approved:'待签收', acknowledged:'待反馈', awaiting_acceptance:'待验收',
  resolved:'已验收', rejected:'已拒绝',needs_review:'转复核'};
const priorities = ['low','normal','high','urgent'];
const scopes = ['create_order','order_action','publish','read'];
const editKeys = ['title','requirements','owner_role','due_at','priority'];
const common = {source:['manual','swarm'], pending:['true','false'], mission_id:mid, owner_role:/^[^<>\x00-\x1f]{1,64}$/};
const orders = {...common, status:Object.keys(names), priority:priorities, incident_id:event,
  related_incident_id:event, related_order_id:order, target_id:/^[^<>\x00-\x1f]{1,100}$/};
const inbox = {...common, order_id:order, unread:['true','false'], type:['announcement','review','evidence','work_order']};

function found(value) {
  check(value, '未找到对应记录', 404, 'NOT_FOUND');
  return value;
}

const valid = (key, re) => typeof key === 'string' && re.test(key);
function plain(value, size) {
  check(typeof value === 'string' && value.trim() && [...value].length <= size &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f<>]/.test(value));
  return value.trim();
}

function editable({title,owner_role,requirements,priority='normal',due_at=null}) {
  check(priorities.includes(priority));
  if (due_at !== null) {
    check(valid(due_at,/^\d{4}-\d\d-\d\dT[0-2]\d:[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/) &&
      Number.isFinite(Date.parse(due_at)) && due_at.slice(11,13) < '24' && !due_at.startsWith('0000') &&
      new Date(due_at.slice(0,10)).toISOString().startsWith(due_at.slice(0,10)));
    due_at = new Date(due_at).toISOString();
    check(/^[0-9]{4}-/.test(due_at) && !due_at.startsWith('0000'));
  }
  return {title:plain(title,120),owner_role:plain(owner_role,64),requirements:plain(requirements,2000),priority,due_at};
}

function options(status) {
  const allowed_actions = Object.keys(transitions[status] || {});
  if (status === 'draft') allowed_actions.unshift('edit');
  return {allowed_actions, pending:!!allowed_actions.length, required_inputs:Object.fromEntries(
    allowed_actions.map(a => [a,a === 'edit' ? ['note','changes'] : ['note']]))};
}

function localSummary({requirements,reason,...data}) {
  return {...data, ...options(data.status)};
}

function workEvent(e) {
  return e.type === 'workorder.created' || e.type === 'workorder.updated';
}

function project(s, full = false) {
  const {session_id,incident_id,mission_binding,work_order:wo,work_order_version:version,report_id,lesson_id} = s;
  const first = s.events.find(workEvent);
  const last = s.events.findLast(workEvent);
  const allowed_actions = s.status === 'waiting_human' ? s.pending_action.actions : [];
  const {order_id,status,plan,receipts} = wo;
  const result = {source:'swarm',order_id,session_id,incident_id,mission_id:mission_binding?.mission_id ?? null,
    target_id:s.point, fixture:true, title:plan.steps[0]?.action || '事件处置',owner_role:plan.steps[0]?.owner_role ?? null,
    priority:null,due_at:null,status,session_status:s.status, version,accepted:status === 'resolved',
    created_at:first.timestamp,updated_at:last.timestamp,allowed_actions,pending:!!allowed_actions.length,
    unavailable_reason:null,required_inputs:Object.fromEntries(allowed_actions.map(a =>
      [a,a === 'feedback' ? ['note','evidence_refs'] : ['note']]))};
  if (!full) return result;
  const {pending_action,assessment,evidence,next_step} = overview(s,last.timestamp);
  return {...result,receipts,plan,report_id,lesson_id,mission_binding,pending_action,assessment,evidence,next_step,
    original_evidence_id:s.original.evidence_id,
    last_sequence:String(s.events.length), committed_sequence:String(last.sequence),
    registration:history(s).findLast(row => row.type === 'approval.received') ?? null};
}

function history(s) {
  const items = [];
  for (const {payload:p,timestamp:at,type,sequence} of s.events) {
    const entry = {sequence:String(sequence),at,type};
    if (type === 'approval.received' && p.update.order_id && p.action !== 'record_review') {
      items.push({...entry,version:null,action:p.action,action_id:p.client_action_id});
    } else if (type === 'workorder.created' || type === 'workorder.updated') {
      const receipt = p.receipts.at(-1);
      items.push({...entry,version:p.receipts.length+1,status:p.status,...(receipt && {action:receipt.action,receipt})});
    }
  }
  return items;
}

function notifications(s) {
  const rows = new Map();
  for (const e of s.events) {
    const p = e.payload;
    let key, type, title, pending;
    const version = workEvent(e) ? p.receipts.length+1 : null;
    if (version) {
      key = 'V' + version;
      type = 'work_order';
      title = '工单' + names[p.status];
      pending = version === s.work_order_version && s.status === 'waiting_human';
    } else if (e.type === 'approval.required' && !p.work_order_id) {
      key = 'I' + digest(p.interrupt_id).slice(0,32);
      const photo = p.actions.includes('supply_photo');
      type = photo ? 'evidence' : 'review';
      title = photo ? '待补证' : '待复核';
      pending = p.interrupt_id === s.pending_action?.interrupt_id;
    } else continue;
    const notification_id = 'N-S-' + s.session_id.slice(6) + '-' + key;
    rows.set(key,{notification_id,source:'swarm',type,title,owner_role:s.work_order?.plan.steps[0]?.owner_role ?? null,
      created_at:e.timestamp,order_id:s.work_order?.order_id ?? null,mission_id:s.mission_binding?.mission_id ?? null,
      session_id:s.session_id,incident_id:s.incident_id,version,status:p.status ?? null,
      action:p.receipts?.at(-1)?.action ?? null,pending,current_status:version ? s.work_order.status : s.status,
      reason:pending ? null : ['completed','cancelled'].includes(s.status) ? 'ended' : 'superseded'});
  }
  return [...rows.values()];
}

function pages(now) {
  const cache = new Map();
  const invalid = () => check(false,'分页参数无效或已过期，请刷新首屏',400,'INVALID_CURSOR');
  return (url, spec, load) => {
    const {limit='20',cursor,...params} = query(url,[...Object.keys(spec),'limit','cursor']);
    check([...url.searchParams.values()].every(Boolean));
    if (!/^(?:[1-9][0-9]?|100)$/.test(limit)) invalid();
    const binding = canonical([url.pathname,limit,params]);
    for (const [id,entry] of cache) if (entry.expires <= now()) cache.delete(id);
    let result, offset = 0, expires;
    if (cursor) {
      const saved = cache.get(cursor);
      if (saved?.binding !== binding) invalid();
      ({result,offset,expires} = saved);
      if (saved.page) return saved.page;
    } else {
      for (const [key,value] of Object.entries(params)) {
        const rule = spec[key];
        check(Array.isArray(rule) ? rule.includes(value) : valid(value,rule));
        if (key === 'pending' || key === 'unread') params[key] = value === 'true';
      }
      result = structuredClone(load(params));
      expires = now()+300000;
    }
    const total = result.items.length;
    const end = offset + Number(limit);
    const next_cursor = end < total ? randomBytes(24).toString('base64url') : null;
    const page = {...result, total, items:result.items.slice(offset,end),next_cursor};
    if (cursor) cache.get(cursor).page = page;
    if (next_cursor) {
      if (cache.size >= 256) cache.delete(cache.keys().next().value);
      cache.set(next_cursor,{binding,expires,result,offset:end});
    }
    return page;
  };
}

export function makeDispatch({swarm, missions, evidence, makeId, stamp, now, readinessFault}) {
  const records = new Map(), notices = new Map(), reads = new Set(), receipts = new Map();
  const page = pages(now);
  const disabled = readinessFault === 'LIVE_DISABLED';
  let position = 0;
  const sessions = () => [...swarm.records()];
  const incident = id => sessions().find(s => s.incident_id === id);
  const remote = oid => found(sessions().find(s => s.work_order?.order_id === oid));
  const local = oid => found(records.get(oid));
  const snapshot = oid => local(oid).at(-1).snapshot;

  function eventInfo(id) {
    const reported = found(evidence.eventsById.get(id));
    const original = found(evidence.records.get(reported.evidence_id));
    const mission_id = missions.binding(id)?.mission_id ?? null;
    return {mission_id, target_id:original.inspection_point_id, fixture:original.source_type === 'mock_robot'};
  }

  function mission(id, point) {
    const m = missions.lookup(id);
    check(m && (!point || m.targets.some(t => t.target_id === point)), '任务或点位不匹配');
    return m;
  }

  function links(data) {
    let {mission_id=null,target_id=null,related_order_id=null,related_incident_id=null,reason=null,relation=null} = data;
    let fixture = null;
    check(mission_id === null || valid(mission_id,mid));
    check(target_id === null || valid(target_id,/^[\p{L}\p{N}_.-]{1,100}$/u));
    if (relation === 'supplement') {
      plain(reason,500);
      check(('related_order_id' in data) !== ('related_incident_id' in data) &&
        (related_order_id === null) !== (related_incident_id === null));
      let parent;
      if (related_order_id !== null) {
        check(valid(related_order_id,order));
        parent = detail(related_order_id);
        check(parent.relation !== 'supplement');
        related_incident_id = parent.incident_id;
      } else {
        check(valid(related_incident_id,event));
        parent = eventInfo(related_incident_id);
      }
      check((mission_id === null || mission_id === parent.mission_id) &&
        (target_id === null || target_id === parent.target_id));
      ({mission_id,target_id,fixture} = parent);
    } else check(!['related_order_id','related_incident_id','reason','relation'].some(k => Object.hasOwn(data,k)));
    if (mission_id) fixture = mission(mission_id,target_id).mode === 'exercise';
    return {mission_id,target_id,fixture,relation,reason,related_order_id,related_incident_id};
  }

  function references(obj, refs) {
    const {related_incident_id:id,mission_id,target_id} = obj;
    const m = mission_id ? missions.lookup(mission_id) : null;
    for (const ref of refs) {
      const record = evidence.records.get(ref);
      const photo = m?.photos.find(item => item.evidence_id === ref);
      const belongs = record?.event_id || sessions().find(s => s.events.some(e =>
        e.type === 'evidence.created' && e.payload.id === ref))?.incident_id;
      check(record && target_id && record.inspection_point_id === target_id && obj.fixture &&
        (!id || id === belongs) && (mission_id ?
          photo?.observation_id && photo.target_id === target_id && (photo.purpose !== 'feedback' || belongs) :
          id && !record.managed), '只能引用本事件或本任务点位已登记的证据',400,'INVALID_EVIDENCE');
      check(evidence.intact(record),'证据原图不可核验',409,'EVIDENCE_CONFLICT');
    }
  }

  function detail(oid) {
    let result;
    if (manual.test(oid)) {
      const obj = snapshot(oid);
      const entries = local(oid).slice(1).map(({sequence,type,snapshot,...record}) => record);
      result = {...obj,...options(obj.status),receipts:entries,report_id:null,lesson_id:null,
        mission_binding:null,pending_action:null,registration:null};
    } else result = project(remote(oid),true);
    result.supplements = [...records.values()].map(entries => entries.at(-1).snapshot)
      .filter(row => row.related_order_id === oid || (result.incident_id && row.related_incident_id === result.incident_id))
      .map(row => row.order_id);
    return result;
  }

  function persist(obj, action, action_id, note, evidence_refs) {
    const {order_id,version,status,updated_at:at,mission_id,target_id,owner_role,related_order_id,related_incident_id} = obj;
    const notification_id = 'N-M-' + order_id.slice(7) + '-V' + version;
    const receipt = {order_id,version,previous_version:version-1,status,action};
    const rows = records.get(order_id) || [];
    rows.push({...receipt,action_id,note,evidence_refs,actor,at,mission_id,target_id,related_order_id,related_incident_id,
      registration:'人工登记', sequence:String(version),type:'manual.committed',snapshot:obj});
    records.set(order_id,rows);
    position++;
    notices.set(notification_id,{notification_id,type:'work_order',source:'manual',order_id,status,version,created_at:at,
      action,title:(action === 'edit' ? '草稿已修改' : '工单' + names[status]) + ' · ' + obj.title,
      mission_id,owner_role,session_id:null,incident_id:null});
    return {...receipt,notification_id};
  }

  function create(body, at) {
    fields(body,[...editKeys,'action_id','mission_id','target_id','related_order_id','related_incident_id','reason','relation']);
    const data = {...editable(body),...links(body),order_id:makeId('WO-MAN'),source:'manual',version:1,status:'draft',
      incident_id:null,session_id:null,session_status:null,unavailable_reason:null,accepted:false,created_at:at,updated_at:at};
    return persist(data,'create',body.action_id,data.reason || '创建人工工单',[]);
  }

  function change(oid, body, at) {
    const {action,expected_version,evidence_refs=[]} = body;
    check(typeof action === 'string' && integer(expected_version,1));
    const extra = action === 'feedback' ? ['evidence_refs'] : action === 'edit' ? ['changes'] : [];
    fields(body,['action','action_id','expected_version','note',...extra]);
    const note = plain(body.note,2000);
    const obj = {...snapshot(oid)};
    check(obj.version === expected_version, '请刷新版本',409,'REVISION_CONFLICT');
    check(options(obj.status).allowed_actions.includes(action),'当前状态不能执行此操作',409,'STATE_CONFLICT');
    if (action === 'edit') {
      fields(body.changes,editKeys);
      const updated = editable({...obj,...body.changes});
      check(editKeys.some(k => updated[k] !== obj[k]));
      Object.assign(obj,updated);
    } else obj.status = transitions[obj.status][action];
    check(Array.isArray(evidence_refs) && evidence_refs.length <= 10 && evidence_refs.every(id => valid(id,/^EV-[A-F0-9]{32}$/)) &&
      evidence_refs.length === new Set(evidence_refs).size);
    references(obj,evidence_refs);
    return persist({...obj,version:obj.version+1,updated_at:at,accepted:obj.status === 'resolved'},
      action,body.action_id,note,evidence_refs);
  }

  function publish(body, at) {
    fields(body,['title','content','action_id','owner_role','mission_id','order_id']);
    const title = plain(body.title,120), content = plain(body.content,2000);
    const owner_role = 'owner_role' in body ? plain(body.owner_role,64) : null;
    let {mission_id=null,order_id=null} = body;
    check(!('order_id' in body && 'mission_id' in body));
    if ('order_id' in body) {
      check(valid(order_id,order));
      mission_id = detail(order_id).mission_id;
    } else if ('mission_id' in body) {
      check(valid(mission_id,mid));
      mission(mission_id);
    }
    const notification_id = makeId('N-P');
    notices.set(notification_id,{notification_id,type:'announcement',source:'manual',title,content,owner_role,
      created_at:at,order_id,mission_id,actor,version:null,session_id:null,incident_id:null,status:null,action:null});
    return {notification_id};
  }

  function messages(full = false) {
    const rows = [...notices.values()].map(item => {
      const current = item.order_id && manual.test(item.order_id) ? snapshot(item.order_id) : null;
      const open = current && item.type === 'work_order' && options(current.status).pending;
      const pending = !!open && current.version === item.version;
      const reason = pending || item.type !== 'work_order' ? null : open ? 'superseded' : 'ended';
      const row = {...item,pending,reason,current_status:current?.status ?? null};
      if (!full) delete row.content;
      return row;
    });
    return [...rows,...sessions().flatMap(notifications)].map(item => ({...item,unread:!reads.has(item.notification_id)}));
  }

  function snapshotStatus(oid) {
    return manual.test(oid) ? snapshot(oid) : remote(oid).work_order;
  }

  function mark(body) {
    fields(body,['notification_ids','action_id']);
    const ids = body.notification_ids;
    check(Array.isArray(ids) && integer(ids.length,1,100) && ids.every(id => valid(id,notice)) &&
      new Set(ids).size === ids.length);
    const all = new Set(messages().map(item => item.notification_id));
    found(ids.every(id => all.has(id)));
    ids.forEach(id => reads.add(id));
    return {notification_ids:ids};
  }

  function mutate(scope, oid, body) {
    const {action_id} = body;
    check(valid(action_id,/^[A-Za-z0-9_.:-]{1,100}$/));
    const prior = receipts.get(action_id);
    if (scope === 'lookup') {
      check(scopes.includes(body.scope));
      const targeted = body.scope === 'order_action';
      fields(body, targeted ? ['action_id','scope','order_id'] : ['action_id','scope']);
      if (targeted) check(valid(body.order_id,manual));
      return found(prior?.scope === body.scope && prior.oid === body.order_id && prior.receipt);
    }
    const request = canonical(body);
    if (prior) {
      check(scope === prior.scope && oid === prior.oid && prior.request === request,
        '操作编号已用于其他请求',409,'ACTION_ID_CONFLICT');
      return prior.receipt;
    }
    const at = stamp();
    const data = scope === 'create_order' ? create(body,at) : scope === 'publish' ? publish(body,at) :
      scope === 'read' ? mark(body) : change(oid,body,at);
    const receipt = {action_id,scope,actor,at,...data};
    receipts.set(action_id,{scope,oid,request,receipt});
    return receipt;
  }

  function listing(isInbox, params) {
    const all = sessions();
    const sources = {}, watermarks = {};
    if (params.source !== 'manual' || params.incident_id) {
      sources.swarm = disabled ? 'absent' : 'available';
      watermarks.swarm = String(all.reduce((n,s) => n+s.events.length,0));
    }
    if (params.source !== 'swarm') {
      sources.manual = receipts.size || all.length ? 'available' : 'absent';
      watermarks.manual = String(isInbox ? notices.size : position);
    }
    const rows = isInbox ? messages() : [
      ...all.filter(s => s.work_order).map(s => project(s)),
      ...[...records.values()].map(entries => localSummary(entries.at(-1).snapshot))];
    const id = isInbox ? 'notification_id' : 'order_id';
    const items = rows.filter(item => Object.entries(params).every(([key,value]) => item[key] === value))
      .sort((a,b) => a.created_at === b.created_at ? (a[id] > b[id] ? -1 : 1) : a.created_at > b.created_at ? -1 : 1);
    const result = {items,partial:false,sources,count_scope:Object.keys(sources),watermarks,
      pending_count:items.filter(item => item.pending).length};
    if (isInbox) result.unread_count = items.filter(item => item.unread).length;
    if (params.incident_id) {
      const incident_id = params.incident_id;
      const {mission_id,target_id} = eventInfo(incident_id);
      const s = incident(incident_id);
      result.locator = {mission_id,target_id,incident_id,session_id:s?.session_id ?? null,
        order_id:s?.work_order?.order_id ?? null,state:s?.work_order ? 'ordered' : s?.status ?? 'not_started',
        unavailable_reason:disabled ? 'LIVE_DISABLED' : null};
    }
    return result;
  }

  return async function dispatch(req, res, url) {
    const match = found(/^\/api\/(work-orders|notifications|dispatch)(?:\/([^/]+)(?:\/([^/]+))?)?$/.exec(url.pathname));
    const [,root,key,suffix] = match;
    const isInbox = root === 'notifications';
    const isOrder = root === 'work-orders' && valid(key,order);
    if (req.method === 'GET') {
      if (!key && root !== 'dispatch') return send(res,200,page(url,isInbox ? inbox : orders,p => listing(isInbox,p)));
      if (isOrder && suffix === 'timeline') return send(res,200,page(url,{},() => {
        const items = manual.test(key) ? local(key) : history(remote(key));
        return {order_id:key,items,through:items.at(-1).sequence};
      }));
      check(!url.search);
      if (isOrder && !suffix) return send(res,200,detail(key));
      if (isInbox && valid(key,notice) && !suffix) {
        const item = found(messages(true).find(n => n.notification_id === key));
        if (item.order_id) item.current_status = snapshotStatus(item.order_id).status;
        return send(res,200,item);
      }
    } else if (req.method === 'POST') {
      check(!url.search && !req.headers['transfer-encoding']);
      const data = await readJson(req,16384);
      if (root === 'dispatch' && key === 'receipts' && suffix === 'lookup') {
        return send(res,200,mutate('lookup',undefined,data));
      }
      if (!key && root !== 'dispatch') {
        res.writeStarted = true;
        return send(res,201,mutate(isInbox ? 'publish' : 'create_order',undefined,data));
      }
      if (isInbox && key === 'read' && !suffix) {
        res.writeStarted = true;
        return send(res,200,mutate('read',undefined,data));
      }
      if (isOrder && suffix === 'actions') {
        res.writeStarted = true;
        if (manual.test(key)) return send(res,200,mutate('order_action',key,data));
        const s = remote(key);
        check(key === data.work_order_id && (data.session_id === undefined || data.session_id === s.session_id));
        return send(res,202,swarm.submit(s.session_id,data));
      }
    }
    found(false);
  };
}
