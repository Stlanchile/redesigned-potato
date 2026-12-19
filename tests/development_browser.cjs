// One consumer journey, first with Node alone, then through the authenticated development proxy.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {mkdtempSync, readFileSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {createInterface} = require('node:readline');
const {setTimeout: pause} = require('node:timers/promises');
const {app, BrowserWindow} = require('electron');
const {root} = require('./browser_support.cjs');

const profile = mkdtempSync(path.join(tmpdir(), 'roadwatch-development-'));
app.setPath('userData', profile);
app.on('window-all-closed', () => {});
app.on('quit', () => rmSync(profile, {recursive:true, force:true}));

// Execute the two copyable modules unchanged except for resolving the sibling
// import in memory. Keep Vite's file allowlist and the renderer sandbox intact.
const moduleUrl = text => 'data:text/javascript;base64,'+Buffer.from(text).toString('base64');
const example = name => readFileSync(path.join(root,'docs',name+'.mjs'),'utf8');
const consumer = moduleUrl(example('api-actions-example').replace("'./agent-team-example.mjs'",
  JSON.stringify(moduleUrl(example('agent-team-example')))));

async function independentActions(module) {
  const {actionClient,parseError} = await import(module);
  const ids = new Set();
  async function request(path,init) {
    const response = await fetch(path,init);
    const id = response.headers.get('X-Request-ID');
    if (!/^[0-9a-f]{32}$/.test(id) || ids.has(id)) throw Error('Invalid or repeated request ID');
    ids.add(id);
    if (!response.ok) {
      // Let the example handle a real temporary snapshot failure, including its retry limit.
      if ((init?.method??'GET')==='GET' && path.endsWith('/overview') && response.status===503 &&
          parseError(response).recovery==='RETRY_LATER') return response;
      throw Error('Unexpected action response status');
    }
    if (response.headers.has('X-RoadWatch-Error-Code') || response.headers.has('X-RoadWatch-Recovery')) {
      throw Error('Unexpected action response headers');
    }
    return response;
  }
  const post = async (path,data,method='POST') => (await request(path,{method,
    headers:{'Content-Type':'application/json'},body:JSON.stringify(data)})).json();
  const capture = async () => (await (await request('/api/robots/TRON1-01/capture',
    {method:'POST',headers:{'X-RoadWatch-Capture':'1'}})).json()).evidence_id;
  // The Python model checks the original's timestamp and sensor binding.
  const {events:[event]} = await (await request('/api/events')).json();
  const location = {mission_id:event.mission_id,inspection_point_id:event.location};
  const {session_id:sid} = await post('/api/swarm/sessions',{incident_id:event.id});
  let writes = 0;
  const client = actionClient(async (path,init)=>{
    const response = await request(path,init);
    if (init.method==='POST' && ++writes===1) {
      await response.arrayBuffer();
      throw Error('Simulated loss in browser consumer');
    }
    return response;
  });
  async function waitFor(action) {
    for (let i=0;i<150;i++) {
      const decision = await client.inspectAction(sid);
      if (decision?.pending_action.actions.includes(action)) return decision;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw Error('Missing browser decision '+action);
  }
  const photo = await waitFor('supply_photo');
  const ref = await capture();
  await post('/api/evidence/'+ref,location,'PATCH');
  const lost = await client.submitAction(photo,{action:'supply_photo',note:'演练补拍',evidence_refs:[ref]});
  const proof = await client.checkAction(lost.submission);
  const first = await waitFor('approve');
  const old = await waitFor('approve');
  const approved = await client.submitAction(first,{action:'approve',note:'演练审批'});
  await waitFor('acknowledge');
  const stale = await client.submitAction(old,{action:'approve',note:'旧决定'});
  return [lost.state,proof.state,approved.state,stale.state,writes];
}

async function run(mock, independent = false) {
  const child = spawn('node', ['frontend/dev/fixture.mjs', ...(mock ? ['--mock'] : [])], {
    cwd:root, stdio:['ignore','pipe','inherit','ipc'],
    env:{PATH:process.env.PATH, HOME:profile, PYTHON:mock ? '/unavailable/python' : process.env.PYTHON},
  });
  const stopped = once(child,'exit');
  let win;
  try {
    const lines = createInterface({input:child.stdout});
    const [url] = await Promise.race([once(lines,'line'), stopped.then(()=>{throw Error('Fixture failed');})]);
    const failures = [];
    win = new BrowserWindow({width:1360,height:880,useContentSize:true,
      webPreferences:{partition:mock?'mock':'session',backgroundThrottling:false,
        preload:path.join(__dirname, 'sandbox_preload.cjs')}});
    const web = win.webContents;
    const sandboxChecks = [];
    web.on('ipc-message', (_event, channel, enabled) => {
      if(channel === 'roadwatch-sandbox') sandboxChecks.push(enabled);
    });
    web.session.webRequest.onBeforeRequest(({url:target}, done) => {
      const parsed = new URL(target);
      const blocked = ['http:','https:','ws:','wss:'].includes(parsed.protocol) && parsed.host!==new URL(url).host;
      if(blocked) failures.push('Unexpected destination '+parsed.origin);
      done({cancel:blocked});
    });
    web.on('console-message',event=>{
      if(event.level==='error' && !event.message.includes('ERR_ABORTED')) failures.push(event.message);
    });
    const js = source => web.executeJavaScript(source,true);
    async function wait(source) {
      for(let n=0;n<160;n++) {
        if(await js('Boolean('+source+')')) return;
        await pause(80);
      }
      throw Error('Timeout '+source+' '+await js('document.body.innerText.slice(-350)')+' '+failures.join(' '));
    }
    const button = name => '[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==='+JSON.stringify(name)+'&&!b.disabled)';
    async function click(name) {
      await wait(button(name));
      await js(button(name)+'.click()');
    }
    const enter = (name,value) => js(`(() => {
      const input = document.querySelector('[aria-label="'+${JSON.stringify(name)}+'"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});
      input.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    if(!mock) {
      await win.loadURL(url+'/auth/login');
      const loaded = once(web,'did-finish-load',{signal:AbortSignal.timeout(20000)});
      await js("document.querySelector('input').value='roadwatch-mock-only';document.forms[0].submit()");
      await loaded;
      assert.equal(web.getURL(),url+'/swarm.html?mode=live');
    }
    if (independent) {
      await win.loadURL(url+'/index.html#tunnel');
      const actions = await js('('+independentActions.toString()+')('+JSON.stringify(consumer)+')');
      assert.deepEqual(actions,['check_result','registered','registered','stale',2]);
      assert(sandboxChecks.length>0 && sandboxChecks.every(value=>value===true));
      assert.deepEqual(failures,[]);
      console.log('Independent browser actions passed in sandbox',mock?'Node':'Python');
      return;
    }
    await win.loadURL(url+'/?dev=1#knowledge');
    const status = await js("fetch('/api/runtime/status',{credentials:'same-origin',cache:'no-store'}).then(r=>r.json())");
    assert.equal(status.readiness.ready, true);
    assert.equal(status.components.model.reason_code, 'MOCK_MODEL');
    await wait("document.querySelector('.rag-managed summary')");
    await js("document.querySelector('.rag-managed summary').click()");
    await wait("document.querySelector('.rag-document summary')");
    await js("document.querySelector('.rag-document summary').click()");
    await wait("document.querySelector('.rag-preview .rag-chunk')");
    assert.equal(await js("!!document.getElementById('rw-simulation')"),mock);
    await win.loadURL(url+'/index.html#tunnel');
    await wait("document.querySelector('.topbar')");
    assert(await js("fetch('/assets/demo-evidence/spatial-grate.jpg').then(r=>r.ok && r.headers.get('content-type')==='image/jpeg')"));
    await win.loadURL(url+'/swarm.html?mode=live');
    await click('启动会话');
    await wait("document.querySelector('[data-tool=\"photo.request\"]')");
    assert.equal(await js("!!document.getElementById('rw-simulation')"),mock);
    if(mock && process.env.RW_DEVICE_SHOTS) require('node:fs').writeFileSync(
      path.join(process.env.RW_DEVICE_SHOTS,'01-live.png'),(await web.capturePage()).toPNG());
    await click('设备操作');
    const selectedIncident=await js(`(async()=>{
      const id=new URL(location.href).searchParams.get('session');
      return (await (await fetch('/api/swarm/sessions/'+id)).json()).incident_id;
    })()`);
    await wait('document.querySelector(".dw")?.innerText.includes('+JSON.stringify(selectedIncident)+')');
    await wait('document.querySelector(".dw")?.innerText.includes("仅支持 P04-SENSOR")');
    await js('document.querySelector(".dw [aria-label=关闭设备操作]").click()');
    for(const label of ['提交补拍证据','审批','签收','提交现场回执','确认验收']) {
      await wait('[...document.querySelectorAll(".rw-action-controls button")].some(b=>b.textContent.trim()==='+JSON.stringify(label)+')');
      if(label==='审批') {
        await wait("document.querySelector('.rw-citation') && document.querySelector('.rw-sensor')");
        await wait("document.querySelector('[data-focus-asset=P04-CAB]')");
        await js("document.querySelector('[data-focus-asset=P04-CAB]').click()");
        await wait("document.querySelector('.rw-grid-raster')");
        await click('示意图');
        for(const width of [1360,390,320,1360]) {
          win.setContentSize(width,840);
          await wait('innerWidth==='+width);
          await wait("document.querySelector('.rw-workspace').getBoundingClientRect().right<=innerWidth+1");
        }
      }
      await enter('操作说明','合成演练核对');
      if(label.startsWith('提交')) {
        const id = await js(`(async()=>{
          const event=(await (await fetch('/api/events')).json()).events[0];
          const photo=await (await fetch('/api/robots/TRON1-01/capture',{method:'POST',headers:{'X-RoadWatch-Capture':'1'}})).json();
          const result=await fetch(photo.image_url.replace('/image',''),{method:'PATCH',
            headers:{'Content-Type':'application/json'},body:JSON.stringify({mission_id:event.mission_id,inspection_point_id:event.location})});
          if(!result.ok) throw Error('Capture annotation failed');
          return photo.evidence_id;
        })()`);
        await enter('新抓拍证据编号',id);
      }
      await click(label);
    }
    await click('查看验收报告');
    await wait("document.querySelector('.rw-message details[open] pre')?.textContent.length");
    const outcome = await js(`(async () => {
      const {devices} = await import('/src/devices.js');
      const {incident_id,devices:[device]} = await devices.discover();
      const proposal = await devices.propose({action_id:'browser-create',incident_id,device_id:device.device_id,
        expected_revision:device.revision,capability:'set_indicator',parameters:{indicator:'green'}});
      const id = proposal.operation_id;
      const next = after => new Promise((resolve,reject) => {
        const timer = setTimeout(()=>{close();reject(Error('device stream timeout'))},5000);
        const close = devices.subscribe(id,event=>{close();clearTimeout(timer);resolve(event.state)},after);
      });
      const first = await next(0);
      const live = new Promise((resolve,reject) => {
        const states = [];
        const timer = setTimeout(()=>{close();reject(Error('device progression timeout'))},5000);
        const close = devices.subscribe(id,event=>{
          states.push(event.state);
          if (event.state==='verified') {close();clearTimeout(timer);resolve(states)}
        },1,reject);
      });
      let revision = proposal.revision;
      for (const action of ['submit','authorize','dispatch']) {
        revision = (await devices.act(id,{action,action_id:'browser-'+action,expected_revision:revision})).revision;
      }
      const second = await next(1);
      const detail = await devices.get(id);
      const history = await devices.history({incident_id,limit:1});
      const mismatch = await devices.propose({action_id:'browser-mismatch',incident_id,device_id:'sim-mismatch',
        expected_revision:1,capability:'set_indicator',parameters:{indicator:'amber'}});
      const other = mismatch.operation_id;
      for (const [i,action] of ['submit','authorize','dispatch'].entries()) {
        await devices.act(other,{action,action_id:'other-'+action,expected_revision:i+1});
      }
      const before = await devices.get(other);
      const row = await devices.review(other,{action_id:'browser-review',command_id:before.command.command_id,
        expected_revision:before.revision,opinion:'consistent',note:'人工意见'});
      const after = await devices.get(other);
      return [first,second,detail.state,history.operations[0].operation_id===id,await live,
        detail.verification_summary.reason_code,before.review_status,after.review_status,
        after.verification_summary.reason_code,after.reviews[0].review_id===row.review_id,
        after.revision===before.revision];
    })()`);
    assert.deepEqual(outcome,['proposed','pending_authorization','verified',true,
      ['pending_authorization','authorized','dispatched','acknowledged','readback_received','verified'],'match','pending','recorded','mismatch',true,true]);
    const ids = await js("[...document.querySelectorAll('.rw-message-item')].map(el=>el.id)");
    assert(ids.length>3);
    assert.equal(new Set(ids).size,ids.length);
    await win.loadURL(url+'/index.html#tunnel');
    const field = selector => 'document.querySelector('+JSON.stringify('[data-missions] '+selector)+')';
    async function press(selector) {
      const control = field(selector);
      await wait(control+' && !'+control+'.closest("[inert]") && !'+control+'.disabled');
      await js(control+'.click()');
    }
    const fill = (selector,value) => js(field(selector)+'.value='+JSON.stringify(value));
    await press('[data-im=new]');
    await fill('[name=title]','合成异常分类核对');
    await press('[name=target][value="P04-SENSOR"]');
    await press('[data-im-form=plan] [type=submit]');
    await press('[data-im=activate]');
    await wait(field('[name=category]')+'?.options.length===14');
    const codes = await js('[...'+field('[name=category]')+'.options].slice(8,-1).map(o=>o.value)');
    const labels = ['环境异常','设备温度异常','电气异常','仪表读数异常','机柜指示灯异常'];
    assert.equal(codes.length,labels.length);
    for (const [i,code] of codes.entries()) {
      await fill('[name=category]',code);
      await fill('[name=note]','合成观察 '+i);
      await press('[data-im=capture]');
      await wait(field('.im-photos img')+'?.naturalWidth');
      await press('[data-im-form=observe] [type=submit]');
      await press('[data-im-form=report] [type=submit]');
      await wait('document.querySelectorAll("[data-launch]").length==='+ (i+1));
    }
    await win.loadURL(web.getURL());
    await wait('document.querySelectorAll("[data-launch]").length===5');
    const observations = await js('[...document.querySelectorAll("[data-missions] details b")].map(b=>b.textContent)');
    for (const label of labels) assert(observations.some(text=>text.includes(label)),label);
    await press('[data-history] summary');
    await wait(field('.im-history')+'?.innerText.includes("未达到重复条件")');
    for (const width of [1360,390,320]) {
      win.setContentSize(width,840);
      await wait('innerWidth==='+width);
      assert(await js('document.querySelector(".inspection-missions").scrollWidth<=innerWidth+1'));
    }
    win.setContentSize(1360,880);
    const panel = 'document.querySelector(".dw")';
    const shown = text=>wait(panel+'?.innerText.includes('+JSON.stringify(text)+')');
    const state = value=>wait('document.querySelector(".dw [data-state]")?.dataset.state==='+JSON.stringify(value));
    const shot = async name=>{
      if (!mock || !process.env.RW_DEVICE_SHOTS) return;
      await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
      require('node:fs').writeFileSync(path.join(process.env.RW_DEVICE_SHOTS,name+'.png'),(await web.capturePage()).toPNG());
    };
    const link = field('[data-device]');
    const missionPath = await js('"/api/missions/"+new URL('+link+'.href).searchParams.get("mission")');
    const missionFacts = ()=>js('(async()=>{const m=await(await fetch('+JSON.stringify(missionPath)+')).json();return [m.revision,m.coverage,m.incidents.map(i=>[i.session_id,i.order])]})()');
    const beforeDevices = await missionFacts();
    const event = await js('new URL('+link+'.href).searchParams.get("deviceEvent")');
    await press('[data-device]');
    await shown(event);
    await wait('document.querySelector(".dw img")?.naturalWidth');
    assert(await js('getComputedStyle(document.querySelector(".dw img")).objectFit==="contain"'));
    assert(await js(panel+'.scrollWidth<='+panel+'.clientWidth'));
    await shot('02-evidence');
    const choose = async name=>{
      const choice = '[...document.querySelectorAll(".dw-choice")].find(b=>b.innerText.includes("'+name+'"))';
      await wait(choice+' && !'+choice+'.disabled');
      await js(choice+'.click()');
      await shown('状态已同步');
    };
    async function propose(name) {
      await choose(name);
      await click('琥珀色');
      if(name==='sim-success' && !await js('window.deviceWrites')) await shot('03-proposal');
      await click('创建提案');
      await state('proposed');
      await click('提交授权');
      await state('pending_authorization');
    }
    async function dispatch(name,result) {
      await propose(name);
      await click('授权');
      await state('authorized');
      await click('核对下发');
      if(name==='sim-success') await shot('04-dispatch');
      await click('确认下发');
      await state(result);
    }
    await dispatch('sim-success','verified');
    await shown('核验通过');
    await shot('05-verified');
    const reload = async()=>{
      const loaded = once(web,'did-finish-load',{signal:AbortSignal.timeout(20000)});
      web.reload();
      await loaded;
    };
    const operation = await js('history.state.deviceWorkspace.operation');
    await reload();
    await state('verified');
    assert.equal(await js('history.state.deviceWorkspace.operation'),operation);
    await wait('document.querySelector(".dw img")?.naturalWidth');
    await dispatch('sim-mismatch','verification_failed');
    await shown('目标为琥珀色，实际回读为绿色');
    await shot('06-mismatch');
    await click('追加人工核查');
    await js('document.querySelector(".dw [value=inconsistent]").click()');
    await js(`(() => {
      const input = document.querySelector('.dw textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'目标与回读不符 <b>待复核</b> 🟢');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await js(`(()=>{
      const original = window.fetch;
      window.reviewWrites = [];
      window.fetch = async (url,opts)=>{
        const response = await original(url,opts);
        if (String(url).endsWith('/reviews')) {
          reviewWrites.push(opts.body);
          if(reviewWrites.length===1) throw TypeError('lost response');
        }
        return response;
      };
    })()`);
    await click('提交核查');
    await shown('请求结果待确认');
    await click('使用原编号确认同一核查');
    await shown('核查已追加');
    assert(await js('reviewWrites.length===2 && reviewWrites[0]===reviewWrites[1]'));
    await shown('人工核查记录 · 1');
    await reload();
    await shown('<b>待复核</b>');
    await state('verification_failed');
    await shot('07-review');
    for(const width of [390,320]) {
      win.setContentSize(width,840);
      await wait('innerWidth==='+width);
      assert(await js(panel+'.scrollWidth<=innerWidth+1'));
      await js('document.querySelector(".dw-main").scrollIntoView()');
      await shot(width===390?'10-mobile':'11-narrow');
    }
    win.setContentSize(1360,880);
    await dispatch('sim-refusal','failed');
    await shown('设备明确拒绝');
    await dispatch('sim-ambiguous','unknown');
    await shown('已锁定');
    await shot('08-hold');
    await choose('sim-unavailable');
    await shown('设备不可用');
    await propose('sim-success');
    await click('拒绝');
    await state('rejected');
    await propose('sim-success');
    await click('授权');
    await click('撤销授权');
    await state('revoked');
    // Faults apply after the server has committed, with the real client and UI still in use.
    await js(`(()=>{
      const original = window.fetch;
      window.deviceWrites=[];
      window.fetch = async (url,opts)=>{
        const response = await original(url,opts);
        if (opts?.method==='POST' && String(url).startsWith('/api/device-operations')) {
          const body = JSON.parse(opts.body);
          window.deviceWrites.push(body);
          if (window.dropNext) {window.dropNext=false; throw TypeError('lost response');}
        }
        return response;
      };
      const Source = window.EventSource;
      window.EventSource = class extends Source {
        constructor(url) {
          super(url);
          if(url.includes('device-operations')) window.deviceStream=this;
        }
      };
    })()`);
    await choose('sim-success');
    await click('绿色');
    await js('window.dropNext=true; {const b='+button('创建提案')+'; b.click(); b.click()}');
    await state('proposed');
    assert.equal(await js('deviceWrites.length'),1);
    await js('deviceStream.onerror()');
    await shown('连接中断');
    await shot('09-disconnect');
    await click('刷新');
    await shown('状态已同步');
    await js('deviceStream.onmessage({data:"{"})');
    await shown('连接中断');
    await click('刷新');
    await shown('状态已同步');
    await js('deviceStream.onmessage({data:JSON.stringify({operation_id:history.state.deviceWorkspace.operation,sequence:3})})');
    await shown('连接中断');
    await shown('状态已同步');
    await click('提交授权');
    await click('授权');
    await click('核对下发');
    await click('刷新');
    await shown('状态已同步');
    assert(!await js(button('确认下发')));
    await click('核对下发');
    await js('window.dropNext=true; {const b='+button('确认下发')+'; b.click(); b.click()}');
    await state('verified');
    await shown('已按原动作编号确认记录');
    assert.equal(await js('deviceWrites.filter(b=>b.action==="dispatch").length'),1);
    assert.equal(await js('document.querySelectorAll(".dw-audit details:first-child .dw-entry").length'),7);
    await propose('sim-success');
    // Competing seat wins before the local POST reaches the service.
    await js(`(async()=>{
      const stream = deviceStream;
      stream.close();
      const id = history.state.deviceWorkspace.operation;
      const response = await fetch('/api/device-operations/'+id+'/actions',{method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'reject',action_id:crypto.randomUUID(),expected_revision:2})});
      if(!response.ok) throw Error('competing seat failed');
    })()`);
    await click('授权');
    await state('rejected');
    await shown('请核对刷新后的状态');
    await propose('sim-success');
    await js('window.lastDeviceStream=deviceStream');

    await js('document.querySelector(".dw [aria-label=关闭设备操作]").click()');
    await wait('!document.querySelector(".dw")');
    await wait('document.activeElement.textContent==="设备操作"');
    assert(await js('lastDeviceStream.readyState===EventSource.CLOSED'));
    assert.deepEqual(await missionFacts(),beforeDevices);
    if (mock) {
      // Simulate a page locator from a previous Node process with colliding IDs.
      await click('设备操作');
      await shown('状态已同步');
      await choose('sim-success');
      await click('关灯');
      await click('创建提案');
      await state('proposed');
      await js('history.replaceState({...history.state,deviceWorkspace:{...history.state.deviceWorkspace,first:"previous-instance"}},"")');
      await reload();
      await shown('模拟记录可能已清空');
      assert(!await js(button('提交授权')));
    }
    await win.loadURL(url+'/swarm.html?mode=live');
    await wait(button('设备操作'));
    await js(`(()=>{
      const original=window.fetch;
      window.fault='disabled';
      window.fetch=async (url,opts)=>{
        if(url==='/api/devices') {
          if(window.fault==='disabled') return Response.json({code:'simulation_disabled'},{status:404});
          if(window.fault==='auth') return Response.json({code:'unauthorized'},{status:403});
          if(window.fault==='slow') {
            window.fault=null;
            const result=await original(url,{...opts,signal:undefined});
            await new Promise(resolve=>{window.releaseRegistry=resolve});
            return result;
          }
        }
        return original(url,opts);
      };
    })()`);
    await click('设备操作');
    await shown('模拟服务未启用');
    await js('window.fault="auth"');
    await click('刷新');
    await shown('重新登录');
    await js('window.fault=null');
    await click('刷新');
    await shown('请选择已上报事件');
    const selectEvent = index=>js(`(()=>{
      const list=document.querySelector('.dw [aria-label=选择已上报事件]');
      list.selectedIndex=${index};
      list.dispatchEvent(new Event('change',{bubbles:true}));
      return list.value;
    })()`);
    const firstId = await selectEvent(1);
    await shown(firstId);
    await js('window.fault="slow"');
    await click('刷新');
    await wait('window.releaseRegistry');
    const nextId = await selectEvent(2);
    assert(nextId && nextId!==firstId);
    await shown(nextId);
    await js('releaseRegistry()');
    await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
    assert.equal(await js('document.querySelector(".dw [aria-label=选择已上报事件]").value'),nextId);
    web.sendInputEvent({type:'keyDown',keyCode:'Escape'});
    await wait('!document.querySelector(".dw")');
    console.log('Device UI passed',mock?'Node':'Python');
    assert(sandboxChecks.length > 0 && sandboxChecks.every(value => value === true),
      'Expected a sandboxed Electron renderer');
    console.log('Electron renderer sandbox verified');
    assert.deepEqual(failures,[]);
    console.log((mock?'Node-only mock':'Python session proxy')+' dashboard, Live, map, capture, approvals and narrow layouts passed');
  } finally {
    win?.destroy();
    if (child.connected) child.disconnect();
    await stopped;
  }
}

app.whenReady().then(async()=>{
  for (const mock of process.argv.includes('--mock-only') ? [true] : [true,false]) {
    await run(mock,true);
    await run(mock);
  }
  app.quit();
}).catch(error=>{ console.error(error); app.exit(1); });
