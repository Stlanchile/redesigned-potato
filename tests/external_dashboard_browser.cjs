'use strict';
// Exercise the standalone distribution against Python, without Vite or a Live fixture.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const {once} = require('node:events');
const {mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {setTimeout: pause} = require('node:timers/promises');
const {app, BrowserWindow} = require('electron');
const {root, startPython, stopAll} = require('./browser_support.cjs');

const temp = mkdtempSync(join(tmpdir(), 'roadwatch-external-'));
app.setPath('userData', temp);
app.on('window-all-closed', () => {});
app.on('quit', () => rmSync(temp, {recursive:true, force:true}));

async function workspace(origin) {
  const dist = join(root, 'frontend/dist');
  const assets = readdirSync(join(dist, 'swarm-assets'));
  assert(assets.some(file => file.endsWith('.css')) && assets.some(file => file.endsWith('.js')));
  const expected = new Map([
    ['/swarm.html?mode=replay', join(dist, 'swarm.html')],
    ...assets.map(file => ['/swarm-assets/' + file, join(dist, 'swarm-assets', file)]),
    ...['swarm.js', 'swarm-replay.js', 'swarm.css', 'inspection-evidence.js', 'inspection-evidence.css',
      'robot-camera.js', 'robot-camera.css', 'demo-evidence/cabinet-before.jpg', 'demo-evidence/cabinet-after.jpg',
      'demo-evidence/patrol-jk-launch.jpg'].map(file => ['/assets/' + file, join(root, 'assets', file)]),
    ['/assets/demo-evidence/spatial-grate.jpg', join(root, 'roadwatch_evaluation/fixtures/grate.jpg')],
  ]);
  for (const [path, file] of expected) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 200, path);
    assert(Buffer.from(await response.arrayBuffer()).equals(readFileSync(file)), path);
  }
  for (const path of ['/swarm-assets/absent.js', '/assets/inspection-missions.js', '/assets/dispatch-studio.css',
    '/assets/demo-evidence/construction-portal.jpg', '/dashboard-assets/missing.css']) {
    assert.equal((await fetch(origin + path)).status, 404, path);
  }
  return expected.size;
}

async function run() {
  const {listen} = await import('../docs/external-dashboard/proxy.mjs');
  execFileSync('node', [join(root, 'docs/external-dashboard/build.mjs')], {cwd:temp});
  const directory = join(temp, 'data/development/dashboard');
  const password = randomBytes(24).toString('hex');
  const {url:backend} = await startPython(['server.py', '--host', '127.0.0.1', '--port', '0'], {
    HOME:temp, ROADWATCH_SERVER_DASHBOARD_MODE:'external', ROADWATCH_SECURITY_MODE:'session',
    ROADWATCH_SECURITY_LOGIN_PASSWORD:password, ROADWATCH_SECURITY_SESSION_SECRET:randomBytes(32).toString('hex'),
    ROADWATCH_SECURITY_SECURE_COOKIE:'false', ROADWATCH_SWARM_ENABLED:'false', ROADWATCH_ROBOT_ENABLED:'false',
    ROADWATCH_EVIDENCE_DATA_DIR:join(temp, 'evidence'), ROADWATCH_STORAGE_SWARM_DIR:join(temp, 'swarm'),
    ROADWATCH_RAG_DB_PATH:join(temp, 'knowledge.sqlite3'),
  });
  const proxy = await listen({backend, directory, port:0});
  const origin = 'http://127.0.0.1:' + proxy.address().port;
  const win = new BrowserWindow({width:1280, height:840, show:false, useContentSize:true, webPreferences:{
    sandbox:true, contextIsolation:true, nodeIntegration:false, backgroundThrottling:false,
    partition:'external-dashboard', preload:join(__dirname, 'sandbox_preload.cjs'),
  }});
  const web = win.webContents;
  const session = web.session;
  const sandbox = [], violations = [], requests = [], redirects = [];
  let createBody;
  web.on('ipc-message', (_, channel, value) => {
    if (channel === 'roadwatch-sandbox') sandbox.push(value);
  });
  web.session.webRequest.onBeforeRequest((details, done) => {
    const url = new URL(details.url);
    const blocked = url.origin !== origin;
    if (blocked) violations.push('different origin');
    requests.push(url.pathname);
    if (url.pathname === '/api/missions' && details.method === 'POST' && !createBody) {
      createBody = details.uploadData?.[0]?.bytes?.toString();
    }
    done({cancel:blocked});
  });
  web.session.webRequest.onBeforeSendHeaders((details, done) => {
    const blocked = Object.keys(details.requestHeaders).some(name => name.toLowerCase() === 'authorization');
    if (blocked) violations.push('unexpected credential');
    done({cancel:blocked});
  });
  web.session.webRequest.onHeadersReceived((details, done) => {
    if (details.method === 'POST' && new URL(details.url).pathname === '/auth/login') {
      const header = name => Object.entries(details.responseHeaders).find(([k]) => k.toLowerCase() === name)?.[1][0];
      redirects.push([details.statusCode, header('location'), /^[a-f0-9]{32}$/.test(header('x-request-id'))]);
    }
    done({});
  });
  const js = code => web.executeJavaScript(code, true);
  async function wait(condition) {
    for (let count = 0; count < 150; count++) {
      if (await js('Boolean(' + condition + ')')) return;
      await pause(60);
    }
    throw Error('Browser condition timed out: ' + condition);
  }
  async function navigate(code) {
    const loaded = once(web, 'did-finish-load', {signal:AbortSignal.timeout(12000)});
    await js(code);
    await loaded;
  }
  async function api(path, data) {
    return js('(async () => { const r = await fetch(' + JSON.stringify(path) + ',' +
      JSON.stringify(data ? {method:'POST', headers:{'Content-Type':'application/json'},
        body:typeof data === 'string' ? data : JSON.stringify(data)} : {}) + ');' +
      'return {status:r.status, id:r.headers.get("X-Request-ID"), code:r.headers.get("X-RoadWatch-Error-Code"),' +
      'recovery:r.headers.get("X-RoadWatch-Recovery"), body:await r.json()}; })()');
  }
  async function layout(name) {
    for (const width of [1280, 390, 320]) {
      win.setContentSize(width, 840);
      await wait('innerWidth === ' + width);
      assert(await js('document.documentElement.scrollWidth <= innerWidth'));
      if (process.env.RW_DASHBOARD_SHOTS) writeFileSync(join(process.env.RW_DASHBOARD_SHOTS, name+'-'+width+'.png'),
        (await web.capturePage()).toPNG());
    }
    win.setContentSize(1280, 840);
  }
  const submit = () => navigate('document.querySelector("input[type=password]").value=' +
    JSON.stringify(password) + '; document.forms[0].requestSubmit()');
  const detail = 'document.querySelector("#detail:not([hidden])")';
  const listing = 'document.querySelector("#missions:not([hidden]) select option")';
  try {
    await win.loadURL(origin + '/');
    await wait('document.querySelector("#login:not([hidden])")');
    assert.deepEqual(sandbox, [true]);
    const denied = await api('/api/missions');
    assert.deepEqual([denied.status, denied.code, denied.recovery], [403, 'AUTH_REQUIRED', 'REAUTHENTICATE']);
    assert.match(denied.id, /^[a-f0-9]{32}$/);
    await navigate('document.querySelector("#login").click()');
    assert.equal(web.getURL(), origin + '/auth/login?next=missions');
    await submit();
    await wait(listing);
    assert.deepEqual(redirects, [[303, '/index.html#tunnel', true]]);
    assert.equal(web.getURL(), origin + '/#/missions');
    const cookies = await web.session.cookies.get({url:origin, name:'rw_session'});
    assert.equal(cookies.length, 1);
    const cookie = cookies[0];
    assert(cookie.httpOnly && !cookie.secure && cookie.sameSite === 'strict' && cookie.path === '/');
    assert.equal(await js('document.cookie'), '');
    const wrong = await fetch(origin + '/api/missions', {method:'POST',
      headers:{Origin:'http://127.0.0.1:1', Cookie:'rw_session=' + cookie.value}, body:'{}'});
    assert.equal(wrong.status, 403);
    assert.equal(wrong.headers.get('x-roadwatch-error-code'), 'ORIGIN_REJECTED');
    assert.equal(wrong.headers.get('x-roadwatch-recovery'), 'MANUAL_REVIEW');
    assert.match(wrong.headers.get('x-request-id'), /^[a-f0-9]{32}$/);
    const capabilities = (await api('/api/runtime/capabilities')).body;
    assert.equal(capabilities.authentication.mode, 'session');
    assert(!capabilities.swarm.live_enabled && !capabilities.robot.enabled && !capabilities.model.configured);
    const catalog = (await api('/api/missions/catalog?mode=exercise')).body.targets;
    assert(catalog.length > 1);
    assert.deepEqual(await js('[...document.querySelector("select").options].map(o=>o.value)'), catalog.map(t=>t.target_id));
    await layout('list');
    const target = catalog.at(-1);
    await js('document.querySelector("select").value=' + JSON.stringify(target.target_id) +
      '; document.querySelector("button").click()');
    await wait(detail);
    const mid = new URL(web.getURL()).hash.split('/').at(-1);
    assert.match(mid, /^MIS-[a-f0-9]{32}$/);
    const path = '/api/missions/' + mid;
    assert.equal(web.getURL(), origin + '/#/missions/' + mid);
    const creation = JSON.parse(createBody);
    assert(creation.action_id && creation.expected_revision === 0 && creation.mode === 'exercise');
    assert.equal(creation.targets[0].target_id, target.target_id);
    const before = requests.length;
    const reloaded = once(web, 'did-finish-load', {signal:AbortSignal.timeout(12000)});
    web.reload();
    await reloaded;
    await wait(detail);
    assert(requests.slice(before).includes(path));
    assert.equal(await js('document.getElementById("reference").textContent'), mid);
    assert((await js('document.getElementById("targets").textContent')).includes(target.target_id + ' · ' + target.name));
    await layout('detail');
    const retry = await api('/api/missions', createBody);
    assert.equal(retry.status, 201);
    assert.equal(retry.body.mission_id, mid);
    assert.equal(retry.body.revision, 1);
    const conflict = await api('/api/missions', {...creation, title:'不同内容'});
    assert.deepEqual([conflict.status, conflict.code, conflict.recovery], [409, 'ACTION_ID_CONFLICT', 'MANUAL_REVIEW']);
    const stale = await api(path + '/actions', {action:'activate', action_id:'stale', expected_revision:0});
    assert.deepEqual([stale.status, stale.code, stale.recovery], [409, 'REVISION_CONFLICT', 'REFRESH_STATE']);
    const list = await api('/api/missions');
    assert.deepEqual(list.body.missions.map(m => [m.mission_id, m.revision]), [[mid, 1]]);
    const missing = await api('/api/does-not-exist');
    assert.deepEqual([missing.status, missing.code, missing.recovery], [404, 'NOT_FOUND', 'NONE']);
    const ids = [denied, retry, conflict, stale, list, missing].map(r => r.id);
    assert(ids.every(id => /^[a-f0-9]{32}$/.test(id)) && new Set(ids).size === ids.length);
    assert.equal((await api(path + '/actions', {action:'activate', action_id:'start', expected_revision:1})).status, 200);
    const closed = await api(path + '/actions', {action:'close', action_id:'finish', expected_revision:2,
      reason:'合成路由测试，未现场巡检'});
    assert.equal(closed.status, 200);
    assert.equal((await api(path + '/report')).body.sha256, closed.body.report_sha256);
    for (const [legacy, mapped, heading, id] of [
      ['#tunnel', 'missions', '巡检任务', ''],
      ['?mission='+mid+'#tunnel', 'missions/'+mid, '任务详情', mid],
      ['?mission='+mid+'&view=report#tunnel', 'missions/'+mid+'/report', '任务报告', mid],
      ['#event/EVT-26002', 'events/EVT-26002', '事件定位', 'EVT-26002'],
      ['#event/EVT-MJ42HF00-9AB', 'events/EVT-MJ42HF00-9AB', '事件定位', 'EVT-MJ42HF00-9AB'],
      ['#event/EVT-API-ABCDEF123456', 'events/EVT-API-ABCDEF123456', '事件定位', 'EVT-API-ABCDEF123456'],
    ]) {
      await win.loadURL(origin + '/index.html' + legacy);
      await wait('document.querySelector("h1").textContent===' + JSON.stringify(heading));
      if (id === mid) {
        await wait(detail);
        assert((await js('document.getElementById("targets").textContent')).includes(target.target_id));
      } else if (!id) await wait(listing);
      assert.equal(web.getURL(), origin + '/#/' + mapped);
      assert.equal(await js('document.getElementById("reference").textContent'), id);
    }
    const invalid = ['?mission=bad#tunnel', '?mission='+mid+'&mission='+mid+'#tunnel', '?view=report#tunnel',
      '?mission='+mid+'&view=admin#tunnel', '?mission='+mid+'&view=report&view=report#tunnel',
      '?mission='+mid+'&next=https://example.invalid#tunnel', '?mission='+mid+'#event/EVT-26002',
      '#event/EVT-API-ABC', '#event/evil%2fpath', '#event/EVT-26002/extra', '#/missions/'+mid+'/bad',
      '#/events/https://example.invalid', '#unknown'];
    const marker = requests.length;
    for (const query of invalid) {
      await win.loadURL(origin + '/index.html' + query);
      await wait('document.querySelector("h1").textContent==="链接无效"');
      assert.equal(web.getURL(), origin + '/#/invalid');
    }
    assert(!requests.slice(marker).some(path => path.startsWith('/api/')));
    // Exercise the same standalone files when Python has no Live runtime, model or camera.
    await win.loadURL(origin + '/#/work-orders');
    await wait('document.querySelector("#dispatch:not([hidden]) #compose")');
    await js('(() => { const form = document.querySelector("#compose"); form.parentElement.open=true;' +
      'form.elements.title.value="核对交接记录"; form.elements.owner_role.value="资料席";' +
      'form.elements.requirements.value="核查书面说明"; form.requestSubmit(); })()');
    await wait('document.querySelector("#confirm-create")');
    await js('document.querySelector("#confirm-create").click()');
    await wait("document.querySelector('.result a[href^=\"/#/work-orders/\"]')");
    await js("document.querySelector('.result a[href^=\"/#/work-orders/\"]').click()");
    for (const [i, action] of ['approve','acknowledge','feedback','accept'].entries()) {
      await wait('document.querySelector("[data-action=' + action + ']")');
      await js('document.querySelector("#order-action [name=note]").value="文字确认 ' + i + '";' +
        'document.querySelector("[data-action=' + action + ']").click()');
      await wait('document.querySelector("#confirm-action")');
      await js('document.querySelector("#confirm-action").click()');
    }
    await wait("document.querySelector('[data-state=resolved][data-version=\"5\"]')");
    await layout('manual');
    await win.loadURL(origin + '/#/notifications');
    await wait('document.querySelectorAll(".entries input[type=checkbox]").length===5');
    await js('document.querySelector(".entries input[type=checkbox]").click();document.querySelector("#mark-read").click()');
    await wait('document.querySelector(".result").innerText.includes("已核实回执")');
    const inbox = (await api('/api/notifications')).body;
    assert.deepEqual([inbox.unread_count, inbox.pending_count], [4, 0]);
    await layout('inbox');
    assert(!requests.some(path => /^\/(assets|swarm-assets|api\/(swarm|robots))\//.test(path)));
    assert(requests.includes('/dashboard-assets/app.mjs') && requests.includes('/dashboard-assets/app.css'));
    const assets = await workspace(origin);
    await win.loadURL(origin + '/swarm.html?mode=replay');
    await wait('document.querySelector("#root .rw-workspace")');
    await win.loadURL(origin + '/auth/login');
    await submit();
    assert.equal(web.getURL(), origin + '/swarm.html?mode=live');
    assert.deepEqual(redirects[1], [303, '/swarm.html?mode=live', true]);
    assert(sandbox.length >= invalid.length && sandbox.every(value => value === true));
    assert.deepEqual(violations, []);
    console.log('External dashboard passed', JSON.stringify({sandbox:true, auth:'session', anonymous:denied.status,
      redirects, catalog:catalog.length, target:target.target_id, mission:mid, reloaded:true,
      retry:retry.status, unique:list.body.missions.length, stale:stale.status, invalid:invalid.length,
      wrongOrigin:wrong.status, unknownAPI:missing.status, assets, live:false, robot:false, manual:5, unread:4}));
  } finally {
    win.destroy();
    proxy.close();
    proxy.closeAllConnections();
    await session.closeAllConnections();
  }
}

const timer = setTimeout(async () => {
  console.error('External dashboard browser timeout');
  await stopAll();
  app.exit(1);
}, 60000);
app.whenReady().then(run).finally(stopAll).then(() => {
  clearTimeout(timer);
  app.quit();
}, error => {
  console.error(error);
  app.exit(1);
});
