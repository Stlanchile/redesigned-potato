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

async function run() {
  const child = spawn(process.env.PYTHON || '.venv/bin/python',['tests/swarm_live_fixture.py'],{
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
    const enter = (label,value)=>js(`(() => {
      const el=document.querySelector('[aria-label="'+${JSON.stringify(label)}+'"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});
      el.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await win.loadURL(config.url+'/swarm.html?mode=live');
    assert.equal(await js("document.querySelector('input[type=password]') === null"),true);
    await click('启动会话');
    await wait(btn('审批')+' !== undefined');
    const count = await js("document.querySelectorAll('.rw-message-item').length");
    assert(count>3);
    await wait("document.querySelector('.rw-map-inspector')?.textContent.includes("+JSON.stringify(config.incident)+")");
    await win.loadURL(await js('location.href'));
    await wait(btn('审批')+' !== undefined && document.querySelectorAll(".rw-message-item").length === '+count);
    for (const action of ['审批','签收','提交现场回执','确认验收']) {
      await wait(btn(action)+' !== undefined');
      await enter('操作说明','演练操作 · '+action);
      if(action==='提交现场回执'){
        const evidence = await js(`(async () => {
          const res=await fetch('/api/robots/TRON1-01/capture',{method:'POST',headers:{'X-RoadWatch-Capture':'1'}});
          const data=await res.json();
          const patch=await fetch('/api/evidence/'+data.evidence_id,{method:'PATCH',
            headers:{'Content-Type':'application/json'},body:JSON.stringify({inspection_point_id:${JSON.stringify(config.point)}})});
          if(!patch.ok) throw Error('annotation failed');
          return data.evidence_id;
        })()`);
        await enter('新抓拍证据编号',evidence);
      }
      await click(action);
    }
    await wait("document.querySelector('.rw-live').textContent.includes('会话结束') && document.querySelector('.rw-thread pre')");
    assert.match(await js("document.querySelector('.rw-thread pre').textContent"),/演练操作/);
    if(process.env.SWARM_LIVE_SCREENSHOT) writeFileSync(process.env.SWARM_LIVE_SCREENSHOT,(await win.webContents.capturePage()).toPNG());
    console.log('Live SSE, refresh, approval, fresh Mock Robot feedback, acceptance and report passed.');
  } finally {
    win?.close();
    if(child.exitCode===null) child.kill();
    await stopped;
  }
}
app.whenReady().then(run).then(()=>app.quit(),err=>{console.error(err);app.exit(1)});
