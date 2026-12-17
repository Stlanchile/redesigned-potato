const {mkdtempSync,mkdirSync,writeFileSync,readFileSync}=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const folder=process.env.RW_CLOSED_LOOP_REPORT_DIR ||= mkdtempSync(join(require('node:os').tmpdir(),'rw-joint-'));
mkdirSync(join(folder,'screenshots'),{recursive:true});
const steps=['V0.10.4 · MockRobot 模拟演练 · 开始 '+new Date().toISOString()];
const descriptions={
  '01-corroborated':'双路告警独立印证，等待人工审批',
  '02-conflict-blocked':'第二路无告警，转人工复核并阻止执行',
  '03-independent-statuses':'模拟设备核验通过，工单未验收，隐患未核实',
  '04-return-for-followup':'首次复拍仍异常，退回原工单',
  '05-accepted':'再次复拍后人工验收',
  '06-next-inspection':'带入复检要求并采纳已审建议',
  '07-stale':'旧授权页面遇到冲突，无法下发',
};
exports.journey=async ({win,url,js,wait,click,idle,plan,observe,command,close,layouts})=>{
  const sandbox=[];
  win.webContents.on('ipc-message',(_,key,value)=>{if(key==='roadwatch-sandbox') sandbox.push(value);});
  async function shot(name,selector) {
    await js('document.querySelector('+JSON.stringify(selector)+')?.scrollIntoView({block:"center"})');
    await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))');
    writeFileSync(join(folder,'screenshots',name+'.png'),(await win.webContents.capturePage()).toPNG());
    steps.push(new Date().toISOString()+' '+name+' · '+(descriptions[name] || '点位不符，禁止提案'));
    writeFileSync(join(folder,'timeline.md'),steps.map(s=>'- '+s).join('\n'));
  }
  const button=label=>'[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==='+JSON.stringify(label)+' && !b.disabled)';
  async function press(label) {
    await wait('!!'+button(label));
    await js(button(label)+'.click()');
  }
  const home=async()=>{
    await win.loadURL(url+'/#tunnel');
    await wait('!!document.querySelector(".robot-camera img")?.naturalWidth');
    await idle();
  };
  async function report(title,point='P04-SENSOR',carry=false) {
    await plan(title,[point],null,false,carry);
    await observe(point,'演练指示灯异常',true);
    await wait('!!document.querySelector("[data-launch]")');
  }
  async function device() {
    await click('[data-device-trigger]');
    await choose();
  }
  async function choose() {
    await wait('!!document.querySelector(".dw img")?.naturalWidth');
    const choice='[...document.querySelectorAll(".dw-choice")].find(b=>b.innerText.includes("sim-success"))';
    await wait('!!'+choice);
    await js(choice+'.click()');
    await wait('!!document.querySelector(".dw-main .primary")');
  }
  async function feedback(note) {
    await press('任务补拍');
    await wait('document.querySelector("[aria-label=新抓拍证据编号]")?.value.startsWith("EV-")');
    await command('提交现场回执',note);
  }
  await win.loadURL(url+'/auth/login');
  const loaded=require('node:events').once(win.webContents,'did-finish-load',{signal:AbortSignal.timeout(20000)});
  await js("document.querySelector('input').value='roadwatch-mock-only';document.forms[0].submit()");
  await loaded;
  await home();
  await report('一致演练');
  await click('[data-launch]');
  await wait('!!document.querySelector("[data-comparison=corroborated]")');
  for (const id of ['SN-T1','SN-A1','SN-A2']) {
    await wait('document.querySelector(".rw-live").innerText.includes('+JSON.stringify(id)+')');
  }
  await shot('01-corroborated','[data-comparison=corroborated]');
  await command('审批');
  await command('签收');
  await device();
  for(const label of ['琥珀色','创建提案','提交授权','授权','核对下发','确认下发']) await press(label);
  await wait('!!document.querySelector(".dw [data-state=verified]") && document.querySelector(".dw").innerText.includes("工单 未验收 · 隐患未核实")');
  await shot('03-independent-statuses','.dw-main');
  await layouts('joint','.dw,.dw-main');
  await click('[aria-label=关闭设备操作]');
  await feedback('首次复拍指示灯仍为红色');
  await command('退回补充');
  await wait('!!'+button('任务补拍'));
  await shot('04-return-for-followup','.rw-action-bar');
  await feedback('再次复拍指示灯为绿色，已同框记录点位');
  await command('确认验收');
  await wait('document.querySelector(".rw-action-bar")?.textContent.includes("查看验收报告")');
  await shot('05-accepted','.rw-action-bar');
  await win.loadURL(url+'/?dev=1#knowledge');
  await click('.rag-lesson-review summary');
  await click('.rag-lessons .teal');
  await wait('document.querySelector(".rag-lesson-review").textContent.includes("已收录")');
  await home();
  await close('');
  await report('下次巡检','P04-SENSOR',true);
  await click('[data-history] summary');
  await wait('document.querySelector(".im-history").innerText.includes("同框照片")');
  await click('[data-adopt=true]');
  await idle();
  await click('[data-history] summary');
  await wait('document.querySelector(".im-history").innerText.includes("已采纳")');
  await shot('06-next-inspection','.im-history');
  await report('冲突演练');
  await click('[data-launch]');
  await wait('!!document.querySelector("[data-comparison=conflict]")');
  await wait('document.querySelector(".rw-action-bar")?.innerText.includes("登记复核结论")');
  await device();
  await wait('document.querySelector(".dw").innerText.includes("执行受阻") && !!document.querySelector(".dw-main .primary:disabled")');
  await shot('02-conflict-blocked','.dw-main');
  await home();
  await report('独立演练');
  await click('[data-device]');
  await choose();
  await press('琥珀色');
  await press('创建提案');
  await wait('!!document.querySelector(".dw [data-state=proposed]")');
  await home();
  await report('旧授权演练');
  const other=new (require('electron').BrowserWindow)({width:1360,height:900,
    webPreferences:{sandbox:true,backgroundThrottling:false}});
  try {
    await other.loadURL(win.webContents.getURL());
    await click('[data-device]');
    await choose();
    for (const label of ['琥珀色','创建提案','提交授权','授权','核对下发']) await press(label);
    await wait('!!'+button('确认下发'));
    const otherJS=source=>other.webContents.executeJavaScript(source,true);
    await otherJS('document.querySelector("[data-launch]").click()');
    for(let i=0;i<150;i++) {
      if(await otherJS('!!document.querySelector("[data-comparison=conflict]")')) break;
      await new Promise(resolve=>setTimeout(resolve,80));
    }
    assert(await otherJS('!!document.querySelector("[data-comparison=conflict]")'));
    if (await js('!!'+button('确认下发'))) await js(button('确认下发')+'.click()');
    await wait('document.querySelector(".dw")?.innerText.includes("执行受阻")');
    await shot('07-stale','.dw-main');
  } finally { other.close(); }
  for(const point of ['P04','P04-CAB']) {
    await home();
    await report('范围检查 '+point,point);
    const event=await js('document.querySelector("[data-launch]").dataset.launch');
    await click('[data-device]');
    await choose();
    await wait('document.querySelector(".dw").innerText.includes('+JSON.stringify(event)+') && '+
      'document.querySelector(".dw").innerText.includes('+JSON.stringify('当前点位 '+point+'，仅支持 P04-SENSOR')+
      ') && !!document.querySelector(".dw-main .primary:disabled")');
    await shot('08-'+point,'.dw-main');
  }
  steps.push('结束 '+new Date().toISOString());
  writeFileSync(join(folder,'timeline.md'),steps.map(s=>'- '+s).join('\n'));
  assert(sandbox.length && sandbox.every(Boolean));
};
exports.verify=()=>{
  const rows=JSON.parse(readFileSync(join(folder,'manifest.json')));
  assert.deepEqual(rows.map(r=>[r.commands,r.deliveries]),[[1,1],[0,0],[0,0],[0,0],[0,0],[0,0],[0,0]]);
  const [a,next,b]=rows;
  assert(rows.every(item=>item.event!==item.seed));
  assert(next.mission.follow_ups.some(item=>item.mission_id===a.mission.mission_id));
  assert.equal(rows[4].operations[0].state,'authorized');
  assert.equal(rows[4].session.status,'needs_review');
  assert.equal(rows[4].mission.incidents[0].assessment.status,'blocked');
  const orders=a.events.filter(e=>e.type.startsWith('workorder.')).map(e=>e.payload);
  assert.deepEqual(orders.map(o=>o.status),['draft','approved','acknowledged','awaiting_acceptance',
    'acknowledged','awaiting_acceptance','resolved']);
  assert.equal(new Set(orders.map(o=>o.order_id)).size,1);
  assert.equal(new Set(a.mission.evidence.map(p=>p.sha256)).size,3);
  assert.equal(a.mission.hazard_verification,'unverified');
  assert.equal(a.lesson.status,'approved');
  assert.equal(next.mission.lesson_choices[0].body,a.lesson.body);
  assert(a.mission.follow_ups.some(item=>item.reason==='abnormal'));
  assert.equal(b.operations.length,0);
  assert(b.session.pending_action.actions.includes('record_review'));
  assert.equal(rows[0].session.work_order_version,7);
  assert.equal(rows[0].operations[0].state,'verified');
  assert.equal(rows[1].mission.lesson_choices[0].adopt,true);
  assert.equal(rows[2].session.status,'needs_review');
  assert.equal(rows[2].session.work_order,null);
  assert.equal(rows[3].operations[0].state,'proposed');
  writeFileSync(join(folder,'assertions.json'),JSON.stringify({steps,passed:true},null,2));
};
require('./mission_browser_support.cjs').start(exports);
