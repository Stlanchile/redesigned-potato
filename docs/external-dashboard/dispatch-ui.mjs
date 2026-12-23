// DOM creation uses textContent and fixed, typed same-origin destinations.
export const labels = {create:'建单', approve:'审批', reject:'拒绝方案', acknowledge:'签收', feedback:'提交反馈',
  return_for_followup:'退回补充', accept:'验收', request_review:'转人工复核', edit:'编辑草稿'};
export const states = {draft:'待审批', approved:'待签收', acknowledged:'待反馈', awaiting_acceptance:'待验收',
  resolved:'已验收', rejected:'已拒绝', needs_review:'转复核', queued:'排队中', running:'处理中',
  failed:'执行失败', completed:'会话已完成', cancelled:'已取消', waiting_human:'等待操作员',
  waiting_evidence:'等待补拍', not_started:'尚未创建会话', no_action:'暂无处置方案',
  unavailable:'来源暂不可用', ordered:'已建工单'};
const categories = {work_order:'工单流转', announcement:'站内通知', review:'复核', evidence:'补证'};
export const priorities = {low:'低', normal:'普通', high:'高', urgent:'紧急'};
export const orderID = /^WO-(?:EVT-API-[0-9A-F]{12}|MAN-[0-9a-f]{32})$/;
export const missionID = /^MIS-[0-9a-f]{32}$/;
export const sessionID = /^SWARM-[0-9a-f]{32}$/;
export const incidentID = /^EVT-API-[0-9A-F]{12}$/;
export const photoID = /^EV-[0-9A-F]{32}$/;
export const noticeID = /^N-(?:[SM]-[0-9a-f]{32}-(?:V[1-9][0-9]{0,18}|I[0-9a-f]{32})|P-[0-9a-f]{32})$/;

export function route(hash) {
  const match = /^#\/(work-orders|notifications)(?:\/([^/?]+)|\?([a-z_]+)=([^&]+))?$/.exec(hash);
  if (!match) return;
  const [, page, id, key, value] = match;
  const inbox = page === 'notifications';
  if (id && !(inbox ? noticeID : orderID).test(id)) return;
  const keys = inbox ? {order_id:orderID, mission_id:missionID} :
    {incident_id:incidentID, related_incident_id:incidentID, mission_id:missionID};
  if (key && (!Object.hasOwn(keys, key) || !keys[key].test(value))) return;
  return {page, id, inbox, preset:key ? {[key]:value} : {}};
}

export function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function link(text, path) {
  const node = el('a', text);
  node.href = path;
  return node;
}

export function button(text, click, className) {
  const node = el('button', text, className);
  node.type = 'button';
  node.onclick = click;
  return node;
}

export function field(container, name, title, limit, required = false, value = '') {
  const label = el('label', title);
  const input = el(limit === 2000 && name !== 'note' ? 'textarea' : 'input');
  Object.assign(input, {name, maxLength:limit, required, value:value ?? ''});
  label.append(input);
  container.append(label);
  return input;
}

export function select(container, name, title, choices, value = '') {
  const label = el('label', title);
  const input = el('select');
  input.name = name;
  for (const [key, text] of Object.entries(choices)) input.add(new Option(text, key));
  input.value = value;
  label.append(input);
  container.append(label);
}

export function photo(id) {
  if (!photoID.test(id)) return el('span', '证据编号异常');
  const node = link('原图 · ' + id, '/api/evidence/' + id + '/image');
  node.target = '_blank';
  node.rel = 'noopener';
  return node;
}

export function references(data, fromOrder = false) {
  const nav = el('nav');
  if (missionID.test(data.mission_id)) nav.append(link('所属任务', '/#/missions/' + data.mission_id));
  if (sessionID.test(data.session_id)) nav.append(link('原工作台 ↗', '/swarm.html?mode=live&session=' + data.session_id));
  if (orderID.test(data.order_id)) nav.append(fromOrder ?
    link('相关消息', '/#/notifications?order_id=' + data.order_id) : link('当前工单', '/#/work-orders/' + data.order_id));
  if (orderID.test(data.related_order_id)) nav.append(link('关联原单', '/#/work-orders/' + data.related_order_id));
  if (incidentID.test(data.related_incident_id)) nav.append(link('主事件', '/#/work-orders?incident_id=' + data.related_incident_id));
  return nav;
}

const describe = fields => fields.filter(Boolean).join(' · ');
const source = data => data.relation ? '补充协作单' : data.source === 'manual' ? '人工' : 'Swarm';
const reasons = {ended:'待办已结束', superseded:'已被后续进展替代', LIVE_DISABLED:'Live 已关闭',
  RUNTIME_CLOSED:'运行时已关闭', STATE_CONFLICT:'来源记录不一致', STORAGE_BUSY:'存储繁忙',
  CHECK_TIMEOUT:'读取超时', STORAGE_UNAVAILABLE:'存储暂不可用', SERVICE_UNAVAILABLE:'服务暂不可用'};
const unread = item => item.unread == null ? '已读状态未知' : item.unread ? '未读' : '已读';

function decision(order) {
  const {assessment, evidence, plan} = order;
  const severity = {high:'高风险',medium:'中风险',low:'低风险',unassessed:'风险未评估'};
  const finding = {corroborated:'已有相互印证',conflict:'证据冲突',insufficient:'依据不足',unknown:'尚无印证结论'};
  const details = el('details');
  details.append(el('summary', '研判依据与原图 · ' + evidence.photos.length + ' 张'));
  if (assessment) {
    details.append(el('p', describe([assessment.basis === 'historical' ? '历史研判' : '已记录研判',
      severity[assessment.severity], finding[assessment.finding]])));
  }
  for (const text of plan.findings) details.append(el('p', text, 'plain'));
  const refs = [...plan.evidence_refs, ...plan.knowledge_refs];
  if (refs.length) details.append(el('p', '方案引用 · ' + refs.join('、'), 'fine'));
  for (const record of evidence.knowledge) {
    if (record.usage === 'cited') details.append(el('p', describe(['知识依据', record.document_id,
      record.version && '版本 ' + record.version, record.id]), 'fine'));
  }
  if (evidence.gaps.length || evidence.truncated) {
    details.append(el('p', '依据有缺口或未完整列出，请到原工作台核查。'));
  }
  for (const ref of evidence.photos) {
    const entry = photo(ref.id);
    const label = ref.id === order.original_evidence_id ? '事件原图' : ref.usage === 'receipt' ? '反馈照片' : '补充照片';
    entry.textContent = label + ' · ' + ref.id;
    details.append(entry);
  }
  return details;
}

export function orderHeader(data) {
  const box = el('div', '', 'facts');
  box.dataset.version = data.version;
  box.dataset.state = data.status;
  box.append(el('strong', states[data.status] + ' · v' + data.version, 'state'),
    el('h2', data.title), el('p', describe([source(data), data.fixture && '演练', data.owner_role,
      priorities[data.priority], data.target_id, data.incident_id, states[data.session_status]])), references(data, true));
  if (data.due_at) box.append(el('p', '截止 · ' + data.due_at));
  if (data.requirements) box.append(el('p', data.requirements, 'plain'));
  if (data.reason) box.append(el('p', '协作原因 · ' + data.reason));
  if (data.unavailable_reason) box.append(el('p', '只读 · ' + (reasons[data.unavailable_reason] || data.unavailable_reason)));
  if (data.plan) {
    for (const step of data.plan.steps) box.append(el('p', describe([step.owner_role,step.action,step.completion_check])));
    box.append(decision(data));
  }
  const latest = data.receipts.at(-1);
  if (latest) box.append(el('p', labels[latest.action] + ' · ' + latest.note, 'last-note'));
  if (data.registration) {
    const entry = data.registration;
    const pending = BigInt(entry.sequence) > BigInt(data.committed_sequence);
    box.append(el('p', describe(['登记 #' + entry.sequence, labels[entry.action], entry.action_id,
      pending ? '未见对应流转' : '工单已提交 #' + data.committed_sequence]), 'fine'));
  }
  return box;
}

export function audit(data) {
  const box = el('div', '', 'facts');
  box.append(el('h2', '业务回执 · ' + data.receipts.length));
  const list = el('ol');
  for (const row of data.receipts) {
    const item = el('li', describe([labels[row.action], row.registration, row.note]));
    item.append(el('span', describe([row.at, row.actor, row.action_id])));
    for (const id of row.evidence_refs) item.append(photo(id));
    list.append(item);
  }
  box.append(list);
  if (data.report_id) box.append(el('p', '事件报告 · ' + data.report_id));
  if (data.lesson_id) box.append(el('p', '候选经验 · ' + data.lesson_id));
  if (data.accepted) box.append(el('p', '工单已验收。现场隐患和设备状态仍需分别核实。'));
  if (!data.accepted && data.session_status === 'completed') box.append(el('p', '会话已结束，工单未验收。'));
  if (data.supplements === null) box.append(el('p', '协作记录暂不可用'));
  for (const id of data.supplements || []) {
    if (orderID.test(id)) box.append(link('协作单 · ' + id, '/#/work-orders/' + id));
  }
  return box;
}

export function timelineRows(items) {
  const list = el('ol');
  for (const row of items) {
    const item = el('li', describe(['#' + row.sequence, row.type === 'approval.received' ? '已登记' : '已提交 v' + row.version,
      labels[row.action || 'create'], states[row.status], row.at]));
    item.append(el('span', describe([row.action_id, row.note || row.receipt?.note])));
    if (row.snapshot) item.append(el('span', describe([row.snapshot.title, row.snapshot.requirements,
      row.snapshot.owner_role, priorities[row.snapshot.priority], row.snapshot.due_at])));
    list.append(item);
  }
  return list;
}

export function notice(data) {
  const box = el('div', '', 'facts');
  box.dataset.read = String(data.unread === false);
  box.append(el('strong', describe([categories[data.type], unread(data)]), 'state'), el('h2', data.title),
    el('p', describe([source(data), data.owner_role, data.created_at, data.actor])));
  if (data.content) box.append(el('p', data.content, 'plain'));
  if (data.version) box.append(el('p', '发生时 · v' + data.version + ' · ' + states[data.status]));
  box.append(el('p', describe([states[data.current_status], data.pending && '当前待办', reasons[data.reason] || data.reason])),
    references(data));
  return box;
}

export function filterForm(inbox, preset, apply) {
  const filter = el('form');
  filter.id = 'filters';
  const choice = (key, label, values) => select(filter, key, label, {'':'全部',...values}, preset[key]);
  const input = (key, title, limit = 64) => field(filter, key, title, limit, false, preset[key]);
  choice('source', '来源', {manual:'人工',swarm:'Swarm'});
  if (inbox) {
    choice('type','消息类型', categories);
    choice('unread','阅读状态', {true:'未读',false:'已读'});
    input('order_id', '工单编号');
  } else {
    choice('status','工单状态', Object.fromEntries(Object.entries(states).slice(0, 7)));
    choice('priority','优先级',priorities);
    input('target_id', '点位', 100);
    input('incident_id', '定位事件主单');
    input('related_incident_id', '查询事件协作单');
  }
  choice('pending','办理状态', {true:'待办',false:'非待办'});
  input('owner_role','责任岗位');
  input('mission_id','任务编号');
  const submit = el('button','应用筛选');
  filter.append(submit, button('清空', () => {
    for (const input of filter.querySelectorAll('input,select')) input.value = '';
    apply({});
  }, 'secondary'));
  filter.onsubmit = event => {
    event.preventDefault();
    apply(Object.fromEntries([...new FormData(filter)].map(([k,v]) => [k,v.trim()]).filter(([,v]) => v)));
  };
  return filter;
}

export function listing(items, inbox, selected, change) {
  const list = el('ul', '', 'entries');
  if (!items.length) list.textContent = '当前没有匹配的记录。';
  for (const row of items) {
    const li = el('li');
    const id = inbox ? row.notification_id : row.order_id;
    if (!(inbox ? noticeID : orderID).test(id)) throw Error('记录编号无效');
    if (inbox && row.unread) {
      const check = el('input');
      check.type = 'checkbox';
      check.value = id;
      check.setAttribute('aria-label','选择消息 ' + row.title);
      check.checked = selected.has(id);
      check.onchange = () => {
        if (check.checked) selected.add(id);
        else selected.delete(id);
        change();
      };
      li.append(check);
    }
    const body = el('div');
    body.append(link(row.title, '/#/' + (inbox ? 'notifications/' : 'work-orders/') + id),
      el('span', describe([source(row), inbox && categories[row.type], inbox && unread(row), row.pending && '待办',
        states[row.status], row.version && 'v' + row.version, priorities[row.priority], row.owner_role, row.target_id])),
      el('span', describe([row.created_at, row.order_id]), 'fine'));
    li.append(body);
    list.append(li);
  }
  return list;
}
