// End-to-end mission flow with the existing temporary Live fixture and mock robot.
const {app, BrowserWindow} = require('electron');
const {mkdtempSync, rmSync, writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const assert = require('node:assert/strict');
const {root, startPython, stopAll} = require('./browser_support.cjs');
const profile = mkdtempSync(join(tmpdir(), 'roadwatch-missions-'));
app.setPath('userData',profile);
app.on('window-all-closed',()=>{});
app.on('quit',()=>rmSync(profile,{recursive:true,force:true}));
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));

async function run(joint) {
  const {url} = await startPython([joint?'tests/closed_loop_fixture.py':'tests/swarm_live_fixture.py'],{PYTHONPATH:root});
  const win = new BrowserWindow({width:1360,height:900,useContentSize:true,webPreferences:{backgroundThrottling:false,
    preload:join(__dirname,'sandbox_preload.cjs')}});
  const js = async expression => {
    try {
      return await win.webContents.executeJavaScript(expression,true);
    } catch (error) {
      throw new Error('Renderer failed at '+win.webContents.getURL()+' while evaluating '+expression, {cause:error});
    }
  };
  const wait = async expression => {
    for (let i=0; i<150; i++) {
      if (await js(expression)) return;
      await pause(75);
    }
    throw Error(expression+' · '+await js('document.querySelector(".inspection-missions,.rw-live")?.innerText.slice(0,800)'));
  };
  const el = selector => 'document.querySelector('+JSON.stringify(selector)+')';
  const click = async selector => {
    await wait('!!'+el(selector)+' && !'+el(selector)+'.closest("[inert]")');
    await js(el(selector)+'.click()');
  };
  const set = (selector,value) => js(el(selector)+'.value='+JSON.stringify(value));
  const idle = () => wait('!!document.querySelector("[data-missions]:not([inert])")');
  async function layouts(name, selector) {
    for (const width of [1360,390,320]) {
      win.setContentSize(width,850);
      await wait('innerWidth==='+width);
      await pause(140);
      const boxes = await js('[...document.querySelectorAll('+JSON.stringify(selector)+')].map(el=>[el.className,el.clientWidth,el.scrollWidth,el.getBoundingClientRect().right])');
      if (process.env.MISSION_SHOTS) writeFileSync(process.env.MISSION_SHOTS+'-'+name+'-'+width+'.png',
        (await win.webContents.capturePage()).toPNG());
      assert(boxes.length && boxes.every(([,w,s,right])=>w>0 && s<=w+1 && right<=width+1),JSON.stringify(boxes));
    }
    win.setContentSize(1360,900);
  }
  const plan = async (title,targets,removeTarget,failRefresh=false,carry=false)=>{
    await click('[data-im=new]');
    await set('[name=title]',title);
    for (const target of targets) await click('[name=target][value="'+target+'"]');
    if (carry) {
      await js('document.querySelector("[name=carry]").closest("details").open=true');
      await click('[name=carry][data-target="P04-SENSOR"]');
    }
    if (failRefresh) await js(`(() => {
      const fetchRequest = window.fetch;
      let committed = false;
      window.fetch = async (url, init) => {
        const response = await fetchRequest(url, init);
        if (url==='/api/missions' && init?.method==='POST' && response.ok) committed = true;
        else if (url==='/api/missions' && committed) {
          window.fetch = fetchRequest;
          return Response.json({error:'模拟刷新失败'}, {status:503});
        }
        return response;
      };
    })()`);
    await click('[data-im-form=plan] [type=submit]');
    if (failRefresh) {
      await wait('document.querySelector("[data-missions] [role=status]")?.textContent.includes("模拟刷新失败")');
      assert.equal(await js('!!document.querySelector("[data-im-form=plan]")'),false);
      await click('[data-im=refresh]');
      await idle();
      assert.equal(await js(`(async()=> (await (await fetch('/api/missions')).json()).missions
        .filter(m=>m.title===${JSON.stringify(title)}).length)()`),1);
    }
    if (removeTarget) {
      await click('[data-im=edit]');
      await click('[name=target][value="'+removeTarget+'"]');
      await click('[data-im-form=plan] [type=submit]');
    }
    await click('[data-im=activate]');
    await idle();
  };
  const observe = async (target,note,abnormal)=>{
    await click('[data-pick="'+target+'"]');
    await set('[name=note]',note);
    if (target==='P01') {
      await click('[data-rw-period="1"]');
      await wait('document.querySelector(\'[data-rw-period="1"]\').getAttribute("aria-pressed")==="true"');
      await idle();
      assert.equal(await js(el('[name=note]')+'.value'),note);
    }
    if (abnormal) {
      await set('[name=category]',joint?'indicator_anomaly':'electrical_anomaly');
      await click('[data-camera=capture]');
      await wait('!!document.querySelector(".im-photos img")?.naturalWidth');
      assert.equal(await js(el('[name=note]')+'.value'),note);
    }
    await click('[data-im-form=observe] [type=submit]');
    await idle();
    if (abnormal) {
      await click('[data-im-form=report] [type=submit]');
      await idle();
    }
  };
  const command = async (label,note='模拟任务回执')=>{
    const button='[...document.querySelectorAll(".rw-action-controls button")].find(b=>b.textContent.trim()==='+JSON.stringify(label)+')';
    await wait('!!'+button);
    await js(`(()=>{
      const field=document.querySelector('[aria-label="操作说明"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(label==='退回补充'?'指示灯仍异常，请补拍点位标识与指示灯同框照片':note)});
      field.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await wait('!'+button+'.disabled');
    await js(button+'.click()');
    await wait('!'+button);
  };
  const close = async reason=>{
    await js(el('[data-im-form=close]')+'.closest("details").open=true');
    await set('[name=reason]',reason);
    await click('[data-im-form=close] [type=submit]');
    await idle();
    await wait('!!document.querySelector("[data-report]")');
  };
  try {
    if (joint) return await joint.journey({
      win,url,js,wait,click,idle,plan,observe,command,close,layouts});
    await win.loadURL(url+'/#tunnel');
    await wait('!!document.querySelector(".robot-camera img")?.naturalWidth');
    await js('window.firstCamera=document.querySelector(".robot-camera");true');
    await plan('上次巡检',['P01','P02-LIN'],'P01',true);
    assert.equal(await js('document.querySelector("[data-pick][aria-pressed=true]").dataset.pick'),'P02-LIN');
    await observe('P02-LIN','先前巡检记录',true);
    await close('');
    await pause(1100);
    await plan('日常巡检',['P01','P02-LIN','P03','P04']);
    await observe('P01','外观正常',false);
    await observe('P02-LIN','边墙复查',true);
    await observe('P03','排水沟复查',true);
    assert.equal(await js('document.querySelector(".im-progress strong").innerText'),'覆盖 3/4');
    assert(await js('firstCamera===document.querySelector(".robot-camera")'));
    assert(await js('!JSON.stringify(localStorage).includes("边墙复查")'));
    await layouts('active','.inspection-missions,.robot-camera,.im-row');
    await click('[data-pick="P02-LIN"]');
    await click('[data-history] summary');
    await click('[data-im-form=compare] [type=submit]');
    await wait('document.querySelectorAll(".im-pair img").length===2 && [...document.querySelectorAll(".im-pair img")].every(i=>i.naturalWidth)');
    assert.match(await js('document.querySelector(".im-history").innerText'),/重复出现.*电气异常.*2 次.*2 个任务/);
    assert.match(await js('document.querySelector(".im-history").innerText'),/图像内容相同/);
    await layouts('compare','.im-pair,.inspection-missions');
    const mid=await js('document.querySelector("[name=mission]").value');
    const firstSession=await js(`(async()=>{
      const id=document.querySelector('[data-launch]').dataset.launch;
      const response=await fetch('/api/swarm/sessions',{method:'POST', headers:{'Content-Type':'application/json'},body:JSON.stringify({incident_id:id})});
      return (await response.json()).session_id;
    })()`);
    await click('[data-im=refresh]');
    await wait('document.querySelectorAll("[data-launch]").length===1');
    await click('[data-pick="P03"]');
    await js('document.querySelector("[name=supersedes]").selectedIndex=1');
    await set('[name=category]','electrical_anomaly');
    await set('[name=note]','排水沟复查 · 更正说明');
    await click('[data-im-form=observe] [type=submit]');
    await idle();
    await close('末段暂不可达');
    await click('[data-report] summary');
    await wait('document.querySelector("[data-report]").innerText.includes("SHA-256")');
    assert.match(await js('document.querySelector("[data-report]").innerText'), /电气异常/);
    await layouts('report','.inspection-missions,[data-report]');
    await click('[data-launch]');
    await wait('!!document.querySelector(".rw-mission-toggle") && !!document.querySelector("[data-tool=\'mission.history\']")');
    await wait('document.querySelector(".rw-mission-toggle").textContent.includes("3/4")');
    await wait(`document.querySelector('[data-tool="mission.history"]').textContent.includes("电气异常")`);
    await layouts('workspace','.rw-header,.rw-camera,.rw-map,.rw-live');
    await command('审批');
    await command('签收');
    await wait('!!document.querySelector("[aria-label=新抓拍证据编号]") && !!document.querySelector(\'[data-camera=capture]:enabled:not([aria-disabled=true])\')');
    await click('[data-camera=capture]');
    await wait(el("[aria-label=新抓拍证据编号]")+"?.value.startsWith(\"EV-\")");
    await command('提交现场回执');
    await command('确认验收');
    await wait('document.querySelector(".rw-action-bar").textContent.includes("查看验收报告")');
    await click('.rw-mission-toggle');
    await wait('document.querySelector(".rw-mission-dialog").innerText.includes("电气异常")');
    await wait('!!document.querySelector(".rw-mission-dialog a[href*=report]")');
    assert.match(await js('document.querySelector(".rw-mission-dialog").innerText'),/原观察已更正/);
    await layouts('dialog','.rw-mission-dialog,.rw-mission-item');
    await click('.rw-mission-dialog a[href*="session="]');
    await wait('location.search.includes('+JSON.stringify(firstSession)+') && !document.querySelector(".rw-mission-dialog[open]") && !!document.querySelector(".rw-mission-toggle")');
    await click('.rw-mission-toggle');
    await wait('document.querySelector(".rw-mission-dialog").innerText.includes("电气异常")');
    await wait('document.querySelector(".rw-mission-dialog").innerText.includes("先前巡检记录")');
    await click('.rw-mission-dialog a[href*=report]');
    await wait('document.querySelector("[data-report][open]")?.innerText.includes("SHA-256")');
    assert.equal(await js('document.querySelector("[name=mission]").value'),mid);
    await click('[data-im=new]');
    await set('[name=title]','后续巡检');
    await click('[data-im-form=plan] summary');
    await click('[name=carry][data-target="P04"]');
    await click('[data-im-form=plan] [type=submit]');
    await click('[data-im=activate]');
    await observe('P04','完成补查',false);
    await js(el('[data-im-form=review]')+'.closest("details").open=true');
    await set('[name=outcome]','补查已记录');
    await click('[data-im-form=review] [type=submit]');
    await wait('document.querySelector("[data-missions]").textContent.includes("已复核 · 补查已记录")');
    await js('document.querySelector("[name=mission]").value='+JSON.stringify(mid)+';document.querySelector("[name=mission]").dispatchEvent(new Event("change",{bubbles:true}))');
    await wait('document.querySelector(".im-progress strong").innerText==="覆盖 3/4"');
    console.log('Mission planning, persistent camera, 3/4 coverage, comparison, closure, Live switching and report navigation passed at desktop, 390 and 320 px.');
  } finally {
    win.close();
  }
}
function start(joint) {
  app.whenReady().then(()=>run(joint)).then(()=>0,error=>{console.error(error);return 1;}).then(async code=>{
    await stopAll();
    if (!code && joint) {
      try { joint.verify(); } catch(error) { console.error(error); code=1; }
    }
    app.exit(code);
  });
}
exports.start=start;
