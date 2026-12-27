import {client, journal, pages, route} from './api.mjs';
import {byId, esc, icon, link, dialog, empty, path} from './ui.mjs';
import {setupOverview, overview, clearOverview} from './overview.mjs';
import {monitor} from './telemetry.mjs';
import {inspection} from './missions.mjs';
import {dataCenter} from './evidence.mjs';
import {detect} from './detection.mjs';
import {risks} from './risks.mjs';
import {orders} from './orders.mjs';
import {team, command} from './resources.mjs';
import {knowledge} from './knowledge.mjs';

const app = byId('app');
const seat = '/auth/login?next=missions';
const controllers = {region:overview, scene:overview, inspect:inspection, data:dataCenter, detect,
  risk:risks, team, command, orders, knowledge};
const classes = {risk:'fx-open', team:'tm-open', command:'ld-open', orders:'wo-open', knowledge:'kb-open'};
const desk = key => byId(key === 'inspect' ? 'ins' : key === 'data' ? 'dc' : 'dc-detect');
const scene = window.scene01;
let storage;
try { storage = sessionStorage; } catch { /* Use the in-memory journal for this document. */ }
const transactions = journal(storage);
const returnKey = 'fusion01.session.return';
function resumeLink() {
  // The login service supplies a fixed destination. Preserve only a typed, same-tab record link.
  try {
    const hash = storage?.getItem(returnKey);
    storage?.removeItem(returnKey);
    if (!hash || location.pathname !== '/index.html' || location.hash !== '#tunnel' || location.search) return;
    const r = route({hash});
    if (r?.mid || r?.dispatch || r?.alert) history.replaceState(null, '', '/' + r.hash);
  } catch { /* The standard login redirect is still usable without tab storage. */ }
}
resumeLink();
let reading, selected, current, sending = false;
app.insertAdjacentHTML('beforeend', `<div id="rw-note" role="alert" hidden></div>
  <a id="login" href="${seat}" hidden>登录操作席</a><section id="rw-gate" hidden></section>`);
const notice = byId('rw-note');
const gate = byId('rw-gate');
const login = byId('login');
const modal = byId('ix-modal');
const live = monitor(expired);
setupOverview();
byId('demo').textContent = '后端演练';
byId('demo').title = '查看数据来源与切换离线演示';
byId('demo').onclick = () => dialog('数据来源', `<p>任务、原件、事件、工单和消息读取当前登录的 RoadWatch 服务。相机和传感数据分别标注来源。</p>
  <p>仙人溪场景为示意，尚未映射团山目录点位。切换到离线演示后，演示台账仅保存在本机。</p>
  ${link('/offline.html#' + (pages[current?.key] || 'region'), '进入离线演示', 'ix-btn main')}`);
app.addEventListener('click', event => {
  if (event.target.closest('a')?.getAttribute('href') === seat) {
    try {
      const r = route(location);
      if (r?.mid || r?.dispatch || r?.alert) storage?.setItem(returnKey, r.hash);
      else storage?.removeItem(returnKey);
    } catch { /* Storage may be blocked by the browser. */ }
  }
  const b = event.target.closest('button[data-sv]');
  if (b && !b.disabled && !scene.busy) {
    if (b.dataset.sv === 'cloud') return window.openSituationCloud();
    const key = b.dataset.sv === 'directory' ? 'region' : b.dataset.sv;
    if (Object.hasOwn(pages, key)) {
      const keep = ['data','detect','risk'].includes(key) && selected;
      go(keep ? path(key, selected) : '#' + pages[key]);
    }
  }
  if (event.target.closest('[data-refresh]')) render();
  if (event.target.closest('[data-retry]')) retry();
});
app.addEventListener('change', event => {
  const select = event.target.closest('select[data-mission]');
  if (select) go('#/' + select.dataset.mission + '/' + select.value);
});
app.addEventListener('error', event => {
  if (event.target.matches?.('img[data-original]')) {
    event.target.hidden = true;
    event.target.insertAdjacentHTML('afterend','<span class="rw-danger">原件读取失败，请刷新核对权限和原件。</span>');
  }
}, true);
modal.addEventListener('cancel', e => { if (sending) e.preventDefault(); });
window.addEventListener('hashchange', render);
window.addEventListener('pageshow', e => { if (e.persisted) render(); });
window.addEventListener('pagehide', () => { reading?.abort(); live.stop(); });

function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

function clearPanel() {
  modal.close();
  modal.innerHTML = '';
  for (const d of app.querySelectorAll('dialog[open]')) d.close();
  for (const id of ['ins','dc','dc-detect']) {
    const el = byId(id);
    el.hidden = true;
    el.className = '';
    el.replaceChildren();
  }
  gate.hidden = true;
  gate.replaceChildren();
  notice.hidden = login.hidden = true;
  app.classList.remove('ins-open','dc-open','dc-detecting', ...Object.values(classes));
  document.body.classList.remove('rw-print');
  scene.park();
}

function showDesk(key) {
  const map = ['region','scene'].includes(key);
  const root = map ? null : desk(key);
  if (!map) {
    app.classList.add(key === 'inspect' ? 'ins-open' : 'dc-open');
    if (key !== 'inspect' && key !== 'data') app.classList.add('dc-detecting');
    if (classes[key]) app.classList.add(classes[key]);
    root.hidden = false;
    root.scrollTop = 0;
  }
  for (const child of app.children) {
    if (['HEADER','DIALOG'].includes(child.tagName) || ['login','rw-gate','toast','rw-note'].includes(child.id)) continue;
    child.inert = !map && child !== root;
  }
  for (const b of byId('sv-nav').children) b.setAttribute('aria-current', b.dataset.sv === key ? 'page' : 'false');
  const title = byId('sv-nav').querySelector('[aria-current=page]').textContent;
  document.title = title + ' · 巡联智枢 AI';
  const directory = app.querySelector('.sv-directory');
  directory.title = directory.ariaLabel = '返回区域总览';
  directory.innerHTML = icon('ixleft') + '综合态势';
  return root;
}

function block(title, message, auth = false) {
  reading?.abort();
  live.stop();
  clearPanel();
  selected = undefined;
  clearOverview();
  notice.replaceChildren();
  byId('toast').textContent = '';
  gate.hidden = false;
  document.body.classList.add('rw-blocked');
  gate.innerHTML = empty(title, message, `<div class="rw-actions">
    ${auth ? link(seat,'登录操作席','ix-btn main') : '<button class="ix-btn main" data-refresh>重新读取</button>'}
    ${link('#inspection','巡检管理')}${link('/offline.html','离线演示')}</div>`);
}

function expired() {
  block('请登录操作席', '登录后可查看巡检任务与原件。会话失效后请重新登录，再按编号核对未确认的操作。', true);
}

function pendingBox(message = '') {
  const p = transactions.pending;
  if (!p || transactions.writing) return;
  notice.hidden = false;
  notice.innerHTML = `${esc(message || '写入结果待核对')} · ${esc(JSON.parse(p.body).action_id)}
    <button class="ix-btn" data-retry>核对原请求</button>`;
}

function problem(error) {
  if (error.code === 'AUTH_REQUIRED') return expired();
  const stale = ['REVISION_CONFLICT','STALE_ACTION_CONTEXT','STATE_CONFLICT','EVIDENCE_CONFLICT'].includes(error.code);
  const message = stale ? '版本或办理条件已变化，请刷新后重新确认。' :
    error instanceof TypeError || error.name === 'TimeoutError' ? '连接失败，请检查后端服务并刷新。' : error.message;
  if (stale || transactions.pending) modal.close();
  if (modal.open && byId('ix-error')) {
    byId('ix-error').textContent = message;
    return;
  }
  notice.hidden = false;
  notice.innerHTML = `${esc(message)} <button class="ix-btn" data-refresh>刷新核对</button>`;
  pendingBox(message);
}

function retry() {
  const pending = transactions.pending;
  if (!pending || sending) return;
  dialog('核对原请求', `<p>请先查阅任务与原件。确认后按相同操作号、版本和内容请求原回执。若上次没有写入，本次将执行原操作。</p>
    <pre>${esc(JSON.stringify(JSON.parse(pending.body),null,2))}</pre>`,
    '确认原样重试', () => write(() => transactions.retry(), true));
}

async function write(action, replay = false) {
  if (sending) return;
  sending = app.inert = true;
  if (byId('ix-form')) byId('ix-form').inert = true;
  try {
    const {operation, value} = await action();
    const {resource, body} = operation;
    const data = JSON.parse(body);
    const m = {mission_id:value.mission_id};
    const dest = value.report_sha256 ? path('missions',m,'report') :
      resource === 'captures' ? path(data.event_id ? 'data' : 'detect',m,value.evidence_id) :
      resource === 'incidents' || (resource === 'observations' && data.result === 'abnormal') ?
        path('risk',m,value.evidence_id || value.observation_id) : path('missions',m);
    modal.close();
    scene.note(value.event_id ? '已上报 ' + value.event_id : '已保存 · 任务版本 ' + value.revision, 1250);
    go(dest);
  } catch (error) {
    if (replay && !transactions.pending) modal.close();
    problem(error);
  } finally {
    app.inert = sending = false;
    if (byId('ix-form')) byId('ix-form').inert = false;
  }
}

async function render() {
  reading?.abort();
  reading = new AbortController();
  const {signal} = reading;
  const r = route(location);
  current = r;
  clearPanel();
  document.body.classList.add('rw-blocked');
  if (!r) return block('链接无效','请使用服务端编号或从巡检管理重新进入。');
  if (r.hash !== location.hash || location.search) history.replaceState(null,'','/' + r.hash);
  const api = client(signal);
  const ctx = {...api, signal, r, go, refresh:render, live,
    run:async fn => {
      try { await fn(); } catch (e) { if (!signal.aborted) problem(e); }
    },
    save:(resource, fields, m = ctx.m) => write(() => transactions.write(m,resource,fields)),
  };
  try {
    const caps = await api.get('/api/runtime/capabilities');
    if (caps.authentication?.mode !== 'session') throw Error('此入口要求同源会话认证。');
    ctx.cap = caps;
    // Use a protected read before revealing any cached panel or issuing a write.
    const list = await api.list();
    ctx.list = list;
    if (r.mid && !list.some(m => m.mission_id === r.mid)) throw Error('未找到该演练任务，请核对任务编号。');
    if (['region','scene','inspect','data','detect','risk'].includes(r.key)) {
      const [cat, follow] = await Promise.all([api.get('/api/missions/catalog?mode=exercise'),
        api.get('/api/missions/follow-ups')]);
      ctx.cat = cat;
      ctx.follow = follow.follow_ups.filter(f => f.mode === 'exercise');
      const mid = r.mid || list.find(m => m.mission_id === selected?.mission_id)?.mission_id || list[0]?.mission_id;
      if (['region','scene','inspect'].includes(r.key)) {
        ctx.all = await api.details(list);
        ctx.m = ctx.all.find(m => m.mission_id === mid);
      } else if (mid) ctx.m = await api.mission(mid);
      selected = ctx.m;
    }
    signal.throwIfAborted();
    ctx.root = showDesk(r.key);
    ctx.choose = m => { selected = ctx.m = m; };
    // The telemetry view owns its refresh loop. Both shared desks signal lost sessions on #login.
    if (r.section === 'env') live.stop();
    else live.start();
    if (r.section === 'env' || r.key === 'orders') {
      const guard = new MutationObserver(() => { if (!signal.aborted && !login.hidden) expired(); });
      guard.observe(login,{attributes:true,attributeFilter:['hidden']});
      signal.addEventListener('abort', () => guard.disconnect(), {once:true});
    }
    await controllers[r.key](ctx);
    signal.throwIfAborted();
    document.body.classList.remove('rw-blocked');
    pendingBox();
    live.paint();
  } catch (e) {
    if (signal.aborted) return;
    if (e.code === 'AUTH_REQUIRED') expired();
    else block('暂时无法读取', e instanceof TypeError ? '请检查服务和网络后重试。' : e.message);
  }
}
render();
