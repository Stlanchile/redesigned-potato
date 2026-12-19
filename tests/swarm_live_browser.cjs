const {app,BrowserWindow} = require('electron');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const {mkdtempSync,rmSync,writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname,'..');
const profile = mkdtempSync(path.join(tmpdir(),'roadwatch-live-'));
app.setPath('userData',profile);
app.on('window-all-closed',()=>{});
app.on('quit',()=>rmSync(profile,{recursive:true,force:true}));
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));

async function run(station=false) {
  const args = ['tests/swarm_live_fixture.py'];
  if (station) args.push('--station-focus');
  const child = spawn(process.env.PYTHON || '.venv/bin/python',args,{
    cwd:root,env:{...process.env,PYTHONPATH:root},stdio:['ignore','pipe','inherit']});
  const stopped = once(child,'exit');
  let win;
  try {
    const lines = createInterface({input:child.stdout});
    const config = JSON.parse(await Promise.race([once(lines,'line').then(([line])=>line),
      stopped.then(()=>{throw Error('Fixture stopped before startup')})]));
    win = new BrowserWindow({width:1360,height:880,webPreferences:{backgroundThrottling:false}});
    const js = code=>win.webContents.executeJavaScript(code,true);
    const wait = async code=>{
      for(let i=0;i<150;i++) {
        if(await js(code)) return;
        await pause(100);
      }
      throw Error('Timed out waiting for '+code+' · '+await js('document.querySelector("[role=alert]")?.textContent'));
    };
    const btn = label=>'[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==='+JSON.stringify(label)+')';
    const click = async label=>{await wait(btn(label)+' && !'+btn(label)+'.disabled'); await js(btn(label)+'.click()');};
    if (station) {
      await win.loadURL(config.url+'/swarm.html?mode=live');
      await click('启动会话');
      await wait('!!document.querySelector("[data-location=P03][data-active=true]")');
      await click('栅格地图');
      await wait('!!document.querySelector(".rw-grid-raster") && !!document.querySelector("[data-asset=P03-DRAIN]")');
      await js('document.querySelector(\'[aria-label="聚焦事件"]\').click()');
      await wait('!!document.querySelector(".rw-map[data-level=tunnel][data-metric=false] [data-location=P03][data-active=true]")');
      console.log('Station event focus from a grid containing only facilities passed.');
      return;
    }
    const enter = (label,value)=>js(`(() => {
      const el=document.querySelector('[aria-label="'+${JSON.stringify(label)}+'"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});
      el.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    const capture = () => js(`(async () => {
          const res=await fetch('/api/robots/TRON1-01/capture',{method:'POST',headers:{'X-RoadWatch-Capture':'1'}});
          const data=await res.json();
          const patch=await fetch('/api/evidence/'+data.evidence_id,{method:'PATCH',
            headers:{'Content-Type':'application/json'},body:JSON.stringify({mission_id:'M-04',inspection_point_id:${JSON.stringify(config.point)}})});
          if(!patch.ok) throw Error('annotation failed');
          return data.evidence_id;
        })()`);
    await win.loadURL(config.url+'/#knowledge');
    await wait("!!document.querySelector('.rag-managed summary')");
    await js("document.querySelector('.rag-managed summary').click()");
    await wait("document.querySelectorAll('.rag-document').length === 2");
    await js("document.querySelector('.rag-document summary').click()");
    await wait("!!document.querySelector('.rag-preview .rag-chunk')");
    assert.match(await js("document.querySelector('.rag-chunk').textContent"), /原文 <b>不可执行<\/b>/);
    assert.equal(await js("document.querySelector('.rag-chunk b')"),null);
    await js("document.querySelector('.rag-history summary').click()");
    assert.match(await js("document.querySelector('.rag-history').textContent"), /ENG-UI@2/);
    for(const width of [1360,390,320]) {
      win.setContentSize(width,840);
      await wait('innerWidth === '+width);
      const widths = await js(`[...document.querySelectorAll('.rag-panel,.rag-document,.rag-preview,.rag-chunk')]
          .map(el => [el.clientWidth,el.scrollWidth,el.getBoundingClientRect().right])`);
      assert(widths.every(([visible,content,right]) => content <= visible+1 && right<=width+1), JSON.stringify(widths));
      if(process.env.KNOWLEDGE_SHOTS) {
        await js("document.querySelector('.rag-managed').scrollIntoView()");
        await pause(220);
        writeFileSync(process.env.KNOWLEDGE_SHOTS+'-review-'+width+'.png',(await win.webContents.capturePage()).toPNG());
      }
    }
    await js("document.querySelectorAll('.rag-document > summary')[1].click()");
    await wait("document.querySelectorAll('.rag-decision textarea').length === 2");
    await js(`(() => {
      document.querySelectorAll('.rag-decision textarea').forEach(el => el.value='已逐段对照演练原文');
      const fetchRequest = window.fetch;
      window.fetch = async (url, init) => {
        const response = await fetchRequest(url, init);
        if (url === '/api/knowledge/documents') {
          window.fetch = fetchRequest;
          await response.clone().json();
          await new Promise(resolve => window.releaseReviewList = resolve);
        }
        return response;
      };
    })()`);
    await click('已核对提取内容，审核通过');
    await wait('!!window.releaseReviewList');
    await js("document.querySelectorAll('.rag-decision .teal')[1].click()");
    const bothApproved = "[...document.querySelectorAll('.rag-document > summary')].filter(el=>el.textContent.includes('待核验')).length === 2";
    await wait(bothApproved);
    await js('window.releaseReviewList()');
    await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))');
    assert(await js(bothApproved));
    await js("document.querySelector('.rag-document summary').click()");
    await wait("!!document.querySelector('.rag-decision textarea')");
    await js("document.querySelector('.rag-decision textarea').value='演练矛盾条款';document.querySelector('.rag-decision input').value='ENG-UI@2'");
    await click('报告冲突');
    await wait("document.querySelector('.rag-document summary')?.textContent.includes('有冲突')");
    win.setContentSize(1360,880);
    await win.loadURL(config.url+'/swarm.html?mode=live');
    assert.equal(await js("document.querySelector('input[type=password]') === null"),true);
    await click('启动会话');
    await wait(btn('提交补拍证据')+' !== undefined');
    const photoStatus = `document.querySelector('[data-tool="photo.request"]')?.textContent`;
    await wait(photoStatus + "?.includes('等待人工补证')");
    await enter('操作说明','演练补拍');
    await enter('新抓拍证据编号',await capture());
    await click('提交补拍证据');
    await wait(photoStatus + "?.includes('已提交新抓拍')");
    // The session snapshot can enable approval before SSE delivers the draft work order.
    const draftReady = btn('审批')+' !== undefined && '+
      `[...document.querySelectorAll('.rw-message-item details > summary')].some(el=>el.textContent.endsWith(' · 待审批'))`;
    await wait(draftReady);
    const count = await js("document.querySelectorAll('.rw-message-item').length");
    assert(count>3);
    await wait("document.querySelector('.rw-map-inspector')?.textContent.includes("+JSON.stringify(config.incident)+")");
    const calls = () => js('[...document.querySelectorAll("[data-call]")].map(el=>el.dataset.call)');
    const seen = await calls();
    assert.equal(seen.length, 7);
    assert.equal(new Set(seen).size, seen.length);
    assert(await js(`!!document.querySelector('[data-tool="incident.history"][data-outcome=empty]')`));
    assert.match(await js(`document.querySelector('[data-tool="knowledge.search"]').textContent`), /版本/);
    const sensor = 'document.querySelector(\'[data-tool="sensor.electricity"]\')';
    assert.match(await js(sensor + ".querySelector('summary').textContent"),/电气.*成功.*有效期内/);
    assert.match(await js(sensor + '.textContent'), /1200 mA.*1.2 A/);
    assert.match(await js(sensor + '.textContent'), /合成.*±0.02/);
    assert.equal(await js("document.querySelectorAll('a[href*=\"SN-\"]').length"),0);
    await js(`document.querySelector('.rw-message [data-sensor-ref="SN-A1"]').click()`);
    await wait("document.activeElement.id.endsWith('-SN-A1') && document.querySelector('.rw-sensor details').open");
    assert(await js("!!document.querySelector('.rw-sensor-trend svg') && !!document.querySelector('[data-comparison=transition]')"));
    await wait(`!!document.querySelector('[data-sensor-asset="P04-CAB"]')`);
    if (process.env.SWARM_SENSOR_SCREENSHOT) {
      await js("document.querySelector('.rw-sensor').scrollIntoView({block:'start'})");
      await pause(350);
      writeFileSync(process.env.SWARM_SENSOR_SCREENSHOT,(await win.webContents.capturePage()).toPNG());
    }
    const citation = "document.querySelector('.rw-citation')";
    await wait(citation+"?.textContent.includes('SHA-256')");
    await js(citation+".open=true");
    const snapshot = await js(citation+".textContent");
    assert.match(snapshot, /演练资料/);
    assert.match(snapshot, /匹配/);
    assert(await js("document.querySelectorAll('.rw-citation').length >= 3"));
    for (const width of [1360,390,320]) {
      win.setContentSize(width,840);
      await wait('innerWidth === '+width);
      await js(`document.querySelector('.rw-message [data-sensor-ref="SN-A1"]').click()`);
      await js(citation+".scrollIntoView({block:'center'})");
      await pause(320);
      if(process.env.KNOWLEDGE_SHOTS) writeFileSync(process.env.KNOWLEDGE_SHOTS+'-citation-'+width+'.png',
        (await win.webContents.capturePage()).toPNG());
      const widths = await js(`[document.documentElement, ...document.querySelectorAll('.rw-thread,.rw-sensor,.rw-action-bar,.rw-citation')]
        .map(el => [el.clientWidth,el.scrollWidth])`);
      assert(widths.every(([visible,content]) => content <= visible+1), JSON.stringify(widths));
    }
    win.setContentSize(1360,880);
    await js(`document.querySelector('[data-sensor-asset="P04-CAB"]').click()`);
    await wait(`!!document.querySelector('[data-asset="P04-CAB"][data-active=true]')`);
    await click('示意图');
    await js(`document.querySelector('[data-tool="spatial.snapshot"] summary').click()`);
    await wait(`!!document.querySelector('[data-focus-asset="P04-CAB"]')`);
    await js(`document.querySelector('[data-focus-asset="P04-CAB"]').click()`);
    await wait(`!!document.querySelector('[data-asset="P04-CAB"][data-active=true]')`);
    assert.match(await js("document.querySelector('.rw-metric-track').textContent"),/模拟记录.*历史/);
    await js('document.querySelector(".rw-map-close").click()');
    await js(`document.querySelector('[data-metric-evidence="${config.evidence}"]').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
    await wait(`document.querySelector('.rw-camera[data-mode=evidence] .rw-stack-image')?.naturalWidth > 0`);
    assert.equal(await js("document.querySelector('.rw-metric-track output').textContent"), '12.0 s');
    assert.equal(await js("document.querySelector('[data-robot-cell]').dataset.robotCell"), '72,36');
    await js(`document.querySelector('[aria-label="播放轨迹"]').click()`);
    await pause(350);
    await js(`document.querySelector('[aria-label="暂停轨迹"]').click()`);
    assert(await js(btn('审批')+' !== undefined'));
    await click('示意图');

    await wait('!document.querySelector(".rw-map-inspector")');
    await js(`document.querySelector('[data-tool="evidence.load"] summary').click();
      document.querySelector('[data-photo]').click()`);
    await wait(`document.querySelector('.rw-camera[data-mode=evidence] .rw-stack-image')?.naturalWidth > 0`);
    await wait("document.querySelector('.rw-map-inspector')?.textContent.includes("+JSON.stringify(config.incident)+")");
    await win.loadURL(await js('location.href'));
    await wait(draftReady+' && document.querySelectorAll(".rw-message-item").length === '+count);
    assert.deepEqual(await calls(), seen);
    assert.equal(await js(citation+'.textContent'),snapshot);
    for (const action of ['审批','签收','提交现场回执','确认验收']) {
      await wait(btn(action)+' !== undefined');
      await enter('操作说明','演练操作 · '+action);
      if(action==='提交现场回执'){
        const evidence = await capture();
        await enter('新抓拍证据编号',evidence);
      }
      await click(action);
    }
    await wait("document.querySelector('.rw-live').textContent.includes('会话结束') && !!document.querySelector('.rw-thread pre')");
    assert.match(await js("document.querySelector('.rw-thread pre').textContent"),/演练操作/);
    assert.match(await js("document.querySelector('.rw-thread pre').textContent"),/传感观测.*[\s\S]*SN-A1/);
    assert.equal(await js("document.querySelector('.rw-thread pre').parentElement.querySelector('.rw-citation').textContent"),snapshot);
    if(process.env.SWARM_LIVE_SCREENSHOT) writeFileSync(process.env.SWARM_LIVE_SCREENSHOT,(await win.webContents.capturePage()).toPNG());
    await js(`document.querySelector('[data-tool="spatial.snapshot"] summary').click();
      document.querySelector('[data-focus-asset="P04-CAB"]').click()`);
    await wait('!!document.querySelector(".rw-grid-raster")');
    await js(`(() => {
      const history = document.querySelector('[aria-label="历史会话"]');
      history.value = '';
      history.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await wait('!document.querySelector(".rw-grid-raster, .rw-map-mode, [data-focus-asset], .rw-metric-track")');
    await wait('!document.querySelector(".rw-sensor, [data-sensor-ref]")');
    await js(`(() => {
      const history = document.querySelector('[aria-label="历史会话"]');
      history.value = ${JSON.stringify(config.review)};
      history.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await wait('!!document.querySelector(".rw-sensor[data-outcome=conflict]")');
    await wait(btn('登记复核结论')+' !== undefined');
    assert.match(await js(`document.querySelector('[data-tool="incident.history"][data-outcome=failed]').textContent`), /service_error/);
    assert.doesNotMatch(await js('document.body.textContent'), /private diagnostic/);
    assert.equal(await js(btn('审批')+' === undefined'),true);
    const before = await js("document.querySelector('.rw-map-inspector')?.textContent");
    await js("document.querySelector('.rw-sensor[data-outcome=empty] summary').click()");
    assert.equal(await js("document.querySelector('.rw-sensor[data-outcome=empty] button')"),null);
    assert.equal(await js("document.querySelector('.rw-map-inspector')?.textContent"),before);
    await js("document.querySelector('.rw-sensor[data-outcome=conflict] summary').click()");
    assert.equal(await js("document.querySelectorAll('[data-comparison=conflict] button').length"),2);
    assert.equal(await js("document.querySelectorAll('.rw-sensor-trend').length"),0);
    console.log('Live SSE, sensors, narrow layouts, map, review, approval, Mock feedback and report passed.');
  } finally {
    win?.close();
    if(child.exitCode===null) child.kill();
    await stopped;
  }
}
app.whenReady().then(()=>run()).then(()=>run(true)).then(()=>app.quit(),err=>{console.error(err);app.exit(1)});
