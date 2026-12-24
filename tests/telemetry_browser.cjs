'use strict';
// Two independent browser sessions. Only the fixture driver can change the upstream.
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const {once} = require('node:events');
const {mkdtempSync, readFileSync, rmSync, writeFileSync} = require('node:fs');
const {createServer} = require('node:http');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {setTimeout: pause} = require('node:timers/promises');
const {app, BrowserWindow} = require('electron');
const {root, startPython, stopAll} = require('./browser_support.cjs');

const temp = mkdtempSync(join(tmpdir(), 'roadwatch-telemetry-'));
app.setPath('userData', temp);
app.on('window-all-closed', () => {});
app.on('quit', () => rmSync(temp, {recursive:true, force:true}));

async function until(probe, label) {
  for (let n = 0; n < 160; n++) {
    if (await probe()) return;
    await pause(60);
  }
  throw Error('Timeout waiting for ' + label);
}

async function run() {
  const sample = JSON.parse(readFileSync(join(root, 'scripts/telemetry_snapshot.json')));
  const password = randomBytes(24).toString('hex');
  const calls = [], windows = [], violations = [];
  let gas = true, proxy;
  sample.gas.time = new Date().toISOString();
  const upstream = createServer((req, res) => {
    calls.push({url:req.url, method:req.method, at:performance.now()});
    const frame = structuredClone(sample);
    if (!gas) frame.gas = null;
    frame.images.time = new Date().toISOString();
    for (const key of Object.keys(frame.images.times)) frame.images.times[key] = frame.images.time;
    frame.images.maximum_c = 30 + calls.length / 10;
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(JSON.stringify(frame));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  try {
    const {listen} = await import('../docs/external-dashboard/proxy.mjs');
    execFileSync('node', [join(root, 'docs/external-dashboard/build.mjs')], {cwd:temp});
    const {url:backend} = await startPython(['server.py', '--host', '127.0.0.1', '--port', '0'], {
      HOME:temp, ROADWATCH_SERVER_DASHBOARD_MODE:'external', ROADWATCH_SECURITY_MODE:'session',
      ROADWATCH_SECURITY_LOGIN_PASSWORD:password, ROADWATCH_SECURITY_SESSION_SECRET:randomBytes(32).toString('hex'),
      ROADWATCH_SECURITY_SECURE_COOKIE:'false', ROADWATCH_SWARM_ENABLED:'false', ROADWATCH_ROBOT_ENABLED:'false',
      ROADWATCH_EVIDENCE_DATA_DIR:join(temp, 'evidence'), ROADWATCH_STORAGE_SWARM_DIR:join(temp, 'swarm'),
      ROADWATCH_RAG_DB_PATH:join(temp, 'knowledge.sqlite3'), ROADWATCH_TELEMETRY_ENABLED:'true',
      ROADWATCH_TELEMETRY_LOCAL_PORT:String(upstream.address().port),
      ROADWATCH_TELEMETRY_SOURCE_ID:'browser-fixture', ROADWATCH_TELEMETRY_ORIGIN:'synthetic',
    });
    assert.equal((await fetch(backend + '/')).status, 404);
    const caps = await (await fetch(backend + '/api/runtime/capabilities')).json();
    assert(!caps.swarm.live_enabled && !caps.robot.enabled && !caps.model.configured);
    proxy = await listen({backend, directory:join(temp, 'data/development/dashboard'), port:0});
    const origin = 'http://127.0.0.1:' + proxy.address().port;

    async function open(index) {
      const win = new BrowserWindow({width:index ? 390 : 1280, height:960, show:false, useContentSize:true,
        webPreferences:{sandbox:true, contextIsolation:true, nodeIntegration:false, backgroundThrottling:false,
          partition:'telemetry-' + index, preload:join(__dirname, 'sandbox_preload.cjs')}});
      windows.push(win);
      const web = win.webContents, sandbox = [];
      web.on('ipc-message', (_, name, value) => { if (name === 'roadwatch-sandbox') sandbox.push(value); });
      web.session.webRequest.onBeforeRequest((details, done) => {
        const url = new URL(details.url);
        const denied = url.origin !== origin || /^\/api\/(?:robots|swarm|devices|device-operations)/.test(url.pathname);
        if (denied) violations.push(url.pathname);
        done({cancel:denied});
      });
      const js = code => web.executeJavaScript(code, true);
      await win.loadURL(origin + '/auth/login?next=missions');
      const loaded = once(web, 'did-finish-load', {signal:AbortSignal.timeout(10000)});
      await js('document.querySelector("input").value=' + JSON.stringify(password) + '; document.forms[0].requestSubmit()');
      await loaded;
      await js('location.hash = "#/telemetry"');
      await until(() => js('document.querySelectorAll(".readings [data-available=true]").length === 7'), 'seven channels');
      assert(sandbox.length && sandbox.every(Boolean));
      assert(await js('document.documentElement.scrollWidth <= innerWidth'));
      return async () => js('Object.fromEntries([...document.querySelectorAll(".readings article")].map(n => [n.dataset.channel, n.innerText]))');
    }

    const pages = await Promise.all([open(0), open(1)]);
    const read = () => Promise.all(pages.map(page => page()));
    const first = await read();
    for (const values of first) {
      assert.match(values.ch4, /0 %LEL/);
      assert.match(values.o2, /20\.9 %VOL/);
      assert.match(values.co, /4 ppm/);
      assert.match(values.h2s, /0\.25 ppm/);
      assert.match(values.thermal, /热像帧最高温.*°C/s);
    }
    gas = false;
    await until(async () => (await read()).every((v, i) =>
      ['ch4','o2','co','h2s'].every(k => /失效 · 缺测/.test(v[k])) &&
      v.thermal !== first[i].thermal && /°C/.test(v.thermal)), 'independent gas loss');
    gas = true;
    await until(async () => (await read()).every(v => /20\.9 %VOL/.test(v.o2)), 'same gas restored');
    await until(() => calls.length >= 5, 'five upstream polls');
    const rows = JSON.parse(execFileSync(process.env.PYTHON, ['-c',
      'import sqlite3,json,sys; db=sqlite3.connect("file:"+sys.argv[1]+"?mode=ro",uri=True); ' +
      'print(json.dumps(dict(db.execute("SELECT channel,count(*) FROM samples GROUP BY channel"))))',
      join(temp, 'evidence/telemetry.sqlite3')]));
    assert.deepEqual([rows.ch4,rows.o2,rows.co,rows.h2s], [1,1,1,1]);
    assert(rows.thermal >= 4 && !rows.rgb1 && !rows.rgb2);
    if (process.env.RW_DASHBOARD_SHOTS) for (const win of windows) {
      writeFileSync(join(process.env.RW_DASHBOARD_SHOTS, 'telemetry-' + win.getContentSize()[0] + '.png'),
        (await win.webContents.capturePage()).toPNG());
    }
    // Hold the next latest response on just one page. RGB must expire there
    // even while the listener and the other browser keep receiving frames.
    await windows[1].webContents.executeJavaScript('(()=>{const original=window.fetch;'+
      'window.fetch=(path,opts)=>path==="/api/telemetry/latest"?new Promise(resolve=>{'+
      'window.releaseLatest=()=>{window.fetch=original;resolve(original(path,opts));};}):original(path,opts);})()');
    await until(async()=>{
      const [live,delayed]=await read();
      return /有效/.test(live.rgb1) && /失效 · 已过期/.test(delayed.rgb1) &&
        /失效 · 已过期/.test(delayed.rgb2) && /有效/.test(delayed.thermal);
    },'independent browser expiry during proxy delay');
    await windows[1].webContents.executeJavaScript('window.releaseLatest()');
    await until(async()=>/有效/.test((await pages[1]()).rgb2),'fresh RGB after delayed poll');
    for (const win of windows) win.destroy();
    const closed = calls.length;
    await until(() => calls.length >= closed + 2, 'collection with both browsers closed');
    assert(calls.every((r, i) => r.method === 'GET' && r.url === '/snapshot' && (!i || r.at - calls[i-1].at > 800)));
    assert.deepEqual(violations, []);
    console.log(JSON.stringify({sessions:2, rows, beforeClose:closed, afterClose:calls.length, violations}));
  } finally {
    for (const win of windows) if (!win.isDestroyed()) win.destroy();
    proxy?.close();
    proxy?.closeAllConnections();
    await stopAll();
    upstream.close();
    upstream.closeAllConnections();
  }
}

async function exerciseReviews(mock, capture=false) {
  const {listen} = await import('../docs/external-dashboard/proxy.mjs');
  const which = capture ? 'mission' : mock ? 'mock' : 'python';
  let service, backend, proxy, win;
  const denied = [], posts = [], missionPosts = [], sandbox = [];
  try {
    if (mock) {
      const {createMock} = await import('../frontend/dev/mock.mjs');
      service = createServer(createMock({requireSession:true, telemetryExercise:true, log:()=>{}}));
      service.listen(0,'127.0.0.1');
      await once(service,'listening');
      backend = 'http://127.0.0.1:'+service.address().port;
    } else {
      ({url:backend} = await startPython(['tests/telemetry_fixture.py',...(capture?['--mission-camera']:[])],{PYTHONPATH:root}));
      const caps = await (await fetch(backend+'/api/runtime/capabilities')).json();
      assert(!caps.swarm.live_enabled && caps.robot.enabled===capture && !caps.model.configured);
      assert.equal((await fetch(backend+'/')).status,404);
    }
    proxy = await listen({backend,directory:join(temp,'data/development/dashboard'),port:0});
    const origin = 'http://127.0.0.1:'+proxy.address().port;
    win = new BrowserWindow({width:mock?320:1280,height:900,show:true,useContentSize:true,
      webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,
        partition:'telemetry-review-'+which,preload:join(__dirname,'sandbox_preload.cjs')}});
    const web = win.webContents;
    web.on('ipc-message',(_,name,value)=>{ if (name==='roadwatch-sandbox') sandbox.push(value); });
    web.session.webRequest.onBeforeRequest((r,done)=>{
      const {pathname,origin:host} = new URL(r.url);
      const mission = capture && r.method === 'POST' &&
        /^\/api\/missions\/MIS-[a-f0-9]{32}\/(captures|observations|incidents)$/.exec(pathname);
      const reject = host !== origin || /^\/api\/(?:robots?|swarm|devices|device-operations)(\/|$)/.test(pathname) ||
        (r.method !== 'GET' && pathname !== '/auth/login' && !mission && !/^\/api\/telemetry\/alerts\/TEL-[a-f0-9]{32}\/reviews$/.test(pathname));
      if (reject) denied.push(pathname);
      if (!reject && r.method==='POST' && pathname!=='/auth/login') {
        const payload = JSON.parse(r.uploadData[0].bytes.toString());
        if (mission) missionPosts.push({resource:mission[1],...payload});
        else posts.push(payload);
      }
      done({cancel:reject});
    });
    const js = code => web.executeJavaScript('(()=>{'+code+'})()',true);
    const exists = css => js('return !!document.querySelector('+JSON.stringify(css)+')');
    const wait = css => until(()=>exists(css),css);
    const content = async (css,text) => until(()=>js('return document.querySelector('+JSON.stringify(css)+')?.innerText.includes('+
      JSON.stringify(text)+')'),text);
    const click = async css => {
      await wait(css);
      await js('document.querySelector('+JSON.stringify(css)+').click()');
    };
    const press = async text => {
      const find = '[...document.querySelectorAll("#telemetry button")].find(b=>!b.disabled && !b.closest("[inert]") && b.textContent==='+
        JSON.stringify(text)+')';
      await until(()=>js('return !!'+find),text);
      await js(find+'.click()');
    };
    const note = text => js('const n=document.querySelector("[name=review-note]");n.value='+JSON.stringify(text)+';n.dispatchEvent(new Event("input"))');
    const get = path => js('return fetch('+JSON.stringify(path)+').then(r=>{if(!r.ok)throw Error(r.status);return r.json()})');
    const fit = async (name,css) => {
      await js('document.querySelector('+JSON.stringify(css)+').scrollIntoView({block:"center"})');
      await js('return new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))');
      assert(await js('return document.querySelector('+JSON.stringify(css)+').getBoundingClientRect().top<innerHeight'));
      assert(await js('return document.documentElement.scrollWidth<=innerWidth'),which+' overflow '+name);
      if (process.env.RW_DASHBOARD_SHOTS) writeFileSync(join(process.env.RW_DASHBOARD_SHOTS,
        'telemetry-'+which+'-'+name+'.png'),(await web.capturePage()).toPNG());
    };
    await win.loadURL(origin+'/auth/login?next=missions');
    const loaded = once(web,'did-finish-load',{signal:AbortSignal.timeout(10000)});
    await js('document.querySelector("input").value="roadwatch-mock-only";document.forms[0].requestSubmit()');
    await loaded;
    await js('location.hash="#/notifications"');
    await content('#telemetry-preview','传感待复核 · 3');
    const notifications = await get('/api/notifications');
    await click('#telemetry-preview a[href*="alert_id="]');
    await wait('[name=review-note]');
    await press('返回列表');
    await wait('[data-alert=co]');
    await wait('.chart-view circle');
    for (const key of ['o2','ch4','h2s','thermal','co']) {
      await js('const n=document.querySelector("#trend-channel");n.value="'+key+'";n.dispatchEvent(new Event("change"))');
      await wait('.chart-view circle');
    }
    if (mock) await wait('.chart-view rect');
    assert(!(await js('return document.querySelector("#telemetry").innerText.includes("无烟")')));
    await fit('inbox','.review-panel');
    await click('[data-alert=co]');
    await press('标为已读');
    await content('#telemetry .result','已核对回执');
    await content('.review-panel','已读 · 待复核');
    await click('[data-alert=co]');
    await wait('[name=review-note]');
    await note('人工核对 <img src=x> 保留待复核');
    await js('const send=window.fetch; window.fetch=async (path,opts)=>{const r=await send(path,opts);'+
      'if(opts?.method==="POST" && path.endsWith("/reviews")){await r.text(); window.fetch=send;throw Error("synthetic response loss")}return r}');
    await press('补充意见');
    await content('#telemetry .confirmation','待核查');
    assert.equal(posts.length,2);
    const reload = once(web,'did-finish-load',{signal:AbortSignal.timeout(10000)});
    web.reload();
    await reload;
    await content('#telemetry .confirmation','尚未重发');
    assert.equal(posts.length,2);
    await press('核查原回执');
    await content('#telemetry .result',posts[1].action_id);
    assert.equal(posts[2].action,'lookup');
    assert.equal(posts[2].action_id,posts[1].action_id);
    assert.equal((await get('/api/telemetry/alerts')).pending_count,3);
    await click('[data-alert=co]');
    await content('#telemetry .audit','<img src=x>');
    assert(!await exists('#telemetry img'));
    await note('核对模组和上游报告');
    // Drop a different action before delivery. A lookup must precede any retry.
    await js('const send=window.fetch; window.fetch=async (path,opts)=>{'+
      'if(opts?.method==="POST" && path.endsWith("/reviews")){window.preflight=opts.body;window.fetch=send;'+
      'throw Error("synthetic loss before delivery")}return send(path,opts)}');
    await press('完成复核');
    await press('确认完成复核');
    await content('#telemetry .confirmation','待核查');
    assert.equal(posts.length,3);
    assert(!await js('return document.querySelector("#telemetry").innerText.includes("同号重放")'));
    await press('核查原回执');
    await content('#telemetry .confirmation','未查到回执');
    assert.equal(posts.length,4);
    await press('按原动作号重放');
    await content('#telemetry-count','2');
    assert.deepEqual(posts[4],JSON.parse(await js('return window.preflight')));
    assert.equal(posts[3].action_id,posts[4].action_id);
    await click('[data-alert=smoke]');
    await wait('[name=review-note]');
    await note('核对任务、点位、原图与报警时间');
    await press('核对原事件');
    if (capture) {
      await wait('[name=confirm-capture]');
      await press('确认抓拍演练原图');
      assert.equal(missionPosts.length,0);
      await click('[name=confirm-capture]');
      await press('确认抓拍演练原图');
      await wait('[name=observation]');
      await until(()=>js('return document.querySelector(".mission-steps img")?.naturalWidth===480'),'synthetic photo');
      assert.equal(missionPosts.length,1);
      await fit('original','.mission-steps');
      await js('document.querySelector(".mission-steps [name=category]").value="environment_anomaly";'+
        'document.querySelector(".mission-steps [name=observation]").value="独立人工观察"');
      await click('[name=confirm-photo]');
      await press('确认登记异常观察');
      await wait('.mission-steps [name=risk_level]');
      assert.equal(missionPosts.length,2);
      await js('document.querySelector(".mission-steps [name=risk_level]").value="medium"');
      await press('确认上报演练事件');
      await content('.mission-steps','仍待复核，尚未关联');
      assert.deepEqual(missionPosts.map(p=>[p.resource,p.expected_revision]),
        [['captures',2],['observations',3],['incidents',4]]);
      assert.equal(new Set(missionPosts.map(p=>p.action_id)).size,3);
      assert.equal(missionPosts[1].note,'独立人工观察');
      assert(!JSON.stringify(missionPosts).includes('报警时间'));
      const before = await get('/api/telemetry/alerts');
      assert.equal(before.pending_count,2);
      assert.equal(before.items.find(a=>a.channel==='smoke').association,null);
      await press('重读任务并选择原事件');
    }
    await wait('[name=incident]');
    assert.equal(await js('return document.querySelector("[name=incident]").value'),'');
    await js('const s=document.querySelector("[name=incident]");s.selectedIndex=1;s.dispatchEvent(new Event("change"))');
    await wait('[name=confirm-event]');
    assert(await js('return fetch(document.querySelector(".review-panel a[href$=\\"/image\\"]").href).then(async r=>r.ok&&(await r.blob()).size>0)'));
    assert(await js('return [...document.querySelectorAll("button")].some(b=>b.textContent==="确认关联原事件"&&b.disabled)'));
    await click('[name=confirm-event]');
    await fit('confirm','.review-panel .confirmation');
    await press('确认关联原事件');
    await wait('#telemetry .result .locator a');
    await content('#telemetry-count','1');
    const linked = (await get('/api/telemetry/alerts?pending=false')).items.find(a=>a.channel==='smoke');
    assert.equal(linked.association.incident_id,posts.at(-1).association.incident_id);
    await click('#telemetry .result .locator a');
    await content('.locator','尚未创建会话');
    const orders = await get('/api/work-orders?incident_id='+linked.association.incident_id);
    assert.equal(orders.locator.state,'not_started');
    assert.equal(orders.total,0);
    const inbox = await get('/api/notifications');
    for (const field of ['pending_count','unread_count','total']) assert.equal(inbox[field],notifications[field]);
    assert.deepEqual(posts.map(p=>p.action),['read','note','lookup','lookup','review','link']);
    assert.deepEqual(denied,[]);
    assert(sandbox.length && sandbox.every(Boolean));
    console.log(JSON.stringify({provider:which, width:win.getContentSize()[0], curves:5, actions:posts.map(p=>p.action),
      pending:1, locator:orders.locator.state, mission:missionPosts.map(p=>p.resource), denied}));
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    for (const host of [proxy,service]) if (host) { host.close(); host.closeAllConnections(); }
    await stopAll();
  }
}

app.whenReady().then(run).then(()=>exerciseReviews(false)).then(()=>exerciseReviews(true))
  .then(()=>exerciseReviews(false,true))
  .then(() => app.quit(), error => { console.error(error); app.exit(1); });
