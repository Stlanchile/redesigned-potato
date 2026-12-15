// One consumer journey, first with Node alone, then through the authenticated development proxy.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {mkdtempSync, rmSync} = require('node:fs');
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

async function run(mock) {
  const child = spawn('node', ['frontend/dev/fixture.mjs', ...(mock ? ['--mock'] : [])], {
    cwd:root, stdio:['ignore','pipe','inherit'],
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
      const loaded = once(web,'did-finish-load');
      await js("document.querySelector('input').value='roadwatch-mock-only';document.forms[0].submit()");
      await loaded;
      assert.equal(web.getURL(),url+'/swarm.html?mode=live');
    }
    await win.loadURL(url+'/?dev=1#knowledge');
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
    assert(sandboxChecks.length > 0 && sandboxChecks.every(value => value === true),
      'Expected a sandboxed Electron renderer');
    console.log('Electron renderer sandbox verified');
    assert.deepEqual(failures,[]);
    console.log((mock?'Node-only mock':'Python session proxy')+' dashboard, Live, map, capture, approvals and narrow layouts passed');
  } finally {
    win?.destroy();
    child.kill();
    await stopped;
  }
}

app.whenReady().then(async()=>{
  await run(true);
  if(!process.argv.includes('--mock-only')) await run(false);
  app.quit();
}).catch(error=>{ console.error(error); app.exit(1); });
