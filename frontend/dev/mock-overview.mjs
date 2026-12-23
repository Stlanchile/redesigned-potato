// The synthetic provider executes turns synchronously. Only its journal can
// attest to a role's work, including turns with a message but no start marker.
import {check, query, send} from './mock-http.mjs';

const agents = [
  {id:'sense', name:'感知', duty:'采集、整理证据并记录缺口',
    inputs:['incident','evidence_request'], outputs:['evidence_bundle']},
  {id:'analysis', name:'研判', duty:'核对依据、评估风险并提出建议',
    inputs:['evidence_bundle','knowledge_result'],
    outputs:['evidence_request','knowledge_request','plan','no_action','needs_review']},
  {id:'handle', name:'处置', duty:'生成工单并跟踪人工处置进度',
    inputs:['plan','work_update'], outputs:['work_order']},
  {id:'summarize', name:'复盘', duty:'整理验收结果、生成报告和候选经验',
    inputs:['work_order'], outputs:['incident_report']},
];
const waiting = {needs_review:'等待人工复核', waiting_evidence:'等待补拍', waiting_human:'等待人工处理工单'};
const actions = {approve:'审批', reject:'拒绝', acknowledge:'签收', feedback:'处置反馈',
  return_for_followup:'退回跟进', accept:'验收', request_review:'请求复核', supply_photo:'补拍',
  reassess:'重新研判', record_review:'登记复核结论'};
const orderSteps = {draft:'approve', approved:'acknowledge', acknowledged:'feedback', awaiting_acceptance:'accept'};
const labels = {approve:'核对依据并审批工单', acknowledge:'签收已审批工单',
  feedback:'提交处置反馈和新的现场照片', accept:'核对处置回执并验收或退回',
  supply_photo:'提交同一点位的新照片', review:'核对依据并登记复核结果',
  failure_recovery:'核对失败记录后决定是否重试', reported:'查看事件报告',
  review_closed:'复核已登记，无需继续操作', cancelled:'无需继续操作'};

function active(s) {
  if (s.status !== 'running') return null;
  const last = s.events.findLast(e => ['session.started','agent.started','agent.completed','agent.failed'].includes(e.type));
  return last?.type === 'agent.started' && agents.some(a => a.id === last.payload.agent) ? last.payload.agent : null;
}

function team(sessions, as_of) {
  const session_counts = {queued:0,running:0,waiting_human:0,waiting_evidence:0,needs_review:0,failed:0,completed:0,cancelled:0};
  const roles = agents.map(({id}) => ({id, running_sessions:0}));
  const pending = [];
  const rank = status => Object.keys(waiting).indexOf(status);
  for (const s of sessions.values()) {
    const {session_id, incident_id, status} = s;
    session_counts[status]++;
    const role = roles.find(a => a.id === active(s));
    if (role) role.running_sessions++;
    if (waiting[status]) pending.push({session_id,incident_id,status,label:waiting[status]});
  }
  pending.sort((a,b) => rank(a.status)-rank(b.status) || a.session_id.localeCompare(b.session_id));
  return {as_of, total_sessions:sessions.size, session_counts, agents:roles,
    human_pending_count:pending.length, pending_items:pending.slice(0,10), pending_truncated:pending.length>10};
}

function roster(s) {
  return agents.map(({id,name}) => {
    const last = s.events.findLast(e =>
      (e.type === 'agent.message' && e.payload.sender === id) ||
      (['agent.started','agent.completed','agent.failed'].includes(e.type) && e.payload.agent === id));
    const state = !last ? 'not_started' : last.type === 'agent.failed' ? 'failed' :
      last.type !== 'agent.started' ? 'completed' : active(s) === id ? 'running' : 'interrupted';
    const label = {not_started:'尚无执行记录', completed:'已提交模拟记录', failed:'最近一轮失败',
      running:'正在执行', interrupted:'最近一轮中断'}[state];
    return {id,state,summary:name+' · '+label};
  });
}

function evidenceFor(s, assessment) {
  const photos = new Map([[s.original.evidence_id, 'observed']]);
  const readings = new Map(), documents = new Map(), gaps = new Map();
  const gap = (kind, source, evidence_refs = []) =>
    gaps.set([kind,source,...evidence_refs].join('/'), {kind,source,evidence_refs});
  for (const {type,payload:p} of s.events) {
    if (type === 'tool.unavailable' && p.tool.startsWith('sensor.')) gap('unavailable',p.tool.slice(7));
    if (type === 'tool.completed' && p.tool.startsWith('sensor.')) {
      for (const g of p.data.gaps ?? []) gap(g.kind, p.tool.slice(7), g.evidence_refs);
    }
    if (type !== 'agent.message') continue;
    if (p.kind === 'knowledge_result') {
      if (!p.payload.excerpts.length) gap(p.payload.outcome === 'conflict' ? 'knowledge_conflict' : 'no_match','knowledge');
      for (const {id,document_id,version,revision_digest} of p.payload.excerpts) {
        documents.set(id,{id,document_id,version,revision_digest,
          usage:assessment?.knowledge_refs.includes(id) ? 'cited':'retrieved'});
      }
    }
    if (p.kind !== 'evidence_bundle') continue;
    for (const {id,source,observed_at,status,metadata} of p.payload.observations) {
      if (source === 'photo') photos.set(id,'observed');
      else {
        const {source_id,asset_id,metric,value,unit,batch_digest,revision} = metadata;
        readings.set(id,{id,source_id,asset_id,metric,value,unit,observed_at,status,batch_digest,revision,
          usage:assessment?.evidence_refs.includes(id) ? 'cited':'observed'});
      }
    }
  }
  for (const id of s.feedbackRefs) photos.set(id, 'receipt');
  const all = [...photos].map(([id,usage]) => ({id,source:'mock_robot',
    usage:assessment?.evidence_refs.includes(id) ? 'cited':usage})).concat([...readings.values()]);
  const priority = (a,b) => Number(b.usage==='cited')-Number(a.usage==='cited');
  const visible = all.sort(priority).slice(0,64);
  return {photos:visible.filter(item=>item.source), sensors:visible.filter(item=>item.metric),
    knowledge:[...documents.values()].sort(priority).slice(0,16), gaps:[...gaps.values()].slice(0,16),
    truncated:all.length>64 || documents.size>16 || gaps.size>16};
}

export function overview(s, as_of) {
  const {session_id,incident_id,mission_binding,status,report_id,lesson_id} = s;
  const p = s.pending_action;
  const pending_action = p && {interrupt_id:p.interrupt_id,actions:p.actions,
    ...(p.work_order_id && {work_order_id:p.work_order_id,expected_version:p.expected_version})};
  const order = s.work_order;
  const work_order = order && {order_id:order.order_id,version:s.work_order_version,status:order.status,
    accepted:order.status==='resolved' && order.receipts.at(-1)?.action==='accept' &&
      order.receipts.at(-2)?.action==='feedback' && !!order.receipts.at(-2).evidence_refs.length};
  const [stage,current_step] = {
    waiting_evidence:['evidence_collection','supply_photo'], needs_review:['manual_review','review'],
    waiting_human:['work_order',orderSteps[order?.status]], failed:['failed','failure_recovery'],
    completed:['completed',report_id?'reported':'review_closed'], cancelled:['cancelled','cancelled'],
    queued:['scheduling','queued'], running:['processing','between_steps'],
  }[status];
  const owner = waiting[status] || status==='failed' ? 'operator' :
    ['running','queued'].includes(status) ? 'runtime':'none';
  const required_inputs = Object.fromEntries((p?.actions ?? []).map(a =>
    [a,['feedback','supply_photo'].includes(a) ? ['note','evidence_refs']:['note']]));
  const label = labels[current_step] ?? '等待当前步骤完成，无需人工操作';
  const latest = s.messages.findLast(m => m.sender==='analysis' && ['plan','no_action','needs_review'].includes(m.kind));
  const historical = ['rejected','needs_review'].includes(order?.status) || (status==='cancelled' && !!order);
  const assessment = latest ? {message_id:latest.id, decision:latest.kind,
    finding:latest.kind==='needs_review'?'insufficient':'unknown',
    recorded_severity:latest.payload.severity ?? null,
    severity:historical ? 'unassessed' : latest.payload.severity ?? 'unassessed',
    basis:historical?'historical':'recorded', evidence_refs:latest.payload.evidence_refs,
    knowledge_refs:latest.payload.knowledge_refs ?? []} : null;
  const result = {completed:work_order?.accepted?'工单已验收':'会话已结束',failed:'本轮执行失败',
    cancelled:'会话已取消',waiting_human:'已记录模拟处置建议'}[status] ?? waiting[status] ?? '等待执行';
  return {session_id,incident_id,mission_binding,as_of,last_sequence:s.events.length,
    provenance:s.events[0].provenance,status,stage,current_step,active_agent:active(s),
    summary:'模拟演练，'+result+'。'+label+'。',agents:roster(s),initial_risk:s.original.risk_level,
    assessment,evidence:evidenceFor(s,assessment),work_order,report_available:!!s.report,report_id,lesson_id,
    device_verification:'unknown',hazard_verification:'unknown',pending_action,next_step:{owner,label,required_inputs}};
}

const sessionLabels = {'session.created':'已建立协作会话','session.started':'开始执行',
  'session.failed':'本轮执行失败，可核对后重试','session.cancelled':'会话已取消','session.completed':'会话已结束'};
const messageLabels = {evidence_bundle:['evidence.collected','感知已整理证据并交给研判'],
  evidence_request:['evidence.requested','研判请求人工补拍'],plan:['assessment.plan','研判已提出处置建议'],
  needs_review:['assessment.needs_review','依据待核实，已转人工复核'],
  knowledge_result:['knowledge.retrieved','已将检索版本交给研判']};

function timeline(s, after, limit) {
  const {session_id,incident_id} = s;
  const items = [], seen = new Set();
  const last_sequence = s.events.length;
  let failed = false;
  for (const {type,payload:p,sequence,timestamp,event_id:id} of s.events) {
    let key = id;
    const item = {id,sequence,timestamp,type,actor:'runtime',summary:sessionLabels[type]};
    if (type === 'session.failed') failed = true;
    if (type === 'session.started' && failed) {
      item.summary = '开始重试';
      failed = false;
    }
    if (type === 'agent.message' && messageLabels[p.kind]) {
      if (p.sender === 'operator') continue;
      key = p.id;
      [item.type,item.summary] = messageLabels[p.kind];
      Object.assign(item,{message_id:p.id,actor:p.sender,recipient:p.recipient,
        evidence_refs:p.payload.evidence_refs ?? p.payload.observations?.map(o=>o.id) ?? []});
      const refs = p.payload.knowledge_refs ?? p.payload.excerpts?.map(k=>k.id);
      if (refs?.length) item.knowledge_refs = refs;
      else if (p.kind === 'knowledge_result') Object.assign(item,{type:'knowledge.unavailable',summary:'未取得可用知识依据'});
    } else if (type.startsWith('workorder.')) {
      const version = p.receipts.length + 1;
      key = p.order_id + '/' + version;
      Object.assign(item,{version,order_id:p.order_id,status:p.status,actor:'handle',
        summary:{draft:'已起草工单', approved:'工单已审批', acknowledged:'待提交现场反馈',
          awaiting_acceptance:'已登记反馈，等待验收', resolved:'工单已验收',
          rejected:'工单已拒绝', needs_review:'工单已转人工复核'}[p.status]});
    } else if (type === 'approval.required') {
      key = p.interrupt_id;
      item.actor = 'operator';
      item.summary = '等待操作席处理工单';
      if (p.actions.includes('supply_photo')) Object.assign(item,{type:'evidence.required',summary:'等待人工补拍'});
      if (p.actions.includes('record_review')) Object.assign(item,{type:'review.required',summary:'等待人工复核'});
    } else if (type === 'approval.received') {
      key = p.action_id;
      Object.assign(item,{action:p.action, evidence_refs:p.update.evidence_refs,
        actor:'operator',summary:'已登记人工操作：'+actions[p.action]});
    } else if (type === 'report.created') {
      key = p.message_id;
      Object.assign(item,{actor:'summarize',summary:'已生成事件报告'});
    } else if (type === 'lesson.pending_review') {
      key = p.lesson_id;
      Object.assign(item,{actor:'submit_lesson',lesson_id:key,summary:'已登记候选经验，等待审核'});
    } else if (type.startsWith('tool.') && p.tool.startsWith('sensor.') &&
        (type==='tool.unavailable' || p.data?.gaps?.length)) {
      key = p.call_id;
      Object.assign(item,{type:'evidence.gap',actor:'sense',summary:'传感核查记录了证据缺口',
        evidence_refs:[...new Set((p.data?.gaps ?? []).flatMap(g=>g.evidence_refs ?? []))]});
    }
    if (!item.summary || seen.has(key)) continue;
    seen.add(key);
    if (sequence <= after) continue;
    if (items.length===limit) return {session_id,incident_id,last_sequence,items,next_after:sequence-1,has_more:true};
    items.push(item);
  }
  const next_after = after > last_sequence ? JSON.rawJSON(after.toString()) : last_sequence;
  return {session_id,incident_id,last_sequence,items,next_after,has_more:false};
}

export const teamRoute = /^\/api\/(?:agents(?:\/status)?|swarm\/sessions\/(?:(.*)\/)?(overview|timeline))$/;

export function serveTeam(res, url, sessions, now, fault) {
  const [,sid,resource] = teamRoute.exec(url.pathname);
  const reply = value => send(res,200,value,undefined,{'X-RoadWatch-Mock':'true'});
  check(!resource || /^SWARM-[0-9a-f]{32}$/.test(sid),'查询参数无效');
  check(!url.search || resource==='timeline' && !/(&&|^\?&|&$)/.test(url.search),'查询参数无效',
    400,resource==='timeline' ? 'INVALID_CURSOR' : 'INVALID_REQUEST');
  const {after='0',limit='20'} = query(url,['after','limit'],'INVALID_CURSOR');
  check(/^\d+$/.test(after) && BigInt(after)<2n**63n &&
    /^\d+$/.test(limit) && Number(limit)>=1 && Number(limit)<=100,'查询参数无效',400,'INVALID_CURSOR');
  if (url.pathname==='/api/agents') return reply({agents});
  check(!['LIVE_DISABLED','MODEL_CONFIG_INVALID','STORAGE_UNAVAILABLE','CHECK_TIMEOUT','CHECK_FAILED'].includes(fault),
    '业务快照暂不可用',503,fault==='CHECK_FAILED' ? 'SERVICE_UNAVAILABLE' : fault);
  const asOf = new Date(now()).toISOString();
  if (!resource) return reply(team(sessions,asOf));
  const s = sessions.get(sid);
  check(s,'未知会话',404,'NOT_FOUND');
  return reply(resource==='overview' ? overview(s,asOf) : timeline(s,BigInt(after),Number(limit)));
}
