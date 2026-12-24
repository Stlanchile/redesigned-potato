import {mount} from './dispatch.mjs';
import {mountTelemetry, preview} from './telemetry.mjs';
import {incidentID, link as centerLink, route as centerRoute} from './dispatch-ui.mjs';

const element = id => document.getElementById(id);
const form = element('create');
const message = element('status');
const missionID = /^MIS-[0-9a-f]{32}$/;
// Seed events, API reports, and the legacy page's base-36 timestamp and suffix.
const eventID = /^EVT-(?:[0-9]{5}|API-[0-9A-F]{12}|[0-9A-Z]{8}-[0-9A-Z]{3})$/;
const titles = {missions: '巡检任务', detail: '任务详情', report: '任务报告', event: '事件定位', invalid: '链接无效'};

// Fragments never reach the proxy. Only canonical, validated IDs may enter a URL.
function route({pathname, search, hash}) {
  if (search) {
    const query = /^\?mission=(MIS-[0-9a-f]{32})(&view=report)?$/.exec(search);
    if (pathname !== '/index.html' || hash !== '#tunnel' || !query) return ['invalid'];
    return [query[2] ? 'report' : 'detail', query[1]];
  }
  if (!hash || hash === '#tunnel' || hash === '#/missions') return ['missions'];
  const event = /^#(?:event|\/events)\/([^/]+)$/.exec(hash);
  if (event && eventID.test(event[1])) return ['event', event[1]];
  const item = /^#\/missions\/([^/]+)(\/report)?$/.exec(hash);
  if (item && missionID.test(item[1])) return [item[2] ? 'report' : 'detail', item[1]];
  return ['invalid'];
}

function link(view, id) {
  if (view === 'missions') return '/#/missions';
  if (view === 'event' && eventID.test(id)) return '/#/events/' + id;
  if (missionID.test(id)) return '/#/missions/' + id + (view === 'report' ? '/report' : '');
  return '/#/invalid';
}

async function api(path, options) {
  const response = await fetch(path, {credentials: 'same-origin', cache: 'no-store', redirect: 'error', ...options});
  if (!response.ok) {
    const code = response.headers.get('X-RoadWatch-Error-Code');
    const error = new Error('HTTP ' + response.status + ' · ' + (code || '请求失败'));
    error.code = code;
    throw error;
  }
  return response.json();
}

function row(list, title, note, href) {
  const item = document.createElement('li');
  const name = document.createElement(href ? 'a' : 'strong');
  if (href) name.href = href;
  name.textContent = title;
  const info = document.createElement('span');
  info.textContent = note;
  item.append(name, info);
  list.append(item);
}

function showError(error) {
  const login = error.code === 'AUTH_REQUIRED';
  element('login').hidden = !login;
  message.textContent = login ? '请登录后查看任务和演练目录。' :
    error.code === 'REVISION_CONFLICT' ? '任务版本已变化，请刷新后核对。' :
    error.code === 'NOT_FOUND' ? '记录不存在或任务尚未生成报告。' :
    error.code ? error.message : '暂时无法读取结果，请检查同源服务。';
}

let reading;
async function render() {
  reading?.abort();
  reading = new AbortController();
  const {signal} = reading;
  element('dispatch').hidden = true;
  element('dispatch').replaceChildren();
  element('telemetry').hidden = true;
  element('telemetry').replaceChildren();
  element('telemetry-preview').hidden = true;
  element('telemetry-preview').replaceChildren();
  element('telemetry-count').textContent = '';
  const telemetry = /^#\/telemetry(?:\?alert_id=(TEL-[0-9a-f]{32}))?$/.exec(location.hash);
  if (!location.search && telemetry) {
    element('login').hidden = element('missions').hidden = element('detail').hidden = true;
    return mountTelemetry(signal, telemetry[1]);
  }
  const center = !location.search && centerRoute(location.hash);
  if (center) {
    if (center.inbox && !center.id) preview(signal);
    element('login').hidden = element('missions').hidden = element('detail').hidden = true;
    return mount(center, signal);
  }
  const [view, id] = route(location);
  history.replaceState(null, '', link(view, id));
  element('heading').textContent = titles[view];
  element('reference').textContent = id || '';
  element('login').hidden = element('missions').hidden = element('detail').hidden = true;
  if (view === 'invalid') {
    message.textContent = '请检查编号和链接参数，或从任务列表重新进入。';
    return;
  }
  if (view === 'event') {
    message.textContent = '已保留事件编号。受管事件请从所属任务详情核对，回放样例请从工作台查看。';
    if (incidentID.test(id)) message.append(' ', centerLink('定位事件主单', '/#/work-orders?incident_id=' + id));
    return;
  }
  message.textContent = '读取中…';
  try {
    if (view === 'missions') {
      const capabilities = await api('/api/runtime/capabilities', {signal});
      if (capabilities.authentication.mode !== 'session') throw Error();
      const catalog = await api('/api/missions/catalog?mode=exercise', {signal});
      const {missions} = await api('/api/missions', {signal});
      if (signal.aborted) return;
      const select = form.elements.target;
      select.replaceChildren(...catalog.targets.map(t => new Option(t.target_id + ' · ' + t.name, t.target_id)));
      form.querySelector('button').disabled = !select.length;
      const list = element('list');
      list.replaceChildren();
      for (const item of missions) row(list, item.title, item.mission_id, link('detail', item.mission_id));
      if (!missions.length) list.textContent = '还没有任务。选择目录中的点位，创建第一条演练记录。';
      message.textContent = '已登录 · 演练目录含 ' + select.length + ' 个目标';
      element('missions').hidden = false;
    } else {
      const report = view === 'report';
      const data = await api('/api/missions/' + id + (report ? '/report' : ''), {signal});
      if (signal.aborted) return;
      const mission = report ? data.snapshot : data;
      if (mission.mission_id !== id) throw Error();
      element('title').textContent = mission.title;
      const targets = element('targets');
      targets.replaceChildren();
      for (const target of mission.targets) row(targets, target.target_id + ' · ' + target.name, target.requirement);
      for (const incident of mission.incidents) {
        row(targets, incident.event_id, incident.target_id, link('event', incident.event_id));
      }
      const related = element('related');
      related.href = link(report ? 'detail' : 'report', id);
      related.textContent = report ? '查看任务详情' : '查看结束报告';
      related.hidden = !report && mission.status !== 'closed';
      element('mission-orders').href = '/#/work-orders?mission_id=' + id;
      message.textContent = (report ? '归档快照' : '当前记录') + ' · 版本 ' + mission.revision;
      element('detail').hidden = false;
    }
  } catch (error) {
    if (!signal.aborted) showError(error);
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = form.querySelector('button');
  const title = form.elements.title.value.trim();
  if (button.disabled || !title || !form.elements.target.value) return;
  const data = {title, mode: 'exercise', action_id: crypto.randomUUID(), expected_revision: 0,
    targets: [{target_id: form.elements.target.value, requirement: '演练核对点位状态'}]};
  button.disabled = true;
  message.textContent = '正在创建任务…';
  const {signal} = reading;
  try {
    const result = await api('/api/missions', {method: 'POST',
      headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)});
    if (!missionID.test(result.mission_id)) throw Error();
    if (!signal.aborted) location.href = link('detail', result.mission_id);
  } catch (error) {
    if (signal.aborted) return;
    showError(error);
    message.textContent += ' 请先刷新任务列表核对结果，避免重复建单。';
  }
});

addEventListener('hashchange', render);
addEventListener('pagehide', () => reading?.abort());
addEventListener('pageshow', event => { if (event.persisted) render(); });
render();
