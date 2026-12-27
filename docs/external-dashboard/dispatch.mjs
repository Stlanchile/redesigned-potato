import {basis, equal, manualSubmission, registered, request, restore, verified} from './receipts.mjs';
import {actionForm, compose} from './dispatch-forms.mjs';
import {audit, button, el, filterForm, incidentID, labels, link, listing, notice, orderHeader,
  orderID, references, sessionID, states, timelineRows} from './dispatch-ui.mjs';

// Same-tab recovery only. Credentials, orders, projections and confirmed requests are never cached here.
const awaiting = new Map();
const storageKey = 'roadwatch.pending.v1';
try {
  const entries = JSON.parse(sessionStorage.getItem(storageKey) || '[]');
  for (const item of entries) {
    try { awaiting.set(...restore(item)); } catch { /* Untrusted or incomplete envelope. */ }
  }
} catch { /* Storage may be unavailable. Keep the in-memory copy. */ }

function savePending() {
  try {
    if (!awaiting.size) sessionStorage.removeItem(storageKey);
    else sessionStorage.setItem(storageKey, JSON.stringify([...awaiting.values()]));
    return true;
  } catch { return false; }
}
const $ = id => document.getElementById(id);

function tracking({signal, result, run, pending, onCommit}) {
  function record(receipt) {
    result.replaceChildren(el('p', ['已核实回执', labels[receipt.action], receipt.version && 'v' + receipt.version,
      receipt.action_id, receipt.at].filter(Boolean).join(' · ')));
    if (receipt.order_id) result.append(link('查看工单', '/#/work-orders/' + receipt.order_id));
    if (receipt.notification_id) result.append(link('查看消息', '/#/notifications/' + receipt.notification_id));
    onCommit(receipt);
  }

  async function check(key, submission) {
    const data = JSON.parse(submission.body);
    if (submission.scope) {
      const lookup = {...JSON.parse(submission.lookup), action_id:data.action_id};
      try {
        const {value} = await request('/api/dispatch/receipts/lookup', signal,
          {method:'POST', body:JSON.stringify(lookup)});
        if (verified(value, submission)) {
          awaiting.delete(key);
          draw();
          record(value);
          return;
        }
      } catch (error) {
        if (error.code === 'AUTH_REQUIRED') throw error;
      }
    } else if (await registered(submission, signal)) {
      awaiting.delete(key);
      draw();
      result.textContent = '已从连续原始事件核实登记 · ' + data.action_id + '。流转以工单事件为准。';
      return;
    }
    result.textContent = '未取得完整回执，仍待核查。请勿换号或另行提交。';
  }

  function draw() {
    savePending();
    pending.replaceChildren();
    for (const [key, submission] of awaiting) {
      const data = JSON.parse(submission.body);
      const box = el('div', '', 'confirmation');
      box.append(el('p', ['结果待核查', data.action_id, labels[data.action], data.work_order_id,
        submission.after && '原始游标 ' + submission.after].filter(Boolean).join(' · ')),
        button(submission.scope ? '核查原回执' : '核查原始事件', () => run(() => check(key, submission))),
        button('检查原请求', () => {
          const review = el('div');
          review.append(el('p', submission.path), el('code', submission.body),
            el('p', '仅在核查后仍需重放时确认。保留原操作号和完整正文。'),
            button('确认原样重放', () => run(() => send(key, submission, true))),
            button('取消', () => draw(), 'secondary'));
          draw();
          pending.append(review);
        },'secondary'));
      pending.append(box);
    }
  }

  async function send(key, submission, replay = false) {
    if (signal.aborted) return false;
    if (awaiting.has(key) && !replay) throw Error('同类操作仍待核查。');
    const data = JSON.parse(submission.body);
    awaiting.set(key, submission);
    const saved = savePending();
    try {
      const {status, value} = await request(submission.path, signal, {method:'POST',body:submission.body});
      if (submission.scope) {
        const expected = ['create_order','publish'].includes(submission.scope) ? 201 : 200;
        if (status !== expected || !verified(value, submission)) throw Error();
        record(value);
      } else {
        if (status !== 202 || value.session_id !== submission.session_id ||
            value.incident_id !== submission.incident_id) throw Error();
        result.textContent = '动作已登记，等待工单事件 · ' + data.action_id;
        result.dataset.tracking = data.action_id;
      }
      awaiting.delete(key);
      return true;
    } catch (error) {
      if (error.rejected) {
        // A definitive validation/revision rejection after the idempotency check
        // releases the old decision. Auth or transport failures remain inconclusive.
        if (!replay || ['STALE_ACTION_CONTEXT','REVISION_CONFLICT','INVALID_REQUEST','INVALID_EVIDENCE',
          'ACTION_ID_CONFLICT','STATE_CONFLICT'].includes(error.code)) awaiting.delete(key);
        throw error;
      }
      result.textContent = '无法确定是否已提交。' + (saved ? '原请求暂存于本标签页，请先核查。' :
        '浏览器无法暂存请求，请在离开前核查。');
      return false;
    } finally {
      draw();
    }
  }
  draw();
  return {
    commit:(scope, values, oid) => send(oid || scope, manualSubmission(scope, values, oid)),
    submit:submission => send(JSON.parse(submission.body).work_order_id, submission),
  };
}

function timeline(path, {run, get}) {
  const box = el('details');
  const body = el('div');
  const more = button('下一页', () => load(more.dataset.cursor), 'secondary');
  box.append(el('summary', '版本与登记时间线'), body, more);
  function load(cursor) {
    run(async () => {
      const page = await get(path + '/timeline' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''));
      if (!cursor) body.replaceChildren();
      body.append(timelineRows(page.items));
      more.hidden = !page.next_cursor;
      more.dataset.cursor = page.next_cursor || '';
    });
  }
  more.hidden = true;
  box.ontoggle = () => { if (box.open) load(); };
  return box;
}

function locator(data, context) {
  const box = el('div', '', 'locator');
  const {incident_id, order_id, unavailable_reason} = data;
  if (!incidentID.test(incident_id)) throw Error('事件编号异常');
  box.append(el('strong', [incident_id, states[data.state] || '尚未出单', unavailable_reason].filter(Boolean).join(' · ')),
    references(data));
  if (data.state === 'not_started' && !unavailable_reason) {
    const confirm = el('div');
    box.append(button('创建或复用会话', () => {
      confirm.replaceChildren(el('p','确认启动此事件的 Live 研判？'),
        button('确认启动', () => context.run(async () => {
          confirm.replaceChildren();
          const fresh = await context.get('/api/work-orders?incident_id=' + incident_id);
          if (!fresh.locator || fresh.locator.state !== 'not_started' || fresh.locator.unavailable_reason) {
            throw Error('事件状态已变化。');
          }
          const session = await context.write('/api/swarm/sessions', {incident_id});
          if (session.incident_id !== incident_id || !sessionID.test(session.session_id)) throw Error('请核对会话');
          context.result.replaceChildren(el('p','已提交研判，等待会话进展。'), references(session));
        })), button('取消', () => confirm.replaceChildren(), 'secondary'));
    }), confirm);
  }
  if (data.state !== 'unavailable') {
    box.append(link('查询事件协作单','/#/work-orders?related_incident_id=' + incident_id));
    if (!order_id) box.append(compose(false, context, data));
  }
  return box;
}

function decisionKey(order) {
  return [order.version, order.allowed_actions, order.unavailable_reason, order.pending_action, order.assessment,
    order.evidence, order.mission_binding, order.plan, order.required_inputs];
}

function renderer({inbox, id, preset}, path, context, panel, change, status) {
  const {signal, result, run, commit, get} = context;
  const top = el('div'), controls = el('div'), content = el('div'), foot = el('div'), related = el('div');
  const selected = new Set();
  const mark = button('标为已读', () => run(() => commit('read', {notification_ids:[...selected]})));
  mark.id = 'mark-read';
  const sync = () => {
    mark.disabled = !selected.size;
    mark.textContent = '所选标为已读（' + selected.size + '）';
  };
  sync();
  let previous, locked, next;
  const filters = el('details');
  if (!id) {
    const form = filterForm(inbox, preset, data => {
      filters.open = false;
      change(data);
    });
    filters.append(el('summary', '筛选与定位'), form);
    panel.append(filters, compose(inbox, context));
    if (inbox) panel.append(mark);
  }
  panel.append(top, controls, content, foot, related);
  function reset() {
    selected.clear();
    previous = undefined;
    top.replaceChildren();
    controls.replaceChildren();
    content.replaceChildren();
    foot.replaceChildren();
    sync();
  }
  function renderList(data, query, cursor) {
    if (!equal(previous?.locator, data.locator)) {
      top.replaceChildren();
      if (data.locator) top.append(locator(data.locator, context));
    }
    const key = inbox ? 'notification_id' : 'order_id';
    if (!equal(previous?.items, data.items)) {
      const valid = new Set(data.items.filter(v => v.unread).map(v => v[key]));
      for (const item of selected) if (!valid.has(item)) selected.delete(item);
      sync();
      content.replaceChildren(listing(data.items, inbox, selected, sync));
    }
    next = data.next_cursor;
    foot.replaceChildren();
    if (cursor) foot.append(button('返回最新首屏', () => change(query), 'secondary'));
    if (next) foot.append(button('下一页', () => change(query, next), 'secondary'));
    const scope = data.partial ? '部分结果 · 仅统计 ' + data.count_scope.join('、') + ' · ' : '';
    const conditions = Object.values(query);
    filters.querySelector('summary').textContent = ['筛选与定位',...conditions].join(' · ');
    const info = Object.entries(data.sources).filter(([,v]) => !['available','absent'].includes(v))
      .map(([name, value]) => name + ' ' + value);
    status.textContent = (cursor ? '分页快照 · ' : '') + scope + '共 ' + data.total + ' 条 · 待办 ' + data.pending_count +
      (inbox ? ' · 未读 ' + (data.unread_count ?? '待核查') : '') + (info.length ? ' · ' + info.join('、') : '');
    previous = data;
  }

  function renderNotice(data) {
    if (data.notification_id !== id) throw Error('消息编号不符');
    if (!equal(previous, data)) {
      top.replaceChildren(notice(data));
      controls.replaceChildren();
      if (data.unread) {
        mark.disabled = false;
        mark.textContent = '标为已读';
        selected.add(id);
        controls.append(mark);
      }
    }
    status.textContent = '已核对当前状态 · 同一部署共享已读记录';
    previous = data;
  }

  async function renderOrder(data, current, read) {
    if (data.order_id !== id) throw Error('工单编号不符');
    const changed = !previous || !equal(decisionKey(previous), decisionKey(data));
    const pending = awaiting.has(id);
    if (changed || locked !== pending) {
      if (data.pending && data.source === 'swarm' && !pending) {
        if (!sessionID.test(data.session_id)) throw Error('会话编号异常');
        const view = await read('/api/swarm/sessions/' + data.session_id + '/overview');
        if (!current()) return;
        if (view.session_id !== data.session_id || view.incident_id !== data.incident_id ||
            !equal(view.pending_action, data.pending_action) || view.work_order?.version !== data.version ||
            !equal(view.evidence, data.evidence) || !equal(view.assessment, data.assessment) ||
            !equal(view.mission_binding, data.mission_binding) || view.next_step.owner !== 'operator' ||
            !equal(view.next_step.required_inputs, data.required_inputs)) throw Error('办理依据正在更新');
        data.decision = basis(view);
      }
      if (previous && controls.querySelector('#confirm-action')) result.textContent = '办理依据已变化，请重新确认。';
      controls.replaceChildren();
      if (data.pending && !pending) controls.append(actionForm(data, context));
      locked = pending;
    } else if (previous.decision) data.decision = previous.decision;
    if (!equal(previous, data)) {
      const expanded = top.querySelector('details')?.open;
      top.replaceChildren(orderHeader(data));
      if (expanded && top.querySelector('details')) top.querySelector('details').open = true;
      content.replaceChildren(audit(data));
      if (!previous || data.version !== previous.version || !equal(data.registration, previous.registration)) {
        foot.replaceChildren(timeline(path, context));
      }
      if (!previous && !data.relation) related.append(compose(false, context, data));
    }
    if (result.dataset.tracking && data.registration?.action_id === result.dataset.tracking) {
      if (BigInt(data.committed_sequence) > BigInt(data.registration.sequence)) {
        result.textContent = '上次提交回执 · 已生效 v' + data.version + ' · ' + data.registration.action_id;
        delete result.dataset.tracking;
      } else {
        result.textContent = '已登记 · ' + data.registration.action_id + ' · 暂无对应流转 · ' + states[data.session_status];
      }
    }
    status.textContent = '已核对当前工单 · ' + data.updated_at;
    previous = data;
  }
  return {renderList, renderOrder, renderNotice, reset};
}

export function mount(route, signal, {onOrder, onList, onReceipt} = {}) {
  const status = $('status');
  const {page, inbox, id, preset} = route;
  const path = '/api/' + page + (id ? '/' + id : '');
  $('heading').textContent = inbox ? id ? '消息详情' : '消息中心' : id ? '工单详情' : '工单中心';
  $('reference').textContent = id || '';
  status.textContent = '正在读取…';
  const result = el('div', '', 'result');
  result.setAttribute('role', 'status');
  const panel = $('dispatch'), body = el('div', '', 'dispatch-body'), pending = el('div');
  const tools = el('nav');
  let timer, reading, busy = false, query = preset, cursor;
  function stopRead() {
    clearTimeout(timer);
    reading?.abort();
  }
  const get = async url => (await request(url,signal)).value;
  const write = async (url, data, options) => (await request(url, signal,
    {method:'POST',body:JSON.stringify(data), ...options})).value;
  const context = {signal, result, run, get, write};
  Object.assign(context, tracking({...context, pending, onCommit(receipt) {
    onReceipt?.(receipt);
    if (!id) {
      cursor = undefined;
      display.reset();
    }
  }}));
  const display = renderer(route, path, context, body, change, status);
  function change(filters, token) {
    query = filters;
    cursor = token;
    display.reset();
    refresh();
  }
  async function run(fn) {
    if (busy || signal.aborted || document.hidden) return;
    busy = true;
    stopRead();
    panel.inert = true;
    try { await fn(); }
    catch (error) {
      if (!signal.aborted) {
        result.textContent = (error.message || '操作未确认') + ' 请核对当前记录。';
        if (error.code === 'AUTH_REQUIRED') $('login').hidden = false;
      }
    } finally {
      busy = false;
      if (!signal.aborted) { panel.inert = false; refresh(); }
    }
  }

  async function refresh() {
    stopRead();
    if (signal.aborted || document.hidden || busy) return;
    reading = new AbortController();
    const active = reading.signal;
    const current = () => !active.aborted;
    const read = async url => (await request(url, active)).value;
    let poll = !cursor;
    try {
      const params = new URLSearchParams(query);
      if (cursor) params.set('cursor', cursor);
      const data = await read(path + (params.size ? '?' + params : ''));
      if (!current()) return;
      if (query === preset && preset.incident_id && data.locator?.incident_id === preset.incident_id &&
          data.locator.order_id === 'WO-' + preset.incident_id && data.items.length === 1 &&
          data.items[0].order_id === data.locator.order_id) {
        poll = false;
        location.replace('/#/work-orders/' + data.locator.order_id);
        return;
      }
      if (!id) {
        display.renderList(data, query, cursor);
        onList?.(data, query, cursor);
      } else if (inbox) display.renderNotice(data);
      else {
        await display.renderOrder(data, current, read);
        if (current()) onOrder?.(data);
      }
      if (!current()) return;
      $('login').hidden = true;
      panel.hidden = false;
      body.inert = false;
    } catch (error) {
      if (!current()) return;
      const login = error.code === 'AUTH_REQUIRED';
      $('login').hidden = !login;
      body.inert = true;
      if (error.code === 'INVALID_CURSOR' && cursor) {
        result.textContent = '分页快照已失效，正在重新读取首屏。';
        change(query);
        return;
      }
      if (login || ['NOT_FOUND','ORIGIN_REJECTED','INVALID_REQUEST','INVALID_CURSOR'].includes(error.code)) {
        poll = false;
        body.inert = !!id || login;
        if (!login && !id) panel.hidden = false;
        status.textContent = error.message;
      } else {
        poll = true;
        status.textContent = '正在重连，请勿重复提交。' + (error.code ? ' ' + error.message : '');
      }
      if (login) {
        panel.hidden = true;
        display.reset();
      }
    } finally {
      if (current() && poll && !signal.aborted && !document.hidden && !busy) timer = setTimeout(refresh, 1450);
    }
  }
  tools.append(button(id ? '刷新详情' : '刷新首屏', () => {
    if (cursor) change(query);
    else refresh();
  },'secondary'));
  if (id) tools.append(link('返回列表', '/#/' + page));
  panel.replaceChildren(tools, result, pending, body);
  panel.hidden = true;
  document.addEventListener('visibilitychange', () => {
    stopRead();
    if (!document.hidden) {
      if (cursor) change(query);
      else refresh();
    }
  }, {signal});
  signal.addEventListener('abort', stopRead, {once:true});
  refresh();
}
