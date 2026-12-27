'use strict';
const assert=require('node:assert/strict');
const {app}=require('electron');
const {createHash,randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {once}=require('node:events');
const {fixture,browser,evidence,pause,state}=require('./fusion01_support.cjs');

async function begin(b) {
  const {win,origin,js,exists,wait,click,shot,api,login,navigate,input,posts,q,text}=b;
  await win.loadURL(origin+'/');
  await exists('#rw-gate:not([hidden]) a[href^="/auth/login"]');
  const denial=await api('/api/missions');
  assert.deepEqual([denial.status,denial.code],[403,'AUTH_REQUIRED']);
  await navigate(()=>click('#rw-gate a[href^="/auth/login"]'));
  await login();
  await exists('#ins [data-ix=new]');
  assert.equal(await js('document.querySelectorAll(".ix-tbody .ix-tr").length'),0);
  await shot('02-empty');
  await offline(b);
  await click('[data-ix=new]');
  await input('#ix-form [name=title]','团山隧道 · 环境与机电联合巡检');
  await click('#ix-form input[value=P04-SENSOR]');
  await shot('02-plan');
  await click('#ix-form [type=submit]');
  await exists('#mission-id');
  const mid=await text('#mission-id');
  const m=(await api('/api/missions/'+mid)).body;
  const post=posts.find(p=>p.path==='/api/missions');
  assert(post);
  const req=JSON.parse(post.body);
  assert.equal(req.expected_revision,0);
  assert.equal(m.title,req.title);
  assert.equal(m.status,'planned');
  assert.equal(m.mission_id,mid);
  assert.equal(m.targets[0].target_id,'P04-SENSOR');
  console.log('T01 · 已按原按钮创建并核对任务');
  await click('[data-ix=dispatch]');
  await click('#ix-form [type=submit]');
  await exists('#target');
  await wait(q('[data-ix=capture]')+'.disabled===false');
  await shot('02-mission');
  await click('[data-ix=capture]');
  await wait(q('#ix-form [data-preview] img')+'?.naturalWidth>0');
  await shot('02-capture');
  await click('#ix-form [type=submit]');
  await wait(q('#rw-result')+'?.dataset.mode==="enhance"');
  await shot('04-enhance');
  return mid;
}

async function run() {
  const f=await fixture();
  let b;
  try {
    await launcher(f,true);
    await launcher(f,false);
    await f.startSim();
    const origin=await f.start();
    await standalone();
    b=await browser(origin,'fusion01-a');
    const mid=await begin(b);
    const trace=await flow(b,f,mid);
    await scenes(b,f);
    await facilities(b,trace);
    await recovery(b,f,trace);
    assert.deepEqual(b.errors,[]);
    assert.deepEqual(b.violations,[]);
  } catch (e) {
    await b?.diagnostic();
    throw e;
  } finally {
    b?.win.destroy();
    await f.close();
  }
}



app.whenReady().then(run).then(()=>app.quit(),e=>{console.error(e);app.exit(1);});

async function download(b,selector,label) {
  const path=join(state,label);
  const got=new Promise((resolve,reject)=>{
    b.web.session.once('will-download',(_,item)=>{
      item.setSavePath(path);
      item.once('done',(_,status)=>status==='completed'?resolve(readFileSync(path)):reject(Error(status)));
    });
  });
  await b.click(selector);
  return Promise.race([got,pause(7000).then(()=>{throw Error('下载超时');})]);
}

async function loseReply(b,path) {
  // Drop the real reply after the service finishes writing. Do not synthesize a successful response.
  await b.js(`(()=>{
    const send=window.fetch;
    window.fetch=async (url,options)=>{
      const result=await send(url,options);
      if(url===${JSON.stringify(path)}&&options?.method==='POST'&&result.ok) {
        window.fetch=send;
        await result.arrayBuffer();
        throw new TypeError('simulated lost response');
      }
      return result;
    };
  })()`);
}

async function detection(b,mid) {
  const {click,wait,exists,q,shot,api,js,input,posts,captures}=b;
  const mission='/api/missions/'+mid;
  const m=(await api(mission)).body;
  const p=m.evidence[0];
  assert.equal(p.source_type,'mock_robot');
  assert.equal(p.robot_id,'TRON1-SIM');
  assert.equal(p.purpose,'observation');
  assert.deepEqual(captures,['1']);
  const sha=async (selector,name)=>createHash('sha256').update(await download(b,selector,name)).digest('hex');
  assert.equal(await sha('.ai-toolbar a[download]','before.jpg'),p.sha256);
  for (const key of ['structure','meter','lamp','enhance']) {
    await click('.ai-bottom [data-ai='+key+']');
    await wait(q('#rw-result')+'.dataset.mode==="'+key+'"');
    assert(!/undefined/.test(await b.text('#rw-result')));
  }
  for (const key of ['source','process','compare','plus','fit']) await click('.ai-source [data-ai='+key+']');
  await click('[data-ai=pick]');
  await click('#ix-modal .ix-btn','返回');
  await click('.ai-header a');
  await exists('#dc .dc-file');
  await shot('03-data');
  await click('#dc .dc-file');
  await wait(q('#ix-form img')+'?.naturalWidth>0');
  assert((await b.text('.rw-photo-meta')).includes(p.evidence_id));
  assert((await b.text('.rw-photo-meta')).includes(p.sha256));
  await shot('03-preview');
  await click('#ix-modal .rw-actions a','智能检测');
  await wait(q('#rw-raw')+'?.naturalWidth>0');
  await input('#ai-review [name=category]','environment_anomaly');
  await input('#ai-review [name=note]','演练复核 · 请复测环境读数');
  await click('#ai-review [data-insert]');
  const note=await js(q('#ai-review [name=note]')+'.value');
  assert.match(note,/模拟读数.*TRON1-SIM.*CH₄.*O₂.*CO.*H₂S.*热像峰值.*烟雾触发.*蜂鸣器/);
  assert.match(note,/\d{2}:\d{2}:\d{2}/);
  await shot('04-review');
  await click('#ai-review [type=submit]');
  await exists('#ix-modal[open]');
  await click('#ix-form [type=submit]');
  await exists('.fx-summary');
  const reviewed=(await api(mission)).body;
  assert.equal(reviewed.observations[0].note,note);
  assert.equal(reviewed.evidence[0].observation_id,reviewed.observations[0].observation_id);
  const post=posts.find(v=>v.path===mission+'/observations');
  assert.deepEqual(JSON.parse(post.body).evidence_ids,[p.evidence_id]);
  await click('.fx-main a','原件详情');
  await exists('#ix-modal[open] .rw-photo-meta');
  assert.equal(await sha('#ix-modal [download]','after.jpg'),p.sha256);
  await click('#ix-modal .ix-btn','返回');
  await click('#dc .rw-actions a','风险研判');
  await exists('.fx-summary');
  console.log('T02 · 原件回看，增强、病害、仪表、灯态，人工复核，下载字节摘要一致');
  return p;
}

async function reportRisk(b,mid,p) {
  const {api,click,wait,shot,exists,input,posts,q,text}=b;
  const path='/api/missions/'+mid+'/incidents';
  await click('.fx-main [data-fx=history]');
  await click('#ix-form .ix-btn','返回');
  await click('[data-fx=report]');
  await input('#ix-form [name=risk]','medium');
  await click('#ix-form [data-ix=dismiss]');
  assert.equal(posts.filter(v=>v.path===path).length,0);
  assert.equal((await api('/api/missions/'+mid)).body.incidents.length,0);
  await click('[data-fx=report]');
  await input('#ix-form [name=risk]','high');
  await shot('05-confirm');
  await click('#ix-form [type=submit]');
  await exists('#risk-event');
  await wait(q('#risk-level')+'.textContent==="高"');
  const event=await text('#risk-event');
  const actual=(await api('/api/missions/'+mid)).body;
  assert.equal(actual.incidents.length,1);
  assert.equal(actual.incidents[0].event_id,event);
  assert.equal(actual.incidents[0].evidence_id,p.evidence_id);
  await shot('05-risk');
  await click('.fx-summary .fx-btn.primary');
  await exists('#event-supplement');
  await wait(q('.locator')+'.textContent.includes("'+event+'")');
  assert.match(await text('#o-related'),/未查到/);
  return event;
}

async function cooperate(b,mid,event,p) {
  const {api,click,wait,exists,input,posts,shot,text,q}=b;
  await click('#dispatch summary','创建补充协作单');
  for (const [key,value] of Object.entries({title:'复测环境监测点',owner_role:'巡检班组',requirements:'核对读数并附复查原件',
    reason:'演练事件需补充协作',priority:'high'})) {
    await input('#event-supplement [name='+key+']',value);
  }
  await click('#event-supplement button','核对内容');
  await loseReply(b,'/api/work-orders');
  await click('#confirm-supplement');
  await click('#dispatch button','核查原回执');
  await click('#dispatch .result a','查看工单');
  await exists('[data-version="1"]');
  const oid=await text('#reference');
  const order='/api/work-orders/'+oid;
  const info=(await api(order)).body;
  assert.equal(info.related_incident_id,event);
  assert.equal(info.incident_id,null);
  assert.equal(info.mission_id,mid);
  assert.equal(info.target_id,p.target_id);
  assert.equal(info.relation,'supplement');
  assert.equal(posts.filter(v=>v.path==='/api/work-orders').length,1);
  await exists('#o-evidence img');
  assert((await text('#o-evidence')).includes(p.evidence_id));
  await shot('08-order');
  const actions=['approve','acknowledge','feedback','return_for_followup','feedback','accept'];
  for (const [i,key] of actions.entries()) {
    await exists('#order-action [data-action='+key+']');
    await input('#order-action [name=note]',[
      '批准本次演练复测','班组签收任务','已汇报首次复测记录','请补充核对时间和点位','已补充时间及点位','演练工单验收，隐患仍待现场核实',
    ][i]);
    if (key==='feedback') await input('#order-action [name=evidence_refs]',p.evidence_id);
    await click('#o-actions [data-oa="do:'+key+'"]');
    await exists('#confirm-action');
    if (key==='return_for_followup') await shot('08-return');
    await click('#confirm-action');
    await wait(q('.facts')+'?.dataset.version==="'+(i+2)+'"');
    const data=JSON.parse(posts.filter(v=>v.path===order+'/actions').at(-1).body);
    assert.equal(data.action,key);
    assert.equal(data.expected_version,i+1);
    assert(data.action_id);
  }
  const resolved=(await api(order)).body;
  assert.equal(resolved.status,'resolved');
  assert.equal(resolved.version,7);
  assert.deepEqual(resolved.receipts.map(item=>item.action),actions);
  assert((await text('#dispatch')).includes('现场隐患和设备状态仍需分别核实'));
  await click('[data-oa=log]');
  await exists('#dispatch details[open] li');
  await shot('08-accepted');
  await click('#dispatch nav a','相关消息');
  await wait('document.querySelectorAll(".entries li").length===7');
  await shot('08-inbox');
  await click('.entries li:first-child a');
  await exists('[data-read=false]');
  await click('#mark-read');
  await exists('[data-read=true]');
  await click('#dispatch nav a','当前工单');
  await exists('[data-version="7"]');
  await click('#dispatch nav a','所属任务');
  await exists('#mission-id');
  assert.equal(await text('#mission-id'),mid);
  await click('.ix-details a','关联工单');
  await exists('.entries a[href*="'+oid+'"]');
  await click('.entries a[href*="'+oid+'"]');
  await exists('[data-version="7"]');
  await click('#dispatch nav a','所属任务');
  await click('.ix-details a','任务消息');
  await wait('document.querySelectorAll(".entries li").length===7');
  await click('.entries a');
  await click('#dispatch nav a','所属任务');
  await exists('#mission-id');
  console.log('T03 · 补充协作单丢回执核查、六次办理、v7、七条通知、任务反查');
  return oid;
}

async function flow(b,f,mid) {
  const p=await detection(b,mid);
  const event=await reportRisk(b,mid,p);
  const oid=await cooperate(b,mid,event,p);
  for (const tab of [4,5]) {
    await b.click('#ins [data-ix="tab:'+tab+'"]');
    await b.click('.ix-resultsList [data-ix="evidence:'+p.target_id+'"]');
    await b.click('#ix-form [data-ix="capture:'+p.target_id+'"]');
    await b.wait(b.q('#ix-form [data-preview] img')+'?.naturalWidth>0');
    assert((await b.text('#ix-form')).includes(p.target_id));
    await b.click('#ix-form [data-ix=dismiss]');
    await b.click('.ix-resultsList [data-ix="evidence:'+p.target_id+'"]');
    await b.click('#ix-form [data-ix="observe:'+p.target_id+'"]');
    await b.exists('#ix-form [name=category]');
    assert((await b.text('#ix-form output')).includes(p.target_id));
    await b.click('#ix-form [data-ix=dismiss]');
  }
  await b.click('#ins [data-ix="tab:2"]');
  return archive(b,{mid,p,event,oid});
}


async function archive(b,{mid,p,event,oid}) {
  const {api,click,exists,wait,js,text,q,web,shot}=b;
  const mission='/api/missions/'+mid;
  await click('[data-ix=archive]');
  assert.match(await text('#ix-form'),/已覆盖所有计划点位/);
  await click('#ix-form [type=submit]');
  await exists('#report-digest');
  await wait(q('.rw-report img')+'?.naturalWidth>0');
  const report=(await api(mission+'/report')).body;
  assert.equal(await text('#report-digest'),report.sha256);
  assert.equal(report.snapshot.mission_id,mid);
  assert.equal(report.snapshot.evidence[0].sha256,p.sha256);
  assert.equal(report.snapshot.incidents[0].event_id,event);
  assert.equal(report.snapshot.hazard_verification,'unverified');
  assert.deepEqual(report.snapshot.coverage,{planned:1,covered:1,missed:0});
  assert.equal(report.snapshot.follow_ups.length,1);
  assert.equal(report.snapshot.follow_ups[0].reason,'abnormal');
  assert.deepEqual(JSON.parse(await download(b,'[data-ix=json]','report.json')),report);
  const csv=await download(b,'[data-ix=csv]','report.csv');
  assert(csv.toString().includes(p.evidence_id));
  await shot('02-report');
  await js('window.print=()=>{window.requestedPrint=true};void 0');
  await click('[data-ix=print]');
  await wait('window.requestedPrint');
  const pdf=await web.printToPDF({pageSize:'A4',printBackground:true,preferCSSPageSize:true});
  evidence('report.pdf',pdf);
  const pages=execFileSync(process.env.PYTHON,['-B','-c',`
from pypdf import PdfReader
import io,sys
doc=PdfReader(io.BytesIO(sys.stdin.buffer.read()))
body=''.join(''.join(page.extract_text().split()) for page in doc.pages)
for key in sys.argv[1:]:
    assert key in body, ('missing printed value',key)
assert '打印/保存PDF' not in body
assert '现场隐患未核实' in body
assert len(doc.pages)==1 and len(doc.pages[0].images)>0
assert abs(float(doc.pages[0].mediabox.width)-595)<2
assert abs(float(doc.pages[0].mediabox.height)-842)<2
print(len(doc.pages))
`,mid,p.evidence_id,event,report.sha256],{input:pdf}).toString().trim();
  console.log('报告快照、JSON、CSV 和打印 PDF 核对通过，页数',pages);
  const missionData=(await api(mission)).body;
  const trace={mission_id:mid,revision:missionData.revision,point:p.target_id,observation_id:missionData.observations[0].observation_id,
    evidence_id:p.evidence_id,source:p.robot_id,sha256:p.sha256,event_id:event,work_order_id:oid,
    version:7,notifications:7,report_path:mission+'/report',report_sha256:report.sha256,hazard_verification:'unverified'};
  evidence('trace.json',JSON.stringify(trace,null,2)+'\n');
  await click('.rw-report a','任务详情');
  await click('.ix-details a','风险研判');
  await click('[data-fx=feedback]');
  await wait(q('#ix-form [data-preview] img')+'?.naturalWidth>0');
  await click('#ix-form [type=submit]');
  await exists('#ix-modal[open] .rw-photo-meta');
  assert.match(await text('#ix-form'),/补拍关联/);
  const refreshed=(await api(mission)).body;
  assert.equal(refreshed.evidence.length,2);
  assert.equal(refreshed.evidence[1].purpose,'feedback');
  assert.equal(refreshed.evidence[1].feedback_for,event);
  assert.deepEqual((await api(mission+'/report')).body,report);
  await click('#ix-form .ix-btn','返回');
  await click('#dc .dc-nav [data-dc=image]');
  await exists('#dc .dc-nav [data-dc=image][aria-current=page]');
  const ids=()=>js('[...document.querySelectorAll(".dc-file small")].map(el=>el.textContent)');
  assert.deepEqual(await ids(),[p.evidence_id]);
  await click('#dc .dc-nav [data-dc=feedback]');
  await exists('#dc .dc-nav [data-dc=feedback][aria-current=page]');
  assert.deepEqual(await ids(),[refreshed.evidence[1].evidence_id]);
  await shot('03-supplement');
  await click('#dc .dc-file');
  await click('#ix-modal .rw-actions a','智能检测');
  await exists('.ai-detail .rw-photo-meta');
  assert(!await js('!!document.getElementById("ai-review")'));
  console.log('事件补拍与观察原件隔离，归档快照保持不变');
  return trace;
}

async function scenes(b,f) {
  const {click,wait,exists,js,shot,q,text}=b;
  await click('#sv-nav [data-sv=region]');
  await wait('!document.body.classList.contains("rw-blocked") && location.hash==="#region" && !window.scene01.busy',20000);
  await wait(q('#map')+'.width>=innerWidth');
  assert((await text('#board')).includes('未读消息'));
  await shot('01-region');
  await click('#tunnelList [data-site="2"]');
  assert.match(await text('#picked'),/碴盐山/);
  await click('#go');
  await click('#go');
  await wait('location.hash==="#xrx1" && !document.body.classList.contains("rw-blocked") && !window.scene01.busy',20000);
  await wait(q('#monitor [data-preview] img')+'?.naturalWidth>0');
  await shot('01-tunnel');
  await click('#showLayers');
  await click('#layer3 [data-ly=env]');
  await click('#showLayers');
  await click('#switchShell');
  await click('#sectionView');
  await click('#sceneBar [data-cam="2"]');
  await click('#play');
  await wait('Number(document.getElementById("progress").value)>0');
  await click('#play');
  await click('#sectionView');
  await click('#sceneTools [data-sv=cloud]');
  await exists('#situation-cloud[open] .sc-row strong');
  await click('[data-angle=top]');
  await click('[data-paint=intensity]');
  await click('[data-sc=plus]');
  await shot('01-cloud');
  await click('[data-sc=close]');
  await click('#maxVid');
  await exists('#videoPanel[open]');
  await click('#closeVideo');
  await click('#caseTab');
  await exists('#incidentMode:not([hidden])');
  await click('#overviewTab');
  await click('#back');
  await wait('location.hash==="#region" && !window.scene01.busy && !document.getElementById("app").classList.contains("in3")',20000);
  await click('#sv-nav [data-sv=inspect]');
  await click('#ins [data-ix="tab:7"]');
  const value=key=>q('#ins [data-channel='+key+'] b')+'?.textContent';
  const ready=()=>wait(q('#ins [data-preview] img')+'?.naturalWidth>0 && '+q('#ins .rw-samples')+'?.dataset.link==="connected"');
  await ready();
  for (const key of ['ch4','o2','co','h2s','thermal','smoke','buzzer']) {
    assert.doesNotMatch(await js(value(key)),/未知/);
  }
  const preview=q('#ins [data-preview] img');
  // The simulator renders a bright moving plume above the cabinet only in its smoke scene.
  const plume=`(img=>{
    if (!img?.naturalWidth) return false;
    const canvas=document.createElement("canvas");
    canvas.width=210;canvas.height=32;
    const context=canvas.getContext("2d");
    context.drawImage(img,180,36,210,32,0,0,210,32);
    return context.getImageData(0,0,210,32).data.filter((v,i)=>i%4===0&&v>180).length>180;
  })(${preview})`;
  assert.equal(await js(plume),false);
  for (const scene of ['gas','heat','smoke','fault','normal']) {
    await f.trigger(scene);
    const expected={gas:'ch4',heat:'thermal',smoke:'smoke'}[scene];
    if (expected) await exists('#ins .rw-danger[data-channel='+expected+']');
    if (scene==='gas') {
      await wait('parseFloat('+value('ch4')+')>25');
    }
    if (scene==='heat') await wait('parseFloat('+value('thermal')+')>50');
    if (scene==='smoke') await wait(value('smoke')+'==="已触发" && '+value('buzzer')+'==="鸣响"');
    if (scene==='fault') await wait(value('ch4')+'?.includes("未知") && '+value('co')+'?.includes("超时")');
    if (scene==='normal') await wait('Number.isFinite(parseFloat('+value('ch4')+')) && '+value('buzzer')+'==="未鸣响"');
    // Telemetry and the camera are independently sampled. Require another decoded RGB1 frame.
    await ready();
    const previous=await js(preview+'.src');
    await wait(preview+'?.naturalWidth>0 && '+preview+'.src!=='+JSON.stringify(previous));
    await wait('('+plume+')==='+String(scene==='smoke'));
    await shot('06-sim-'+scene);
  }
  // A working status endpoint must not mask a failed preview read.
  await js(`window.beforePreviewFault=window.fetch;
    window.fetch=(url,...args)=>String(url).endsWith("/frame")?Promise.reject(TypeError("preview interruption")):
      window.beforePreviewFault(url,...args);void 0`);
  await wait(q('#ins [data-preview]')+'.textContent.includes("画面读取失败") && !'+q('#ins [data-preview] img'));
  await js('window.fetch=window.beforePreviewFault;delete window.beforePreviewFault;void 0');
  await ready();
  const prior=b.failures.length;
  await f.stopSim();
  await wait(q('#ins .rw-samples')+'.dataset.link==="unavailable" && !'+q('#ins [data-preview] img'),15000);
  for (const key of ['ch4','o2','co','h2s','thermal','smoke','buzzer']) assert.match(await js(value(key)),/未知/);
  await shot('06-sim-disconnect');
  await f.startSim();
  await ready();
  for (const failure of b.failures.splice(prior)) {
    assert.deepEqual(failure,['/api/robots/TRON1-SIM/frame',503,'CAMERA_UNAVAILABLE']);
    console.log('停止模拟器后相机帧不可用，恢复后已验证新帧');
  }
  await click('#sv-nav [data-sv=data]');
  await click('#dc [data-dc=env]');
  await exists('#telemetry .readings [data-channel=ch4][data-available=true]');
  await exists('#telemetry .review-panel li button');
  await exists('#telemetry svg');
  assert.match(await text('#telemetry'),/合成数据/);
  await shot('03-telemetry');
  await click('#telemetry .review-panel li button');
  await wait(q('#telemetry')+'.textContent.includes("变更记录")');
  await shot('03-sensor-review');
  await click('#dc [data-dc=access]');
  await wait(q('#dc [data-preview] img')+'?.naturalWidth>0');
  console.log('T06 · 场景交互、点云、RGB1、气体、发热、烟雾、故障、恢复、断连清空和重连');
}


function seed(trace) {
  // Synthetic sources for a reader, a pending lesson and an engineering draft. No provider.
  execFileSync(process.env.PYTHON,['-B','-c',`
import sys
from pathlib import Path
from roadwatch_rag import RagStore
from roadwatch_evaluation.knowledge_workflow import DOCUMENT
store=RagStore(Path(sys.argv[1])/'knowledge'/'knowledge.sqlite3')
store.seed()
store.import_reviewed(dict(DOCUMENT,body='演练工程资料原文，仅供测试。'),'fixture')
store.transition('ENG-WORK@1','submit','fixture','test')
store.submit_lesson(dict(title='复核角度',body='记录复测时间和点位。',incident_id=sys.argv[2],
    work_order_id=sys.argv[3],fixture=True,evidence_refs=[sys.argv[4]],status='pending_review'))
`,state,trace.event_id,trace.work_order_id,trace.evidence_id]);
}

async function facilities(b,trace) {
  const {api,shot,exists,click,text,js,wait,q,input,web,origin,win,posts}=b;
  await click('#sv-nav [data-sv=team]');
  await exists('.t-card');
  const roles=(await api('/api/agents')).body.agents;
  assert.equal(await js('document.querySelectorAll(".t-node").length'),roles.length);
  assert.match(await text('.t-titlebar'),/Live 已关闭/);
  await click('.t-nodes [data-ta="node:2"]');
  assert((await text('.t-output')).includes(roles[2].duty));
  await shot('06-team');
  await b.navigate(()=>click('.t-graph [data-ta=replay]'));
  assert.equal(web.getURL(),origin+'/swarm.html?mode=replay');
  await wait('document.body.innerText.includes("回放") || document.body.innerText.includes("演示")');
  await wait('document.querySelector(".rw-stream-image")?.naturalWidth>0');
  const stream='/api/robots/TRON1-SIM/stream';
  const picture=await js(q('.rw-stream-image')+'.src');
  await wait(q('.rw-stream-image')+'.naturalWidth>0 && '+q('.rw-stream-image')+'.src!=='+JSON.stringify(picture));
  assert.equal(b.paths.filter(path=>path===stream).length,1);
  assert(!b.canceled.some(([path])=>path===stream));
  await shot('06-replay');
  // Stop the active stream from within the replay before unloading its renderer.
  await click('.rw-camera [aria-label="切换至演练样本"]');
  await exists('.rw-camera [aria-label="切换至实时接入"]');
  await wait(q('.rw-stream-image')+'.hidden && !'+q('.rw-stream-image')+'.hasAttribute("src")');
  assert.deepEqual(b.canceled.filter(([path])=>path===stream),[[stream,'net::ERR_ABORTED']]);
  await win.loadURL(origin+'/#command');
  await exists('.l-queue .l-event');
  const devices=(await api('/api/devices')).body.devices;
  assert.equal(await js('document.querySelectorAll(".l-queue .l-event").length'),devices.length);
  await click('[data-la="filter:2"]');
  await wait(q('.rw-device')+'?.textContent.includes("不可用")');
  await click('[data-la="filter:0"]');
  await click('.l-event-list .l-event');
  await wait(q('#l-history')+'?.textContent.includes("尚无操作")');
  assert.match(await text('.l-side'),/6 号逃生灯.*7 号报警器/s);
  assert(!posts.some(p=>p.path.startsWith('/api/device')));
  await shot('07-devices');
  await click('#sv-nav [data-sv=knowledge]');
  await wait(q('.k-feed')+'?.textContent.includes("索引未初始化")');
  await shot('09-uninitialized');
  seed(trace);
  await input('[data-kf=search] input','配电柜');
  await click('[data-kf=search] button');
  await exists('.k-hit');
  assert.match(await text('.k-source'),/演练资料/);
  await shot('09-lookup');
  await click('[data-ka=ask]');
  await input('#ix-form [name=question]','配电柜的指示灯');
  await click('#ix-form [type=submit]');
  await wait(q('.k-picked')+'?.textContent.includes("KB-006@1#s1")');
  assert.equal(JSON.parse(posts.filter(p=>p.path==='/api/knowledge/search').at(-1).body).query,'配电柜的指示灯');
  await click('[data-ka=read]');
  await wait(q('#ix-form')+'?.textContent.includes("SHA-256")');
  await click('#ix-form [data-ix=dismiss]');
  await click('[data-ka=documents]');
  await wait(q('.k-source')+'?.textContent.includes("ENG-WORK@1")');
  assert.match(await text('.k-source'),/待审核/);
  await click('.k-actions [data-ka=read]');
  await wait(q('#ix-form')+'?.textContent.includes("演练工程资料原文")');
  const draft='/api/knowledge/documents/ENG-WORK@1';
  const preview=(await api(draft)).body;
  await click('#ix-form [data-review=reject]');
  await click('#ix-form [data-ix=dismiss]');
  assert.equal((await api(draft)).body.status,'pending_review');
  await click('.k-actions [data-ka=read]');
  await click('#ix-form [data-review=approve]');
  await input('#ix-form [name=reason]','已核对本次演练的提取原文与来源');
  await shot('09-review');
  await click('#ix-form [type=submit]');
  await wait(q('.k-source')+'?.textContent.includes("已审核 · 待核验")');
  const reviewed=(await api(draft)).body;
  assert.equal(reviewed.status,'approved');
  assert.equal(reviewed.history[0].action,'approve');
  assert.equal(reviewed.history[0].reason,'已核对本次演练的提取原文与来源');
  assert.equal(reviewed.history[0].digest,preview.digest);
  assert.equal(posts.filter(p=>p.path===draft+'/review').length,1);
  await click('[data-ka=lessons]');
  await exists('.k-actions [data-ka=approve]');
  assert.match(await text('.k-source'),/复核角度/);
  await click('[data-ka=reject]');
  await click('#ix-form [data-ix=dismiss]');
  assert.equal((await api('/api/knowledge/lessons')).body.lessons.length,1);
  await click('[data-ka=approve]');
  await click('#ix-form [type=submit]');
  await wait(q('.k-feed')+'?.textContent.includes("暂无待审")');
  assert.equal((await api('/api/knowledge/lessons')).body.lessons.length,0);
  console.log('服务端角色、样例回放、只读设备、知识索引空态、本地问答、工程原文和两类审核核对完成');
}


async function launcher(f,camera) {
  const {origin,directory}=await f.managed(camera);
  const b=await browser(origin,'fusion01-launch-'+camera);
  try {
    await b.win.loadURL(origin+'/auth/login?next=missions');
    await b.login(false,directory);
    await b.click('#ins [data-ix="tab:7"]');
    const label=b.q('#ins [data-camera]');
    const image=b.q('#ins [data-preview] img');
    if (camera) {
      await b.wait(label+'?.textContent.includes("相机就绪") && '+image+'?.naturalWidth===480',15000);
      await b.exists('#ins .rw-samples[data-link=connected]');
      assert.equal((await b.api('/api/telemetry/latest')).body.source.origin,'synthetic');
    } else {
      await b.wait(label+'?.textContent.includes("未接入相机")');
      assert(!await b.js('!!'+image));
      assert.equal((await b.api('/api/robots')).body.robots[0].enabled,false);
    }
    assert.equal((await b.api('/api/missions')).body.missions.length,0);
    checkNetwork(b);
  } catch(error) {
    await b.diagnostic();
    throw error;
  } finally {
    b.win.destroy();
    await f.stopBackend();
  }
  console.log('同源一键启动及关停通过',camera?'TRON1-SIM':'无相机');
}

async function standalone() {
  const b=await browser('null','fusion01-file');
  try {
    await b.win.loadFile(join(state,'site','offline.html'),{hash:'inspection'});
    await b.wait('document.body.innerText.includes("XL-")');
    assert.equal(await b.text('#demo'),'离线演示');
    assert(await b.js('document.querySelector(".rw-return").hidden'));
    await b.click('#sv-nav [data-sv=orders]');
    await b.wait('document.body.innerText.includes("GD-")');
    await b.shot('offline-file-08');
    await b.click('.o-nav button','统计分析');
    await b.exists('.os-item');
    assert.match(await b.text('.os-legend'),/已销号/);
    await b.click('#sv-nav [data-sv=knowledge]');
    await b.exists('.k-feed');
    assert.deepEqual(b.paths,[join(state,'site','offline.html')]);
    assert.deepEqual(b.posts,[]);
    checkNetwork(b);
    console.log('独立文件离线打开，巡检、工单和知识中心未调用网络');
  } catch (e) {
    await b.diagnostic();
    throw e;
  } finally {b.win.destroy();}
}

async function offline(b) {
  const {click,wait,js,navigate,shot,posts,paths,exists,input,api}=b;
  const before=posts.length;
  await click('#demo');
  await navigate(()=>click('a[href^="/offline.html"]'));
  await exists('body[data-mode=offline] #ins:not([hidden]) [data-ix=new]');
  await wait('document.body.innerText.includes("XL-")');
  const start=paths.length;
  await click('#ins [data-ix=new]');
  await input('#ix-form [name=title]','本地样例隔离检查');
  await click('#ix-form .main');
  await wait('document.body.innerText.includes("本地样例隔离检查")');
  await shot('offline-02');
  assert.equal(posts.length,before);
  assert(!paths.slice(start).some(name=>name.startsWith('/api/')));
  await navigate(()=>click('.rw-return'));
  await exists('#ins:not([hidden]) [data-ix=new]');
  assert(!await js('document.body.innerText.includes("本地样例隔离检查")||document.body.innerText.includes("XL-")'));
  assert.equal((await api('/api/missions')).body.missions.length,0);
  assert.equal((await api('/api/work-orders')).body.total,0);
  console.log('离线原型独立建单不影响空库');
}

async function conflict(b) {
  const {click,js,input,exists,posts,api,wait,web,navigate,q,text,shot}=b;
  await click('#sv-nav [data-sv=inspect]');
  await click('#ins [data-ix=new]');
  await input('#ix-form [name=title]','回执中断与漏检演练');
  await click('#ix-form input[value=P04-CAB]');
  await click('#ix-form input[value=P04-SENSOR]');
  const creates=()=>posts.filter(p=>p.path==='/api/missions');
  const count=creates().length;
  await loseReply(b,'/api/missions');
  await js(`(()=>{const submit=document.querySelector('#ix-form [type=submit]');
    submit.click();submit.click();})()`);
  await exists('#rw-note [data-retry]');
  assert.equal(creates().length,count+1);
  const sent=creates().at(-1).body;
  await shot('04-lost-reply');
  await navigate(()=>web.reload());
  await click('#rw-note [data-retry]');
  await click('#ix-form [type=submit]');
  await exists('#mission-id');
  assert.equal(creates().length,count+2);
  assert.equal(creates().at(-1).body,sent);
  const mid=await text('#mission-id');
  const rows=(await api('/api/missions')).body.missions;
  assert.equal(rows.filter(m=>m.title===JSON.parse(sent).title).length,1);
  assert.equal(rows.find(m=>m.mission_id===mid).revision,1);
  const path='/api/missions/'+mid;
  await click('[data-ix=edit]');
  await input('#ix-form [name=title]','不允许覆盖并发修改');
  const prior=(await api(path)).body;
  const update={action:'edit',title:'双点位复核演练',targets:prior.targets.map(({target_id,requirement})=>({target_id,requirement})),
    action_id:randomUUID(),expected_revision:1};
  const result=await api(path+'/actions',update);
  assert.equal(result.status,200);
  await click('#ix-form [type=submit]');
  await wait(q('#rw-note')+'.textContent.includes("重新确认")');
  assert.equal((await api(path)).body.title,update.title);
  assert.equal((await api(path)).body.revision,2);
  assert(!await js('!!document.querySelector("[data-retry]")'));
  await shot('04-conflict');
  await click('#rw-note [data-refresh]');
  await wait(q('#ix-detail')+'?.textContent.includes("双点位复核演练")');
  await click('[data-ix=dispatch]');
  await click('#ix-form [type=submit]');
  await exists('#target');
  return mid;
}

async function unconnected(b,mid) {
  const {wait,click,js,shot,exists,text,api,q,input}=b;
  const path='/api/missions/'+mid;
  await wait(q('#ix-detail [data-camera]')+'?.textContent.includes("未接入相机")');
  assert(await js(q('#ix-detail [data-capture]')+'.disabled'));
  await click('#ix-detail [data-ix=observe]');
  await input('#ix-form [name=category]','electrical_anomaly');
  await input('#ix-form [name=note]','机柜点位文字观察，无图演练');
  assert(await js(q('#ix-form [data-insert]')+'.disabled'));
  await click('#ix-form [type=submit]');
  await click('#ix-form [type=submit]');
  await exists('.fx-summary');
  assert.match(await text('.fx-main'),/缺少证据/);
  assert(await js(q('[data-fx=report]')+'.disabled'));
  assert.equal((await api(path)).body.incidents.length,0);
  await shot('05-no-image');
  await click('.fx-main a','来源任务');
  await click('#ix-detail [data-ix=archive]');
  await click('#ix-form [type=submit]');
  assert(await js('!document.getElementById("ix-form").checkValidity()'));
  assert.equal((await api(path)).body.status,'active');
  await input('#ix-form [name=reason]','监测点未覆盖，安排后续复查');
  await click('#ix-form [type=submit]');
  await exists('#report-digest');
  const report=(await api(path+'/report')).body.snapshot;
  assert.deepEqual(report.coverage,{planned:2,covered:1,missed:1});
  assert.equal(report.evidence.length,0);
  assert.equal(report.incidents.length,0);
  assert.deepEqual(report.follow_ups.map(row=>row.reason).sort(),['abnormal','missed']);
  console.log('T04 · 重复提交防护、同号原文核对、版本冲突、无相机文字观察、缺图阻断和漏检说明');
  return report.follow_ups.find(row=>row.reason==='missed').follow_up_id;
}

// Prepare a rejected synthetic proposal with the server stopped. Never dispatch a command.
function seedRejectedProposal() {
  return execFileSync(process.env.PYTHON,['-B','-c',`
from contextlib import closing
from pathlib import Path
import sys
from evidence_store import EvidenceStore
from roadwatch_devices.service import Operations
root=Path(sys.argv[1])/'device-exercise'
with closing(Operations(root/'devices.sqlite3',EvidenceStore(root))) as service:
    incident=service.read(devices=True)['incident_id']
    op=service.mutate(None,dict(action_id='history-create',device_id='sim-success',
        expected_revision=1,incident_id=incident,capability='set_indicator',parameters=dict(indicator='green')))
    for action in ('submit','reject'):
        op=service.mutate(op['operation_id'],dict(action=action,action_id='history-'+action,
            expected_revision=op['revision']))
    assert op['state']=='rejected' and not op.get('command')
    print(op['operation_id'])
`,state]).toString().trim();
}

async function deviceHistory(b,id) {
  const {api,click,exists,wait,shot,q,text,posts}=b;
  const history=(await api('/api/device-operations/'+id)).body;
  assert.deepEqual(history.events.map(e=>e.state),['proposed','pending_authorization','rejected']);
  await click('#sv-nav [data-sv=command]');
  await click('.l-event-list [data-device="'+history.proposal.device_id+'"]');
  await wait(q('#l-history')+'?.textContent.includes("'+id+'")');
  const exported=JSON.parse((await download(b,'[data-la=export]','device-operations.json')).toString());
  assert.deepEqual(exported.map(op=>op.operation_id),[id]);
  await click('#l-history [data-operation="'+id+'"]');
  await exists('#ix-modal[open] #ix-form');
  const entry=await text('#ix-form');
  const stages=['提案待提交','等待人工授权','提案已拒绝'];
  history.events.forEach((event,i)=>assert(entry.includes(event.actor+' · '+stages[i])));
  assert(entry.includes(history.proposal.incident_id));
  assert.equal(history.review_status,'not_required');
  assert(entry.includes('无需核查'));
  await shot('07-operation');
  await click('#ix-form [data-ix=dismiss]');
  assert(!posts.some(p=>p.path.startsWith('/api/device')));
  console.log('07 · 只读核对模拟设备的拒绝记录、操作人、时间线和日志导出');
}

async function recovery(b,f,trace) {
  const mid=await conflict(b);
  await b.web.session.clearStorageData({storages:['cookies']});
  await b.exists('#rw-gate:not([hidden]) a[href^="/auth/login"]');
  assert.equal(await b.js('fetch("/api/evidence/'+trace.evidence_id+'/image").then(r=>r.status)'),404);
  assert.equal(b.failures.at(-1)[2],'NOT_FOUND');
  await b.shot('login-required');
  await b.navigate(()=>b.click('#rw-gate a[href^="/auth/login"]'));
  await b.input('input[type=password]','deliberately-invalid');
  await b.navigate(()=>b.js('document.forms[0].requestSubmit()'));
  assert.equal(b.failures.at(-1)[1],403);
  console.log('会话过期自动遮蔽，未登录原件与错误口令均被拒绝');
  await f.stopSim();
  const origin=await f.start(false);
  const other=await browser(origin,'fusion01-b');
  try {
    await other.win.loadURL(origin+'/index.html?mission='+trace.mission_id+'&view=report#tunnel');
    await other.exists('#rw-gate:not([hidden]) a[href^="/auth/login"]');
    await other.navigate(()=>other.click('#rw-gate a[href^="/auth/login"]'));
    await other.login();
    await other.exists('#report-digest');
    assert.equal(await other.text('#report-digest'),trace.report_sha256);
    assert.equal(await other.js('location.hash'),'#/missions/'+trace.mission_id+'/report');
    await other.win.loadURL(origin+'/#/missions/'+mid);
    const follow=await unconnected(other,mid);
    await retrace(other,trace);
    await followUp(other,follow,trace);
    await orderViews(other,trace);
    await smallScreen(other,trace);
    await standaloneOrder(other);
    await f.stopBackend();
    await other.click('#sv-nav [data-sv=inspect]');
    await other.exists('#rw-gate:not([hidden]) [data-refresh]');
    assert(!await other.js('document.body.innerText.includes("XL-")'));
    await other.shot('service-offline');
    const operation=seedRejectedProposal();
    await f.start(false);
    await other.click('#rw-gate [data-refresh]');
    await other.navigate(()=>other.click('#rw-gate a[href^="/auth/login"]'));
    await other.login();
    await other.exists('#ins [data-ix=new]');
    await deviceHistory(other,operation);
    assert(other.failures.some(([p,status])=>p==='/api/runtime/capabilities' && status===502));
    checkNetwork(other,([path,status]) => status===502 &&
      ['/api/runtime/capabilities','/api/robots','/api/telemetry/latest'].includes(path));
  } catch (error) {
    await other.diagnostic();
    throw error;
  } finally {other.win.destroy();}
  const base=await f.start(false,true);
  const standard=await browser(base,'fusion01-bundled');
  try {
    await standard.win.loadURL(base+'/auth/login?next=missions');
    await standard.login(true);
    await standard.wait('document.querySelector("[data-missions]").innerText.includes("团山隧道")');
    assert.equal((await standard.api(trace.report_path)).body.sha256,trace.report_sha256);
    await standard.shot('bundled');
    checkNetwork(standard);
    checkNetwork(b,([path,status,code]) =>
      (path==='/api/knowledge/search' && status===503 && code==='SERVICE_UNAVAILABLE') ||
      (/^\/api\/missions\/MIS-[0-9a-f]{32}\/actions$/.test(path) && status===409 && code==='REVISION_CONFLICT') ||
      (path==='/api/evidence/'+trace.evidence_id+'/image' && status===404 && code==='NOT_FOUND'));
    console.log('T07 · 同源会话、控制台、网络、禁用外域和原看板回切通过');
  } catch (error) {
    await standard.diagnostic();
    throw error;
  } finally {standard.win.destroy();}
}

function checkNetwork(b,expected=()=>false) {
  const login=([path,status,code])=>status===403 && code==='AUTH_REQUIRED' &&
    ['/api/missions','/auth/login','/api/robots','/api/telemetry/latest'].includes(path);
  assert.deepEqual(b.failures.filter(item=>!login(item) && !expected(item)),[]);
  console.log('已核对预期 HTTP 错误',b.failures.map(([,status,code])=>code||status).join(', ') || '无');
  assert(b.web.debugger.isAttached());
  assert.deepEqual(b.network,[]);
  assert.deepEqual(b.errors,[]);
  assert.deepEqual(b.violations,[]);
}

async function retrace(b,t) {
  const {win,origin,wait,exists,click,text,api,shot}=b;
  await win.loadURL(origin+'/index.html?mission='+t.mission_id+'&view=report#tunnel');
  await exists('#report-digest');
  assert.equal(await text('#report-digest'),t.report_sha256);
  await click('.rw-report a','当前工单');
  await click('.entries a[href*="'+t.work_order_id+'"]');
  await exists('#dispatch .facts[data-version="7"]');
  await click('#o-compare');
  await wait('[...document.querySelectorAll(".rw-compare img")].length===2 && [...document.querySelectorAll(".rw-compare img")].every(i=>i.naturalWidth>0)');
  await b.input('#ix-form input[type=range]','32');
  assert((await text('.rw-comparison-details')).includes(t.evidence_id));
  await shot('08-compare');
  await click('#ix-form [data-ix=dismiss]');
  await click('#o-evidence summary');
  assert.match(await text('#o-evidence details'),/第 2 次/);
  assert.equal(await text('#reference'),t.work_order_id);
  assert.equal((await api('/api/work-orders/'+t.work_order_id)).body.related_incident_id,t.event_id);
  await win.loadURL(origin+'/#/data/'+t.mission_id+'/'+t.evidence_id);
  await exists('#ix-modal[open] .rw-photo-meta');
  await wait('document.querySelector("#ix-modal img")?.naturalWidth>0');
  assert.equal(createHash('sha256').update(await download(b,'#ix-modal a[download]','restart.jpg')).digest('hex'),t.sha256);
  await shot('03-restart');
  await click('#ix-form .ix-btn','返回');
  console.log('T05 · 空库与离线隔离，重启和另一独立浏览器按编号查回同一报告、原图与协作单');
}

async function followUp(b,fid,t) {
  const {win,origin,api,click,wait,text,q,exists,input}=b;
  await win.loadURL(origin+'/#/missions/pending');
  await click('[data-ix="follow:'+fid+'"]');
  await click('#ix-form [type=submit]');
  await exists('#mission-id');
  const path='/api/missions/'+await text('#mission-id');
  const list=async()=> (await api('/api/missions/follow-ups')).body.follow_ups.find(row=>row.follow_up_id===fid);
  assert.equal((await list()).links[0].mission_id,await text('#mission-id'));
  await click('[data-ix=dispatch]');
  await click('#ix-form [type=submit]');
  await click('#ix-detail [data-ix=observe]');
  await input('#ix-form [name=category]','normal');
  await input('#ix-form [name=note]','演练复检，文字记录正常');
  await click('#ix-form [type=submit]');
  await click('#ix-form [type=submit]');
  await wait(q('#ix-detail')+'?.textContent.includes("演练 v3")');
  await click('#ins [data-ix="tab:8"]');
  await click('[data-ix="review:'+fid+'"]');
  await input('#ix-form [name=outcome]','已补检登记，现场另行核实');
  await click('#ix-form [type=submit]');
  await wait(q('#ix-detail')+'?.textContent.includes("演练 v4")');
  assert.equal(await list(),undefined);
  assert.equal((await api(path)).body.revision,4);
  assert.equal((await api(t.report_path)).body.sha256,t.report_sha256);
  await click('#ins [data-ix=new]');
  await input('#ix-form [name=title]','取消计划测试');
  await click('#ix-form input[value=P04-CAB]');
  await click('#ix-form [type=submit]');
  await click('#ix-detail [data-ix=cancelplan]');
  const cancelled='/api/missions/'+await text('#mission-id');
  await click('#ix-form [type=submit]');
  await wait(q('#ix-detail')+'?.textContent.includes("已取消")');
  assert.equal((await api(cancelled)).body.status,'cancelled');
  console.log('后续任务建立、正常复检、人工登记和计划取消通过');
}

async function smallScreen(b,t) {
  const {layout,origin,win,click,exists,shot,wait,q}=b;
  for (const width of [390,320]) {
    const take=label=>shot('narrow-'+width+'-'+label);
    await layout(width,width===320?640:844);
    await win.loadURL(origin+'/#/missions/'+t.mission_id);
    await exists('#mission-id');
    await take('02');
    await click('#demo');
    await click('#ix-form [data-ix=dismiss]');
    await click('#ins [data-ix=new]');
    await take('02-plan');
    await click('#ix-form [data-ix=dismiss]');
    await click('#ix-detail [data-ix=dataTask]');
    await exists('#dc .dc-file');
    await take('03');
    await click('#dc .dc-file');
    await take('03-image');
    await click('#ix-modal .rw-actions a','智能检测');
    await wait(q('#rw-result')+'?.dataset.mode==="enhance"');
    await take('04');
    await click('.ai-bottom [data-ai=meter]');
    await click('.ai-detail a','风险研判');
    await exists('.fx-summary');
    await take('05');
    assert(await b.js('[...document.querySelectorAll(".fx-types button")].every(el=>el.scrollWidth<=el.clientWidth+1)'));
    await click('.fx-types [data-fx="cat:environment_anomaly"]');
    await exists('.fx-summary');
    await click('.fx-summary .fx-btn.primary');
    await exists('#o-related');
    await take('08');
    await click('#o-related a[href*="'+t.work_order_id+'"]');
    await exists('[data-version="7"]');
    await click('#dispatch nav a','所属任务');
    await click('.ix-details a','任务消息');
    await click('.entries a');
    await click('#sv-nav [data-sv=team]');
    await click('.t-nodes [data-ta="node:2"]');
    await take('06');
    await click('#sv-nav [data-sv=command]');
    await click('.l-event-list .l-event');
    await take('07');
    await click('#sv-nav [data-sv=knowledge]');
    await exists('.k-feed');
    await take('09');
    await click('#sv-nav [data-sv=region]');
    await wait('!document.body.classList.contains("rw-blocked") && location.hash==="#region" && !window.scene01.busy',20000);
    await take('01-region');
    await click('#sv-nav [data-sv=scene]');
    await wait('!document.body.classList.contains("rw-blocked") && location.hash==="#xrx1" && !window.scene01.busy',20000);
    await take('01-tunnel');
    await click('#sceneTools [data-sv=cloud]');
    await click('[data-sc=close]');
  }
  await layout(1280,720);
  console.log('390 与 320 宽逐屏点击和命中检测通过');
}

async function orderViews(b,trace) {
  const {win,origin,click,wait,exists,js,text,shot,q,navigate,web,posts}=b;
  await win.loadURL(origin+'/#orders');
  await exists('#o-compare');
  const count=posts.length;
  await click('[data-oa="tab:stats"]');
  await exists('.os-item');
  assert.match(await text('.os-legend'),/已验收/);
  assert.equal(await text('.os-total strong'),'1');
  assert.equal(await text('[data-os=m-done] strong'),'100%');
  await click('[data-os=group-team]');
  await click('.os-comp-row');
  await click('[data-os=m-open]');
  assert.equal(await js('document.querySelectorAll(".os-item").length'),0);
  await click('[data-os=m-done]');
  await click('[data-os=basis-calendar]');
  await click('[data-os=mode-actual]');
  await shot('08-stats');
  const csv=(await download(b,'[data-os=csv]','orders.csv')).toString('utf8');
  assert(csv.includes(trace.work_order_id)&&csv.includes(trace.mission_id)&&csv.includes('已验收'));
  assert(!csv.includes('GD-'));
  await click('.os-item');
  await exists('#o-compare');
  assert.equal(await text('#reference'),trace.work_order_id);
  await click('[data-oa="tab:mine"]');
  await exists('.entries');
  assert.equal(await js('document.querySelectorAll(".ticket,.entries li").length'),0);
  await click('[data-oa=ledger]');
  await wait(q('.entries')+'?.textContent.includes("没有匹配")');
  await click('[data-oa="tab:all"]');
  await exists('#o-compare');
  await click('[data-oa="phase:other"]');
  await wait(q('.entries')+'?.textContent.includes("没有匹配")');
  await click('[data-oa="phase:resolved"]');
  await exists('.entries a[href*="'+trace.work_order_id+'"]');
  await click('[data-oa=filter]');
  await exists('details[open] #filters');
  await click('[data-oa=new]');
  await exists('details[open] #compose');
  await navigate(()=>web.reload());
  await exists('details[open] #compose');
  await shot('08-compose');
  assert.equal(posts.length,count);
}


async function standaloneOrder(b) {
  const {layout,win,origin,click,wait,exists,input,text,q,api,posts,shot}=b;
  await layout(1280,720);
  await win.loadURL(origin+'/#orders/new');
  await exists('details[open] #compose');
  for (const [key,value] of Object.entries({
    title:'独立演练工单',owner_role:'巡检班组',requirements:'在本机复核台账',priority:'low',
  })) await input('#compose [name='+key+']',value);
  const before=posts.filter(p=>p.path==='/api/work-orders').length;
  await click('#compose button','核对内容');
  await click('#compose button','取消');
  assert.equal(posts.filter(p=>p.path==='/api/work-orders').length,before);
  await click('#compose button','核对内容');
  await click('#confirm-create');
  await click('#dispatch .result a','查看工单');
  await exists('#order-action [data-action=approve]');
  const order=await text('#reference');
  const saved=(await api('/api/work-orders/'+order)).body;
  assert.equal(saved.title,'独立演练工单');
  assert.equal(saved.mission_id,null);
  assert.equal(saved.version,1);
  assert.equal(posts.filter(p=>p.path==='/api/work-orders').length,before+1);
  await click('[data-oa="tab:mine"]');
  await wait(q('.ticket')+'?.textContent.includes("独立演练工单")');
  await click('[data-oa=filter]');
  await exists('details[open] #filters');
  await input('#filters [name=priority]','low');
  await click('#filters button','应用筛选');
  await wait(q('#filters')+'.closest("details").open===false && '+q('#status')+'.textContent.includes("共 1 条")');
  await wait('document.querySelectorAll(".ticket").length===1 && '+q('.ticket')+'.textContent.includes("独立演练工单")');
  await shot('08-filter');
  await click('[data-oa=ledger]');
  await wait('location.hash==="#orders/ledger?priority=low" && document.querySelectorAll(".entries li").length===1');
  assert((await text('.entries')).includes('独立演练工单'));
  await click('[data-oa="tab:inbox"]');
  await click('#dispatch summary','发布站内通知');
  for (const [key,value] of Object.entries({
    title:'演练复测通知',content:'请查看本次独立工单',target:'order_id',destination:order,
  })) await input('#compose [name='+key+']',value);
  await click('#compose button','核对内容');
  await click('#confirm-create');
  await click('#dispatch .result a','查看消息');
  await wait(q('#dispatch')+'?.textContent.includes("请查看本次独立工单")');
  await click('#dispatch nav a','当前工单');
  await wait(q('#reference')+'?.textContent==="'+order+'"');
  assert.equal((await api('/api/work-orders/'+order)).body.version,1);
  await shot('08-standalone');
  await click('[data-oa="tab:stats"]');
  await wait(q('.os-total strong')+'?.textContent==="2"');
  assert.equal(await text('[data-os=m-done] strong'),'50%');
  await b.input('[data-os-select=type]','人工单');
  assert.equal(await text('.os-total strong'),'1');
  assert.equal(await text('[data-os=m-done] strong'),'0%');
  await click('[data-os=reset]');
  await layout(320,640);
  await click('[data-os=group-type]');
  await click('[data-os=m-open]');
  await exists('.os-item');
  await shot('narrow-320-08-stats');
  await click('.os-item');
  await wait(q('#reference')+'?.textContent==="'+order+'"');
  await layout(1280,720);
  console.log('独立工单、取消确认、优先级筛选及普通通知相互追溯通过');
}
