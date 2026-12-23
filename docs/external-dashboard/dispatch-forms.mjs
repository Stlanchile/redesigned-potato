import {button, el, field, labels, orderID, photo, photoID, priorities, select} from './dispatch-ui.mjs';
import {confirmation} from './receipts.mjs';

function editable(form, order = {}) {
  field(form, 'title', '标题', 120, true, order.title);
  field(form, 'owner_role', '责任岗位', 64, true, order.owner_role);
  select(form, 'priority', '优先级', priorities, order.priority || 'normal');
  const due = field(form, 'due_at', '截止时间（含时区）', 32, false, order.due_at);
  due.placeholder = '2027-01-09T18:00:00+08:00';
  field(form, 'requirements', '任务要求', 2000, true, order.requirements);
}

function values(form) {
  return Object.fromEntries([...new FormData(form)].map(([k,v]) => [k, v.trim()]).filter(([,v]) => v));
}

function reviewFor(form, run) {
  const area = el('div', '', 'confirmation');
  const clear = () => area.replaceChildren();
  form.addEventListener('input', clear);
  form.append(area);
  return (label, description, submit) => {
    const confirm = button('确认' + label, () => run(async () => {
      clear();
      await submit();
    }));
    confirm.id = form.id === 'order-action' ? 'confirm-action' :
      form.id === 'event-supplement' ? 'confirm-supplement' : 'confirm-create';
    area.replaceChildren(el('p', description), confirm, button('取消', clear, 'secondary'));
    confirm.focus();
  };
}

export function compose(inbox, context, parent) {
  const {run, commit} = context;
  const label = parent ? '创建补充协作单' : inbox ? '发布站内通知' : '新建人工单';
  const box = el('details');
  const form = el('form');
  form.id = parent && !parent.order_id ? 'event-supplement' : 'compose';
  const extra = {};
  if (inbox) {
    field(form, 'title', '标题', 120, true);
    field(form, 'owner_role', '接收岗位（可选）', 64);
    field(form, 'content', '普通站内内容', 2000, true);
    select(form, 'target', '关联对象', {'':'无', order_id:'工单',mission_id:'任务'});
    field(form, 'destination', '关联编号', 48);
  } else {
    editable(form);
    if (parent) {
      extra.relation = 'supplement';
      extra[parent.order_id ? 'related_order_id' : 'related_incident_id'] = parent.order_id || parent.incident_id;
      field(form, 'reason', '协作原因', 500, true);
    } else {
      field(form, 'target_id', '点位（可选）', 100);
      field(form, 'mission_id', '任务编号（可选）', 36);
    }
  }
  form.append(el('button', '核对内容'));
  const review = reviewFor(form, run);
  form.onsubmit = event => {
    event.preventDefault();
    const {target, destination, ...data} = values(form);
    if (!!target !== !!destination) {
      context.result.textContent = '请同时选择关联对象并填写编号。';
      return;
    }
    if (target) data[target] = destination;
    Object.assign(data, extra);
    review(label, label + ' · ' + Object.values(data).join(' · '), async () => {
      if (await commit(inbox ? 'publish' : 'create_order', data)) {
        form.reset();
        box.open = false;
      }
    });
  };
  box.append(el('summary',label));
  if (parent) box.append(el('p','仅供补充协调，不改变主单和事件状态。关联 ' + (parent.order_id || parent.incident_id)));
  if (inbox) box.append(el('p','部署内所有授权操作席均可见。岗位仅用于筛选。'));
  box.append(form);
  return box;
}

async function capturePhoto(order, {get, write}) {
  if (order.mission_id) {
    const path = '/api/missions/' + order.mission_id;
    const mission = await get(path);
    if (mission.mission_id !== order.mission_id || !mission.incidents.some(i => i.event_id === order.incident_id &&
        i.target_id === order.target_id && i.observation_id === order.mission_binding.observation_id)) {
      throw Error('任务关联已变化，请重新核对。');
    }
    const body = {action_id:crypto.randomUUID(), expected_revision:mission.revision,
      event_id:order.incident_id, target_id:order.target_id};
    try {
      return await write(path + '/captures', body, {capture:true});
    } catch (error) {
      if (error.rejected) throw error;
      throw Error('补拍结果待核查，请查看任务证据和原动作号 ' + body.action_id);
    }
  }
  const id = order.original_evidence_id;
  if (!photoID.test(id)) throw Error('证据编号异常');
  const original = await get('/api/evidence/' + id);
  if (original.event_id !== order.incident_id) throw Error('事件已变化');
  const fresh = await write('/api/robots/' + encodeURIComponent(original.robot_id) + '/capture', undefined, {capture:true});
  if (!photoID.test(fresh.evidence_id)) throw Error('抓拍编号无效');
  return write('/api/evidence/' + fresh.evidence_id, {mission_id:original.mission_id,
    inspection_point_id:order.target_id}, {method:'PATCH'});
}

export function actionForm(order, context) {
  const {signal, run, get, result, commit, submit} = context;
  const manual = order.source === 'manual';
  const form = el('form');
  form.id = 'order-action';
  form.onsubmit = event => event.preventDefault();
  const note = field(form, 'note', manual ? '操作说明（人工登记）' : '操作说明', 2000, true);
  let ref, edit;
  if (order.allowed_actions.includes('feedback')) {
    if (manual) {
      ref = field(form, 'evidence_refs', '现有证据编号（可选，逗号分隔）', 360);
    } else {
      ref = field(form, 'evidence_refs', '本轮新照片', 35, true);
      const capture = button(order.mission_id ? '任务补拍' : '现场抓拍', () => run(async () => {
        ref.value = '';
        ref.dispatchEvent(new Event('input', {bubbles:true}));
        const record = await capturePhoto(order, context);
        if (signal.aborted) return;
        if (!photoID.test(record.evidence_id)) throw Error('请核对抓拍结果');
        ref.value = record.evidence_id;
        result.replaceChildren(photo(ref.value));
      }));
      capture.id = 'capture';
      form.append(capture);
    }
  }
  if (manual && order.allowed_actions.includes('edit')) {
    edit = el('details');
    edit.append(el('summary','修改草稿内容'));
    editable(edit, order);
    form.append(edit);
  }
  const controls = el('div', '', 'buttons');
  form.append(controls);
  const review = reviewFor(form, run);
  for (const action of order.allowed_actions) {
    const inputs = order.required_inputs[action];
    if (!labels[action] || !inputs?.includes('note')) continue;
    const choose = button(labels[action], () => {
      if (!note.reportValidity() || !note.value.trim()) return;
      let changes;
      if (action === 'edit') {
        edit.open = true;
        if (!form.reportValidity()) return;
        const {note, ...fields} = values(form);
        changes = {...fields, due_at:fields.due_at || null};
      }
      if (inputs.includes('evidence_refs') && !ref.reportValidity()) return;
      const refs = action === 'feedback' && ref.value.trim() ? ref.value.trim().split(/[,，\s]+/) : [];
      const text = note.value.trim();
      const description = ['v' + order.version, order.order_id, labels[action], text, ...refs,
        ...Object.values(changes || {})].filter(Boolean).join(' · ');
      review(labels[action], description, async () => {
        if (manual) {
          if (!orderID.test(order.order_id)) throw Error('工单编号无效');
          const fresh = await get('/api/work-orders/' + order.order_id);
          if (fresh.version !== order.version || fresh.order_id !== order.order_id ||
              !fresh.allowed_actions.includes(action)) throw Error('版本已变化，需要重新确认。');
          const data = {action, expected_version:order.version, note:text};
          if (changes) data.changes = changes;
          if (refs.length) data.evidence_refs = refs;
          await commit('order_action', data, order.order_id);
        } else {
          const fresh = await get('/api/swarm/sessions/' + order.session_id + '/overview');
          if (!signal.aborted) await submit(confirmation(order, fresh, action, text, refs));
        }
      });
    }, ['edit','reject','return_for_followup','request_review'].includes(action) ? 'secondary' : '');
    choose.dataset.action = action;
    (action === 'edit' ? edit : controls).append(choose);
  }
  return form;
}
