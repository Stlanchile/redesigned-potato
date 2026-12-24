import {button, el, incidentID, link, missionID, photo, photoID} from './dispatch-ui.mjs';
import {equal, request} from './receipts.mjs';
import {archive, emitted, names, reason, stamp} from './telemetry-labels.mjs';
import {exercise} from './mission-observation.mjs';

const alerts = '/api/telemetry/alerts';
const key = 'roadwatch.telemetry.pending.v1';
const id = /^TEL-[a-f0-9]{32}$/;
const states = {reported:'上次报告联动或报警', unknown:'来源待确认', cleared:'上游已撤回'};
const actions = {upstream:'上游变化', read:'标为已读', note:'补充意见', review:'完成复核', link:'复核并关联'};
const signals = item => item.signals.map(s => s === 'module' ? '模组报警' : '上游联动').join('、') || '已撤回';
const label = item => names[item.channel]+' · '+states[item.state]+' · '+reason(item.quality);
const path = alert => alerts+'/'+alert+'/reviews';

function same(receipt, {alert, body}) {
  const c = receipt?.change;
  return receipt?.alert_id === alert && c?.action_id === body.action_id && c.action === body.action &&
    c.version === body.expected_version + 1 && c.note === (body.note ?? null) && c.operator && c.at &&
    (!body.association || Object.entries(body.association).every(([k,v]) => equal(receipt.association?.[k],v)));
}

// Derive the destination from a typed alert ID, never from a URL in browser storage.
function restore() {
  const saved = JSON.parse(sessionStorage.getItem(key));
  if (saved === null) return;
  const {alert,body} = saved;
  if (typeof alert !== 'string' || !id.test(alert) || !['read','note','review','link'].includes(body.action) ||
      !/^[a-f0-9-]{36}$/.test(body.action_id) || !Number.isSafeInteger(body.expected_version) ||
      body.expected_version < 1 || (body.action !== 'read' && (typeof body.note !== 'string' || !body.note.trim())) ||
      (body.action === 'link' && !incidentID.test(body.association?.incident_id))) throw Error();
  return {alert,body};
}

function entry(c) {
  const row = el('li','v'+c.version+' · '+stamp(c.at)+' · '+actions[c.action]);
  row.append(el('span',[states[c.state],signals(c),reason(c.quality),archive(c.recording),emitted(c.buzzer)].join(' · ')));
  if (c.note) row.append(el('p', c.note, 'plain'));
  if (c.action_id) row.append(el('span',c.operator+' · '+c.action_id));
  return row;
}

function locator(association) {
  const box = el('div','','locator');
  if (incidentID.test(association.incident_id)) {
    box.append(link('查看原会话与工单 · '+association.incident_id,'/#/work-orders?incident_id='+association.incident_id),
      el('p',[association.target_id,stamp(association.observed_at),'原图 SHA-256 '+association.sha256].join(' · '),'fine'),
      photo(association.evidence_id));
  }
  return box;
}

async function chooseEvent(item, area, note, submit, signal) {
  const {mission_id:mid,target_id,robot_id,purpose:mode,origin} = item.source;
  area.replaceChildren(el('p','正在读取已登记任务…'));
  try {
    const {value:mission} = await request('/api/missions/'+mid, signal);
    if (signal.aborted || !area.isConnected) return;
    if (mission.mission_id !== mid || mission.mode !== mode || !mission.targets.some(t=>t.target_id===target_id)) throw Error();
    const select = el('select');
    select.name = 'incident';
    select.add(new Option('请手动选择已上报事件',''));
    const options = new Map();
    for (const item of mission.incidents) {
      const {event_id:incident_id, observation_id, evidence_id} = item;
      const obs = mission.observations.find(o=>o.observation_id===observation_id);
      if (!incidentID.test(incident_id) || !photoID.test(evidence_id) || obs?.result !== 'abnormal' ||
          obs.superseded_by || obs.target_id !== target_id || item.target_id !== target_id) continue;
      options.set(incident_id, {mission_id:mid,mode,target_id,incident_id,observation_id,evidence_id,observed_at:obs.observed_at});
      select.add(new Option(incident_id+' · '+stamp(obs.observed_at),incident_id));
    }
    const details = el('div');
    area.replaceChildren(link(mission.title+' · '+mid,'/#/missions/'+mid),
      el('p',[origin==='physical'?'物理来源':'合成来源',robot_id,target_id,mode==='field'?'现场':'演练'].join(' · ')));
    if (!options.size) {
      area.append(el('p','没有符合条件的原事件。请通过原任务抓拍、登记异常观察并上报后再核对，当前保留待复核。'));
      await exercise(area,item,mission,()=>chooseEvent(item,area,note,submit,signal),signal);
      return;
    }
    const field = el('label','同点位候选事件');
    field.append(select);
    area.append(field, details);
    select.onchange = () => {
      details.replaceChildren();
      const selected = options.get(select.value);
      if (!selected) return;
      const check = el('input');
      check.type = 'checkbox';
      check.name = 'confirm-event';
      const label = el('label','','verify');
      label.append(check, '我已核对原图、机器人和任务，确认点位、用途与时间一致');
      const confirm = button('确认关联原事件',()=> {
        if (check.checked && note.reportValidity()) submit('link',note.value,selected);
      });
      confirm.disabled = true;
      check.onchange = () => { confirm.disabled = !check.checked; };
      details.append(el('p','事件 '+selected.incident_id),
        el('p','首次看到 '+item.first_seen+' · 任务观察 '+selected.observed_at,'fine'),
        photo(selected.evidence_id), label, confirm);
    };
  } catch {
    if (!signal.aborted) area.textContent = '无法核对登记任务。请保留待复核，检查任务、点位和用途。';
  }
}

function editor(item, panel, submit, back, signal, readOnly) {
  const summary = el('div','','alert-summary');
  const basis = item.basis;
  summary.append(el('h3',label(item)), el('p','首次看到 '+stamp(item.first_seen)+' · 最后看到 '+stamp(item.last_seen)),
    el('p',[item.source.source_id,signals(item),emitted(item.buzzer),archive(item.recording),'版本 '+item.version].join(' · '),'fine'));
  if (basis) summary.append(el('p','首次读数 · '+(basis.available ? basis.value+' '+basis.unit :
    reason(basis.quality === 'ok' ? basis.freshness : basis.quality))+' · '+(basis.original_time || '无采样时间')));
  else summary.append(el('p','烟雾仅代表联动报告，无独立读数、采样时间或健康状态。'));
  if (item.association) summary.append(locator(item.association));
  const toolbar = el('nav');
  toolbar.append(button('返回列表',back,'secondary'));
  if (readOnly) { panel.replaceChildren(toolbar,summary); return; }
  const save = (action,note,association) => {
    if (note !== undefined && !note.trim()) return;
    submit(item, {action, action_id:crypto.randomUUID(), expected_version:item.version, note:note?.trim(), association});
  };
  if (!item.read_at) toolbar.append(button('标为已读',()=>save('read'),'secondary'));
  const note = el('textarea');
  Object.assign(note,{name:'review-note',required:true,maxLength:500,placeholder:'记录核对依据或待补信息'});
  note.oninput = () => note.setCustomValidity(note.value.trim() ? '' : '请填写复核意见');
  const field = el('label','复核意见');
  field.append(note);
  const buttons = el('nav');
  const area = el('div');
  buttons.append(button('补充意见',()=>{ if (note.reportValidity()) save('note',note.value); },'secondary'));
  if (!item.reviewed_at) buttons.append(button('完成复核',()=> {
    if (!note.reportValidity()) return;
    area.replaceChildren(el('p','本操作仅结束人工复核。上游联动、工单和隐患核实状态均保持独立。'),
      button('确认完成复核',()=>{ if (note.reportValidity()) save('review',note.value); }),
      button('取消',()=>area.replaceChildren(),'secondary'));
  }));
  const s = item.source;
  if (!item.association && (item.channel === 'smoke' || item.basis?.available) &&
      missionID.test(s.mission_id) && s.robot_id && s.target_id &&
      (s.purpose === 'field') === (s.origin === 'physical')) {
    buttons.append(button('核对原事件',()=>chooseEvent(item,area,note,save,signal),'secondary'));
  } else if (!item.association) {
    summary.append(el('p','缺少可核验的同源任务、点位或有效首次读数。请补充意见，保留待复核。','fine'));
  }
  area.className = 'confirmation';
  panel.replaceChildren(toolbar,summary,field,buttons,area);
}

export function reviews(root, signal, initial, readOnly) {
  const head = el('div','','telemetry-head'), count = el('h2','传感待复核');
  const tabs = el('select');
  tabs.id = 'alert-filter';
  tabs.setAttribute('aria-label','复核列表');
  for (const [value,text] of [['true','待复核'],['false','已复核'],['','全部记录']]) tabs.add(new Option(text,value));
  head.append(count,tabs);
  const result = el('div','','result'), panel = el('div','','review-panel'), recovery = el('div','','confirmation');
  result.setAttribute('role','status');
  root.append(head,el('p','已读与复核分开记录。补充意见后仍待复核。','fine'),result,recovery,panel);
  let selected = initial, saved, reading, busy = false, page = null;
  const update = n => {
    count.textContent = '传感待复核 · '+n;
    document.getElementById('telemetry-count').textContent = ' '+n;
  };
  const back = () => { selected = null; tabs.disabled = false; load(); };
  tabs.onchange = back;

  async function load(cursor,auto=false) {
    if (busy || saved || signal.aborted) return;
    reading?.abort();
    reading = new AbortController();
    const guard = AbortSignal.any([signal,reading.signal]);
    if (!auto) panel.replaceChildren(el('p','正在读取复核记录…','fine'));
    page = cursor;
    const q = new URLSearchParams({limit:'10'});
    if (selected) q.set('alert_id',selected);
    else if (tabs.value) q.set('pending',tabs.value);
    if (cursor) q.set('cursor',cursor);
    try {
      const {value} = await request(alerts+'?'+q,guard);
      if (guard.aborted) return;
      update(value.pending_count);
      if (selected) {
        const item = value.items[0];
        if (item.alert_id !== selected) throw Error();
        tabs.disabled = true;
        editor(item,panel,submit,back,guard,readOnly);
        const timeline = el('ol','','audit');
        timeline.append(...item.changes.map(entry));
        panel.append(el('h3','变更记录'),timeline);
      } else {
        if (auto && panel.contains(document.activeElement)) return;
        const list = el('ul');
        for (const item of value.items) {
          const li = el('li');
          const facts = el('div');
          facts.append(el('strong',label(item)),el('span',[signals(item),item.read_at?'已读':'未读',
            item.reviewed_at?'已复核':'待复核','最后看到 '+stamp(item.last_seen)].join(' · ')));
          if (item.association) facts.append(locator(item.association));
          const open = button(readOnly?'查看记录':'查看与复核',()=>{
            result.replaceChildren();
            selected = item.alert_id;
            load();
          },'secondary');
          open.dataset.alert = item.channel;
          li.append(facts,open);
          list.append(li);
        }
        panel.replaceChildren(list.children.length ? list : el('p','当前筛选下没有记录。','fine'));
      }
      const nav = el('nav');
      if (cursor) nav.append(button('返回最新',()=>load(),'secondary'));
      if (value.next_cursor) nav.append(button(selected?'更早变更':'下一页',()=>load(value.next_cursor),'secondary'));
      panel.append(nav);
    } catch (error) {
      if (guard.aborted) return;
      panel.replaceChildren(el('p',error.code==='INVALID_CURSOR'?'分页已过期。':'暂时无法读取复核列表。'),
        button('刷新首屏',back,'secondary'));
    }
  }

  function uncertain(text, replay = false) {
    panel.replaceChildren();
    tabs.disabled = true;
    const {alert,body} = saved;
    const info = [alert,actions[body.action], '版本 '+body.expected_version,body.note,body.association?.incident_id,
      '动作号 '+body.action_id].filter(Boolean).join(' · ');
    recovery.replaceChildren(el('p',text),el('p',info,'fine'),button('核查原回执',()=>send(true)));
    if (replay) recovery.append(button('按原动作号重放',()=>send(false),'secondary'));
  }

  function submit(item,body) {
    if (busy || saved || !id.test(item.alert_id)) return;
    const data = {alert:item.alert_id,body};
    try { sessionStorage.setItem(key,JSON.stringify(data)); }
    catch { result.textContent = '浏览器无法保存待核查请求，本次没有提交。'; return; }
    saved = data;
    send(false);
  }

  async function send(lookup) {
    if (!saved || busy || signal.aborted) return;
    busy = tabs.disabled = true;
    reading?.abort();
    panel.inert = true;
    recovery.inert = true;
    const {alert,body} = saved;
    result.textContent = lookup?'正在核查原回执…':'正在提交复核操作…';
    try {
      const payload = lookup ? {action:'lookup',action_id:body.action_id} : body;
      const {value} = await request(path(alert),signal,{method:'POST',body:JSON.stringify(payload)});
      if (signal.aborted) return;
      if (!same(value,saved)) throw Error();
      sessionStorage.removeItem(key);
      saved = null;
      result.replaceChildren(el('p','已核对回执 · '+actions[body.action]+' · '+body.action_id));
      if (value.association) result.append(locator(value.association));
      recovery.replaceChildren();
    } catch (error) {
      if (signal.aborted) return;
      result.replaceChildren();
      if (lookup && error.code === 'NOT_FOUND') {
        uncertain(readOnly ? '未查到回执，停采时只能查阅。' :
          '未查到回执。请确认仍在原服务，核对下列原请求后再决定是否同号重放。', !readOnly);
      } else if (error.rejected && !lookup) {
        sessionStorage.removeItem(key);
        saved = null;
        recovery.replaceChildren();
        result.textContent = error.code === 'EVIDENCE_CONFLICT' ? '未能核验同一事件，关联被拒绝。请保留待复核。' :
          error.code === 'REVISION_CONFLICT' ? '版本已变化，请重新查看并复核。' : '操作被拒绝，请核查当前状态与权限。';
      } else uncertain('提交结果待核查。请先核查原回执，勿换号重发。');
    } finally {
      busy = panel.inert = recovery.inert = false;
      if (!saved && !signal.aborted) back();
    }
  }

  try { saved = restore(); }
  catch {
    result.textContent = '无法核对浏览器中的未决操作。请人工核查原始记录，暂停本页写入。';
    tabs.disabled = true;
    return;
  }
  if (saved) uncertain('此页有待核查的原请求，尚未重发。');
  else load();
  const timer = setInterval(()=>{
    if (!selected && !page && !saved && !busy && !panel.contains(document.activeElement)) load(null,true);
  },5000);
  signal.addEventListener('abort',()=> clearInterval(timer),{once:true});
}
