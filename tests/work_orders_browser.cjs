'use strict';
// Two sandboxed renderers, one external origin, one real SQLite/LangGraph runtime.
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {pathToFileURL} = require('node:url');
const {setTimeout:pause} = require('node:timers/promises');
const {app, BrowserWindow} = require('electron');
const {root, startPython, stop, stopAll} = require('./browser_support.cjs');

const temp = mkdtempSync(join(tmpdir(), 'rw-orders-'));
const folder = process.env.RW_WORK_ORDERS_DIR || join(temp, 'evidence');
mkdirSync(folder, {recursive:true});
app.setPath('userData', join(temp, 'profile'));
app.on('window-all-closed', () => {});
app.on('quit', () => rmSync(temp, {recursive:true,force:true}));
const read = name => JSON.parse(readFileSync(join(folder, name + '.json')));
const save = (name, data) => writeFileSync(join(folder, name + '.json'), JSON.stringify(data, null, 2));
const names = {approve:'审批', acknowledge:'签收', feedback:'提交现场回执',
  return_for_followup:'退回补充', accept:'确认验收'};
const states = {create:'draft', approve:'approved', acknowledge:'acknowledged',
  feedback:'awaiting_acceptance', return_for_followup:'acknowledged', accept:'resolved'};
const quote = JSON.stringify;
const find = query => 'document.querySelector(' + quote(query) + ')';
const button = label => '[...document.querySelectorAll(".rw-action-controls button")].find(b=>b.textContent.trim()===' +
  quote(label) + ')';

function renderer(partition = 'work-orders') {
  const win = new BrowserWindow({width:1360, height:910, useContentSize:true, show:false, webPreferences:{
    sandbox:true, contextIsolation:true, nodeIntegration:false, backgroundThrottling:false,
    partition, preload:join(__dirname, 'sandbox_preload.cjs'),
  }});
  const sandbox = [];
  win.webContents.on('ipc-message', (_, key, value) => { if (key === 'roadwatch-sandbox') sandbox.push(value); });
  const js = code => win.webContents.executeJavaScript(code, true);
  async function wait(code, ms = 9000) {
    const end = Date.now() + ms;
    do {
      if (await js('Boolean(' + code + ')')) return;
      await pause(50);
    } while (Date.now() < end);
    throw Error('Timeout ' + code + ' ' + await js('document.body.innerText.slice(-900)'));
  }
  async function click(selector) {
    const el = find(selector);
    await wait(el + '?.getClientRects().length && !' + el + '.disabled && !' + el + '.closest("[inert]")');
    await js(el + '.click()');
  }
  async function fill(selector, value) {
    await wait(find(selector));
    await js('(() => {const input=' + find(selector) + ';' +
      'Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),"value").set.call(input,' + quote(value) + ');' +
      'input.dispatchEvent(new Event("input",{bubbles:true}));})()');
  }
  async function get(path) {
    return js('(async()=>{const r=await fetch(' + quote('/api/' + path) +
      ',{cache:"no-store"});if(!r.ok) throw Error(r.status+" "+await r.text());return r.json()})()');
  }
  async function shot(name) {
    await js('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
    writeFileSync(join(folder, name + '.png'), (await win.webContents.capturePage()).toPNG());
  }
  return {win, sandbox, js, wait, click, fill, get, shot};
}

async function stream(base, sid, incident, after, through) {
  const result = [], reader = (await fetch(base + '/stream?after=' + after,
    {signal:AbortSignal.timeout(5000)})).body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '', seq = after;
  try {
    while (seq < through) {
      const {done,value} = await reader.read();
      if (done) throw Error('missing raw events');
      buffer += value;
      const frames = buffer.split('\n\n');
      buffer = frames.pop();
      for (const frame of frames) {
        if (frame.startsWith(':')) continue;
        const match = /^id: (\d+)\ndata: (.+)$/.exec(frame);
        const event = JSON.parse(match[2]);
        if (+match[1] !== ++seq || event.sequence !== seq || event.event_id !== sid + '/' + seq ||
            event.incident_id !== incident || event.session_id !== sid || event.schema_version !== 1) throw Error('gap');
        result.push(event);
        if (seq === through) return result;
      }
    }
  } finally { await reader.cancel(); }
  return result;
}

async function loseResponse(win, path) {
  // Drop exactly one reply, after the server has finished writing the result.
  await win.js('(' + function intercept(path) {
    const original = window.fetch;
    window.lost = [];
    window.fetch = async (url, opts) => {
      const response = await original(url, opts);
      if (url !== path || opts?.method !== 'POST') return response;
      window.lost.push(JSON.parse(opts.body).action_id);
      if (window.lost.length !== 1) return response;
      if (!response.ok) throw Error('Unexpected rejection');
      await response.text();
      throw TypeError('Dropped response');
    };
  }.toString() + ')(' + quote('/api/' + path) + ')');
}

async function checkLost(win, manual, login) {
  await win.wait('document.body.innerText.includes("结果待核查")');
  const actionID = await win.js('lost[0]');
  assert.equal(await win.js('lost.length'), 1);
  if (login) {
    const {origin,other} = login;
    await win.win.webContents.session.cookies.remove(origin, 'rw_session');
    await win.win.loadURL(origin + '/#/work-orders');
    await win.wait(find('#login:not([hidden])'));
    assert(await win.js('document.getElementById("dispatch").hidden'));
    await other.win.loadURL(origin + '/auth/login?next=missions');
    const ready = once(other.win.webContents,'did-finish-load',{signal:AbortSignal.timeout(9000)});
    await other.js("document.querySelector('input').value='roadwatch-mock-only';document.forms[0].submit()");
    await ready;
    await win.js('document.dispatchEvent(new Event("visibilitychange"))');
    await win.wait('document.body.innerText.includes(' + quote(actionID) + ')');
  }
  const label = manual ? '核查原回执' : '核查原始事件';
  await win.js('[...document.querySelectorAll("button")].find(b=>b.textContent===' + quote(label) + ').click()');
  const proof = manual ? '已核实回执' : '已从连续原始事件核实登记';
  await win.wait('document.querySelector(".result").innerText.includes(' + quote(proof) +
    ') && document.querySelector(".result").innerText.includes(' + quote(actionID) + ')');
  assert.equal(await win.js('sessionStorage.getItem("roadwatch.pending.v1")'), null);
  if (!login) assert.equal(await win.js('lost.length'), 1);
}

async function staleDecision(center, offset, requests) {
  await center.js('(' + function stale() {
    const original = window.fetch;
    window.fetch = async (url, opts) => {
      const res = await original(url, opts);
      if (!url.endsWith('/overview')) return res;
      window.fetch = original;
      const view = await res.json();
      view.assessment = {...view.assessment, decision:'no_action'};
      return new Response(JSON.stringify(view), {headers:res.headers});
    };
  }.toString() + ')()');
  await center.click('#confirm-action');
  await center.wait('document.querySelector(".result").innerText.includes("办理依据或输入已变化")');
  assert.equal(requests.length, offset);
}

async function fit(win, width, name) {
  win.win.setContentSize(width, 890);
  await win.wait('innerWidth === ' + width);
  await win.js('window.scrollTo(0,0)');
  await win.shot(name);
  assert(await win.js('document.documentElement.scrollWidth <= innerWidth'), name + ' horizontal overflow');
}

async function office(center, live, origin, row, requests) {
  const open = async (win, path) => {
    await win.win.loadURL(origin + '/#/' + path);
    await win.wait('!document.getElementById("status").innerText.includes("正在读取")');
  };
  const compose = async fields => {
    await center.click('details:has(> #compose) > summary');
    for (const [name, value] of Object.entries(fields)) await center.fill('#compose [name=' + name + ']', value);
    await center.click('#compose > button');
    await center.click('#confirm-create');
  };
  const action = async (name, note) => {
    await center.fill('#order-action [name=note]', note);
    await center.click('[data-action=' + name + ']');
    await center.click('#confirm-action');
  };
  await open(center, 'work-orders');
  await loseResponse(center, 'work-orders');
  await compose({title:'夜班台账核对', owner_role:'夜班席', requirements:'填写登记说明'});
  await checkLost(center, true, {origin,other:live});
  const created = await center.get('work-orders?source=manual');
  assert.equal(created.total, 1);
  const oid = created.items[0].order_id;
  const path = 'work-orders/' + oid;
  await center.click('.result a[href="/#/' + path + '"]');
  await center.wait(find('[data-version="1"]'));
  await open(live, path);
  await live.fill('#order-action [name=note]', '另一操作席');
  await live.click('[data-action=reject]');
  await center.click('#order-action summary');
  await center.fill('#order-action [name=title]', '夜班交接核对');
  await action('edit', '补充交接要求');
  await live.wait(find('[data-version="2"]'), 5000);
  assert.equal(await live.js('document.querySelector("#confirm-action")'), null);
  assert(await live.js('document.body.innerText.includes("办理依据已变化")'));
  await center.wait(find('[data-version="2"]'));
  await fit(center,320,'manual-320');
  await fit(center,390,'manual-390');
  await center.js('window.realFetch=window.fetch; window.fetch=async(url,options)=>{' +
    'if(url===' + quote('/api/'+path) + ') throw TypeError("disconnected"); return realFetch(url,options); }; true');
  await center.wait('document.getElementById("status").textContent.includes("正在重连")');
  assert(await center.js('!!document.querySelector("#order-action").closest("[inert]")'));
  await center.js('window.fetch=realFetch; true');
  await center.wait('!document.querySelector("#order-action").closest("[inert]")',5000);
  const notes = ['同意','收到','已核对','补充书面说明','交接记录已补充','核对完成'];
  for (const [i,name] of ['approve','acknowledge','feedback','return_for_followup','feedback','accept'].entries()) {
    if (name === 'approve') await loseResponse(center, path+'/actions');
    await action(name, notes[i]);
    if (name === 'approve') await checkLost(center,true);
    await center.wait(find('[data-version="' + (i+3) + '"]'), 5000);
  }
  const order = await center.get(path);
  assert.equal(order.status,'resolved');
  assert.equal(order.receipts.length,7);
  assert.equal(requests.filter(r => r.path === '/api/' + path + '/actions').length,7);
  await center.click('.dispatch-body details:has(> summary) > summary');
  await center.wait('document.body.innerText.includes("夜班台账核对")');
  await center.click('a[href="/#/notifications?order_id=' + oid + '"]');
  await center.wait('document.querySelectorAll(".entries li").length===8');
  await fit(center,1360,'manual-notifications');
  await fit(center,390,'inbox-390');
  await center.click('.entries input[type=checkbox]');
  await center.click('.entries li:nth-child(2) input[type=checkbox]');
  await open(live, 'notifications?order_id=' + oid);
  await live.wait('document.querySelectorAll(".entries input").length===8');
  await center.click('#mark-read');
  await live.wait('document.querySelectorAll(".entries input").length===6',5000);
  const page = await live.get('notifications?order_id=' + oid);
  assert.equal(page.unread_count,6);
  assert.equal(page.pending_count,0);
  const old = page.items.at(-1).notification_id;
  await center.click('.entries a[href="/#/notifications/' + old + '"]');
  await center.wait(find('[data-read="false"]'));
  assert(await center.js('document.body.innerText.includes("已验收")'));
  assert.equal((await live.get('notifications/'+old)).unread,true);
  await center.click('#mark-read');
  await live.wait('document.querySelectorAll(".entries input").length===5',5000);
  await center.click('a[href="/#/' + path + '"]');
  await center.wait(find('[data-version="8"]'));
  assert.equal(await center.js('document.querySelector("#order-action")'),null);
  await open(center,'notifications');
  await compose({title:'交接安排',owner_role:'交接组',content:'请核对夜班说明',target:'order_id',destination:oid});
  await center.wait('document.querySelector(".result").innerText.includes("已核实回执")');
  await center.click('details:has(> #filters) > summary');
  await center.fill('#filters [name=owner_role]','交接组');
  await center.click('#filters button');
  await center.wait('document.querySelectorAll(".entries li").length===1');
  await center.click('.entries a');
  await center.wait('document.body.innerText.includes("请核对夜班说明")');
  await center.click('a[href="/#/' + path + '"]');
  await center.wait(find('[data-version="8"]'));
  await open(center,'events/'+row.incident);
  await center.click('a[href="/#/work-orders?incident_id=' + row.incident + '"]');
  await center.wait(find('[data-version="7"]'));
  assert.equal(center.win.webContents.getURL(), origin + '/#/work-orders/' + row.order);
  await compose({title:'补充协作',owner_role:'资料席',requirements:'登记资料',reason:'整理两轮反馈'});
  await center.wait('document.querySelector(".result").innerText.includes("已核实回执")');
  const parent = await center.get('work-orders/'+row.order);
  assert.equal(parent.version,7);
  assert.equal(parent.supplements.length,1);
  await center.click('a[href="/#/missions/' + row.mid + '"]');
  await center.click('#mission-orders');
  await center.wait('document.querySelectorAll(".entries li").length===2');
  assert.equal(await center.js('localStorage.length'),0);
  // A write that did not reach the service can lose its version to another operator.
  const extra = 'work-orders/' + parent.supplements[0];
  await open(center,extra);
  await open(live,extra);
  await center.js('window.originalFetch=fetch; window.fetch=(url,opts)=>{' +
    'if(url===' + quote('/api/'+extra+'/actions') + '){ window.fetch=originalFetch;' +
    'window.uncertain=opts.body;throw TypeError("local disconnect") } return originalFetch(url,opts) }; true');
  await action('reject','第一次提交未送达');
  await center.wait('document.body.innerText.includes("结果待核查")');
  await live.fill('#order-action [name=note]','已核实');
  await live.click('[data-action=approve]');
  await live.click('#confirm-action');
  await center.wait(find('[data-version="2"]'));
  const confirm = async label => center.js('[...document.querySelectorAll("button")].find(b=>b.textContent===' +
    quote(label) + ').click()');
  await confirm('检查原请求');
  await confirm('确认原样重放');
  await center.wait('document.querySelector(".result").textContent.includes("REVISION_CONFLICT")');
  await center.wait(find('[data-action=acknowledge]'));
  assert.deepEqual(requests.at(-1).body, JSON.parse(await center.js('uncertain')));
  assert.equal((await live.get(extra)).version,2);
  return {manual:order.version, notifications:page.total, sharedUnread:5, supplement:1,
    lostResponse:['swarm','manual-create','manual-action'], reconnect:true, stale:true, reauth:true, replay:true};
}

async function exercise(row, reverse, center, live, origin, requests) {
  const {mid, incident, sid, order} = row;
  const path = 'work-orders/' + order;
  const session = 'swarm/sessions/' + sid;
  const list = await center.get('work-orders?incident_id=' + incident);
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].order_id, order);
  assert.equal(list.locator.session_id, sid);
  await center.win.loadURL(origin + '/#/work-orders');
  await center.click('#dispatch a[href="/#/' + path + '"]');
  await live.win.loadURL(origin + '/swarm.html?mode=live&session=' + sid);
  await live.wait('document.querySelector("[data-comparison=corroborated]")');
  const actions = reverse ? ['create','approve','acknowledge','feedback','accept'] :
    ['create','approve','acknowledge','feedback','return_for_followup','feedback','accept'];
  const events = [], proofs = [], photos = [];
  for (const [index, action] of actions.entries()) {
    const version = index + 1;
    const external = index > 0 && index % 2 === (reverse ? 0 : 1);
    const note = action === 'return_for_followup' ? '指示灯仍异常，请再次补拍' : '演练核对 ' + version;
    const offset = requests.length;
    const after = index ? (await center.get(session + '/overview')).last_sequence : 0;
    // For v2 onward this conservative bound includes the POST, commit and propagation to both windows.
    let started = performance.now();
    if (external) {
      await center.wait(find('[data-action=' + action + ']'));
      if (action === 'feedback') {
        if (version === 6) assert(await center.js('document.body.innerText.includes("指示灯仍异常，请再次补拍")'));
        await center.click('#capture');
        await center.wait('document.querySelector("#order-action [name=evidence_refs]")?.value.startsWith("EV-")');
      }
      await center.fill('#order-action [name=note]', note);
      await center.click('[data-action=' + action + ']');
      if (!reverse && version === 2) {
        await staleDecision(center, offset, requests);
        await loseResponse(center, path + '/actions');
        await center.click('[data-action=approve]');
      }
      started = performance.now();
      await center.click('#confirm-action');
      if (!reverse && version === 2) await checkLost(center, false);
    } else if (index) {
      await live.wait(button(names[action]));
      if (action === 'feedback') {
        await live.wait(button('任务补拍'));
        await live.js(button('任务补拍') + '.click()');
        await live.wait('document.querySelector("[aria-label=新抓拍证据编号]")?.value.startsWith("EV-")');
      }
      await live.fill('[aria-label=操作说明]', note);
      await live.wait(button(names[action]) + ' && !' + button(names[action]) + '.disabled');
      started = performance.now();
      await live.js(button(names[action]) + '.click()');
    }
    const state = states[action];
    const next = actions[index + 1];
    const ready = Date.now();
    let detail;
    do {
      detail = await center.get(path);
      if (detail.version === version && (next ? detail.allowed_actions.includes(next) : detail.accepted)) break;
      await pause(45);
    } while (Date.now() - ready < 7000);
    if (detail.version !== version) {
      throw Error('No commit at v' + version + ' ' + await center.js('document.body.innerText.slice(0,700)') +
        ' ' + await live.js('document.querySelector(".rw-action-bar")?.innerText'));
    }
    assert.deepEqual([detail.status,detail.version,detail.receipts.length,detail.mission_id,detail.session_id,
      detail.incident_id,detail.order_id,detail.accepted],
      [state,version,index,mid,sid,incident,order,action === 'accept']);
    await center.wait(find('[data-version="' + version + '"][data-state="' + state + '"]'), 5000);
    if (next) {
      await center.wait(find('[data-action=' + next + ']'), 5000);
      await live.wait(button(names[next]), 5000);
    }
    await live.wait('[...document.querySelectorAll(".rw-message summary")].filter(el=>el.textContent.includes(' +
      quote(order) + ')).length===' + version, 5000);
    const synced = Math.ceil(performance.now() - started);
    assert(synced < 5000);
    if (version === 1) {
      await center.click('.facts details > summary');
      await center.wait('document.body.innerText.includes("已有相互印证") && ' +
        'document.body.innerText.includes("事件原图 · " + ' + quote(row.evidence) + ')');
      await center.shot('assessment-' + (reverse ? 'reverse' : 'forward'));
      await center.click('.facts details > summary');
    }
    const native = await center.get(session);
    assert.equal(native.work_order_version, version);
    assert.equal(native.work_order.order_id, order);
    assert.deepEqual(native.work_order.receipts, detail.receipts);
    const raw = await live.js('(' + stream.toString() + ')(...'+quote(['/api/'+session,sid,incident,after,
      Number(detail.committed_sequence)])+')');
    events.push(...raw);
    const committed = raw.at(-1);
    assert.equal(committed.type, index ? 'workorder.updated' : 'workorder.created');
    assert.deepEqual(committed.payload, native.work_order);
    const registrations = raw.filter(e => e.type === 'approval.received');
    assert.equal(registrations.length, index ? 1 : 0);
    let actionID = null, registered = null;
    if (index) {
      const sent = requests.slice(offset);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].path, '/api/' + (external ? path : session) + '/actions');
      const body = sent[0].body;
      const receipt = registrations[0];
      actionID = body.action_id;
      registered = receipt.sequence;
      assert(registered < committed.sequence);
      assert.deepEqual([body.action,body.expected_version,body.work_order_id,body.note], [action,index,order,note]);
      assert.deepEqual([receipt.payload.client_action_id,receipt.payload.action,receipt.payload.update.action],
        [actionID,action,action]);
      assert.deepEqual(receipt.payload.update, detail.receipts.at(-1));
      if (action === 'feedback') {
        const [id] = body.evidence_refs;
        assert(!photos.includes(id));
        photos.push(id);
        assert.deepEqual(receipt.payload.update.evidence_refs, [id]);
        await live.wait(find('.rw-message a[href="/api/evidence/' + id + '/image"]'));
        assert(await live.js('fetch("/api/evidence/' + id + '/image").then(async r=>r.ok && (await r.blob()).size>0)'));
      }
    }
    const notices = await center.get('notifications?order_id=' + order);
    assert.equal(notices.total, version);
    assert.equal(new Set(notices.items.map(n => n.notification_id)).size, version);
    assert.equal(notices.pending_count, next ? 1 : 0);
    assert.equal(notices.items.filter(n => n.version === version && n.status === state).length, 1);
    proofs.push({version, source:external ? 'center' : 'swarm', action, order, sid, incident, actionID,
      registered, committed:committed.sequence, receipts:index, notices:notices.total, synced});
    console.log('Confirmed', version, action, state, synced + 'ms');
    if (!reverse && [1,5,7].includes(version)) await center.shot('center-v' + version);
  }
  await live.wait('document.querySelector(".rw-action-bar").innerText.includes("查看验收报告")');
  const end = await center.get(session + '/overview');
  assert(end.report_id && end.lesson_id && end.status === 'completed' && end.work_order.accepted);
  const tail = await live.js('(' + stream.toString() + ')(...'+quote(['/api/'+session,sid,incident,
    proofs.at(-1).committed,end.last_sequence])+')');
  events.push(...tail);
  for (const type of ['report.created','lesson.pending_review','session.completed']) {
    assert.equal(events.filter(e => e.type === type).length, 1);
  }
  await center.wait('document.body.innerText.includes(' + quote(end.lesson_id) + ')');
  const final = await center.get(path);
  assert.deepEqual([final.report_id,final.lesson_id,final.session_status], [end.report_id,end.lesson_id,'completed']);
  assert(await center.get(session + '/report'));
  const pending = (await center.get('knowledge/lessons')).lessons.filter(l => l.incident_id === incident);
  assert.deepEqual(pending.map(l => [l.work_order_id, l.document_id]), [[order,end.lesson_id]]);
  const mission = await center.get('missions/' + mid);
  const fact = mission.incidents.find(i => i.event_id === incident);
  assert.equal(fact.session_id, sid);
  assert.equal(fact.order.order_id, order);
  assert.equal(fact.order.version, actions.length);
  assert(fact.order.accepted && fact.report.report_id === end.report_id);
  assert.equal(fact.hazard_verification, 'unverified');
  assert.equal(fact.observation_id, row.observation);
  assert.equal(fact.evidence_id, row.evidence);
  assert.deepEqual(mission.evidence.filter(e => e.purpose === 'feedback' && e.attached_to === incident &&
    e.target_id === 'P04-SENSOR' && e.observation_id === row.observation).map(e => e.evidence_id), photos);
  assert.equal(new Set(mission.evidence.map(e => e.sha256)).size, photos.length+1);
  return {proofs, photos, lesson:end.lesson_id, report:end.report_id, hashes:mission.evidence.map(e => e.sha256)};
}

async function ordinaryFeedback(center, origin) {
  const {order, sid, original, supplied} = read('ordinary');
  const path = 'work-orders/' + order;
  const before = await center.get(path);
  assert.equal(before.original_evidence_id, original);
  assert.equal(before.evidence.photos[0].id, supplied);
  assert.notEqual(original, supplied);
  assert.equal(before.mission_id, null);
  await center.win.loadURL(origin + '/#/' + path);
  await center.click('#capture');
  const field = '#order-action [name=evidence_refs]';
  await center.wait(find(field) + '?.value.startsWith("EV-")');
  const photo = await center.js(find(field) + '.value');
  assert(![original,supplied].includes(photo));
  await center.fill('#order-action [name=note]','普通事件反馈');
  await center.click('[data-action=feedback]');
  await center.click('#confirm-action');
  await center.wait(find('[data-version="4"][data-state=awaiting_acceptance]'));
  const session = await center.get('swarm/sessions/' + sid);
  assert.deepEqual(session.work_order.receipts.at(-1).evidence_refs,[photo]);
  save('ordinary-result', {original, supplied, photo, version:session.work_order_version});
}

async function mockOffice(listen, directory) {
  const {listenMock} = await import('../frontend/dev/mock-office.mjs');
  const api = await listenMock();
  const proxy = await listen({backend:'http://127.0.0.1:'+api.address().port,directory,port:0});
  const origin = 'http://127.0.0.1:' + proxy.address().port;
  const center = renderer('mock-office'), live = renderer('mock-office');
  const session = center.win.webContents.session;
  session.webRequest.onBeforeRequest((details, done) => done({cancel:new URL(details.url).origin !== origin}));
  try {
    for (const path of ['/src/main.jsx','/assets/swarm.js','/index.html']) {
      assert.equal((await fetch('http://127.0.0.1:'+api.address().port+path)).status,404);
    }
    await login(center,origin);
    const incident = 'EVT-API-000000000001';
    await center.js('location.hash=' + quote('#/work-orders?incident_id=' + incident));
    await center.wait(find('.locator button'));
    assert.equal((await center.get('swarm/sessions')).length,0);
    await center.click('.locator button');
    await center.click('.locator div button');
    await center.wait(find('.result a[href^="/swarm.html"]'));
    const {locator,total} = await center.get('work-orders?incident_id='+incident);
    assert.equal(total,0);
    assert.equal(locator.state,'waiting_evidence');
    const note = (await center.get('notifications?pending=true')).items[0];
    assert.equal(note.type,'evidence');
    await live.win.loadURL(origin + '/#/notifications/' + note.notification_id);
    await live.click('#dispatch a[href^="/swarm.html"]');
    await live.wait(button('提交补拍证据'));
    assert.equal(live.win.webContents.getURL(),origin + '/swarm.html?mode=live&session=' + locator.session_id);
    const evidence = await live.js('(async()=>{' +
      'const r=await fetch("/api/robots/TRON1-01/capture",{method:"POST",headers:{"X-RoadWatch-Capture":"1"}});' +
      'const {evidence_id:id}=await r.json(); const p=await fetch("/api/evidence/"+id,{method:"PATCH",' +
      'headers:{"Content-Type":"application/json"},body:JSON.stringify({mission_id:"M-04",inspection_point_id:"P04"})});' +
      'if(!p.ok) throw Error("evidence"); return id;})()');
    await live.fill('[aria-label=新抓拍证据编号]',evidence);
    await live.fill('[aria-label=操作说明]','核对点位');
    await live.js(button('提交补拍证据') + '.click()');
    await center.wait(find('[data-action=approve]'),5000);
    await center.fill('#order-action [name=note]','同意演练');
    await center.click('[data-action=approve]');
    await center.click('#confirm-action');
    await live.wait(button('签收'),5000);
    await live.fill('[aria-label=操作说明]','收到');
    await live.js(button('签收') + '.click()');
    await center.wait(find('[data-action=feedback]'),5000);
    const detail = await center.get('work-orders/WO-'+incident);
    const inbox = await center.get('notifications');
    assert.deepEqual([detail.version,detail.session_id,detail.receipts.length,inbox.total,inbox.pending_count],
      [3,locator.session_id,2,4,1]);
    save('mock-office',{order:detail.order_id,session:detail.session_id,version:detail.version,notices:inbox.total});
    console.log('Mock browser passed. Explicit start, evidence reminder, workspace supplement, shared v1-v3.');
  } finally {
    center.win.destroy();
    live.win.destroy();
    proxy.close();
    proxy.closeAllConnections();
    await session.closeAllConnections();
    api.close();
    api.closeAllConnections();
  }
}

async function login(center,origin) {
  await center.win.loadURL(origin + '/auth/login?next=missions');
  const loaded = once(center.win.webContents,'did-finish-load',{signal:AbortSignal.timeout(9000)});
  await center.js("document.querySelector('input').value='roadwatch-mock-only';document.forms[0].submit()");
  await loaded;
  await center.wait(find('#missions:not([hidden]) select option'));
}

async function run() {
  const site = join(temp,'source');
  cpSync(join(root,'docs/external-dashboard'),site,{recursive:true});
  const {build} = await import(pathToFileURL(join(site,'build.mjs')));
  const {listen} = await import(pathToFileURL(join(site,'proxy.mjs')));
  const directory = join(temp,'dist');
  await build(directory);
  const {child,url:backend} = await startPython(['tests/work_orders_fixture.py'],
    {PYTHONPATH:root,RW_WORK_ORDERS_DIR:folder});
  const proxy = await listen({backend, directory, port:0});
  const origin = 'http://127.0.0.1:' + proxy.address().port;
  const center = renderer(), live = renderer();
  const session = center.win.webContents.session;
  const requests = [], violations = [];
  session.webRequest.onBeforeRequest((details, done) => {
    const url = new URL(details.url);
    if (url.origin !== origin) violations.push(url.origin);
    if (details.method === 'POST' && url.pathname.endsWith('/actions')) {
      requests.push({path:url.pathname, body:JSON.parse(details.uploadData[0].bytes.toString())});
    }
    done({cancel:url.origin !== origin});
  });
  const results = [];
  try {
    await login(center, origin);
    const incidents = read('incidents');
    assert.equal(incidents.length, 2);
    for (const key of Object.keys(incidents[0])) assert.notEqual(incidents[0][key],incidents[1][key],key);
    for (const [index,row] of incidents.entries()) {
      results.push(await exercise(row, index === 1, center, live, origin, requests));
    }
    assert.equal(new Set(results.flatMap(r => r.hashes)).size, 5);
    assert.equal(requests.length, 10);
    save('office', await office(center, live, origin, incidents[0], requests));
    await ordinaryFeedback(center,origin);
    assert.deepEqual(violations, []);
    for (const win of [center,live]) assert(win.sandbox.length && win.sandbox.every(Boolean));
  } finally {
    center.win.destroy();
    live.win.destroy();
    proxy.close();
    proxy.closeAllConnections();
    await session.closeAllConnections();
    await stop(child);
  }
  const {before, after, records} = read('authority');
  assert.deepEqual(before, [0,0]);
  assert.deepEqual(before, after);
  assert.equal(records.length, 2);
  for (const [i,record] of records.entries()) {
    const {proofs} = results[i];
    assert.equal(record.version, proofs.length);
    assert.equal(record.order.receipts.length, proofs.length-1);
    assert.deepEqual(record.actions, requests.map(r=>r.body).filter(b=>b.work_order_id === record.order.order_id));
    assert.deepEqual(record.events.filter(e=>e.kind.startsWith('workorder.')).map(e=>e.seq), proofs.map(p=>p.committed));
    assert.deepEqual(record.events.filter(e=>e.kind==='approval.received').map(e=>e.seq), proofs.slice(1).map(p=>p.registered));
  }
  save('verified', {before,after,results});
  console.log('T06 + T07 passed. Both directions, zero device commands or deliveries.');
  await mockOffice(listen, directory);
}

const timer = setTimeout(async () => { await stopAll(); app.exit(1); }, 90000);
app.whenReady().then(run).finally(stopAll).then(() => {
  clearTimeout(timer);
  app.quit();
}, error => {
  console.error(error);
  app.exit(1);
});
