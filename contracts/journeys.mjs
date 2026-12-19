import {assistant, dashboard, directory, page} from '../docs/agent-team-example.mjs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';

const robot = '/api/robots/TRON1-01';
const capture = {'X-RoadWatch-Capture':'1'};
const missions = '/api/missions';
const knowledge = '/api/knowledge';
const sessions = '/api/swarm/sessions';

export async function journeys(call) {
  const get = (path, status=200, headers, options) => call('GET', path, undefined, status, headers, options);
  const post = (path, body, status=200, headers) => call('POST', path, body, status, headers);
  assert.deepEqual(await get('/api/health'), {status:'ok'});
  await get('/api/health?x=1',400);
  for (const path of ['/api/ready','/api/runtime/status']) {
    assert.deepEqual(await get(path+'?token=x',403), {error:'当前操作需要认证'});
  }
  const missing = sessions+'/SWARM-'+'0'.repeat(32);
  const teamPaths = ['/api/agents','/api/agents/status',missing+'/overview',missing+'/timeline'];
  for (const path of teamPaths) await get(path+'?invalid=x',403);
  await get("/api/devices",403);
  const capabilities = await get('/api/runtime/capabilities');
  assert.equal(capabilities.authentication.mode,'session');
  assert.equal(capabilities.swarm.live_enabled,true);
  assert.equal(capabilities.robot.enabled,true);
  assert.equal(capabilities.rag.configured,true);
  assert.equal(capabilities.model.configured,true);
  await get('/auth/login');
  await get(missions, 403);
  await post('/auth/login', new URLSearchParams({password:'wrong'}), 403);
  await post('/auth/login', new URLSearchParams({password:'roadwatch-mock-only'}), 403, {origin:null});
  await post('/auth/login?next=missions', new URLSearchParams({password:'roadwatch-mock-only'}), 303);
  for (const path of ['/api/ready','/api/runtime/status']) {
    await get(path,403,{cookie:'rw_session=expired'});
    await get(path,403,{origin:'https://invalid.example'});
    assert.deepEqual(await get(path+'?unused=1',400),{error:'不支持查询参数'});
  }
  for (const path of teamPaths) {
    await get(path,403,{cookie:'rw_session=expired'});
    await get(path,403,{origin:'https://invalid.example'});
    await get(path+'?unknown=x',400);
  }
  for (const resource of ['/overview','/timeline']) await get(missing+resource,404);
  for (const query of ['limit=0','limit=101','after=1&after=1','after=9223372036854775808','after=']) {
    await get(missing+'/timeline?'+query,400);
  }
  const roster = await directory(get);
  assert.deepEqual(roster.agents.map(a=>a.id),['sense','analysis','handle','summarize']);
  // Python also seeds a separate conflict session, which may still be running at login.
  let initial = await dashboard(get);
  for (let i=0; i<100 && initial.human_pending_count<initial.total_sessions; i++) {
    await pause(50);
    initial = await dashboard(get);
  }
  assert.equal(initial.session_counts.needs_review,initial.total_sessions);
  for (const item of initial.pending_items) {
    const review = await assistant(item.session_id,get);
    assert.equal(review.assessment.finding,'conflict');
    assert.equal(review.assessment.severity,'unassessed');
    assert.deepEqual(review.evidence.sensors.filter(s=>s.usage==='conflict').map(s=>s.id),['SN-A1','SN-A2']);
  }
  const runtime = await get('/api/runtime/status');
  assert.deepEqual(runtime.readiness, await get('/api/ready'));
  assert.equal(runtime.readiness.ready,true);
  assert.equal(runtime.components.model.reason_code,'MOCK_MODEL');
  assert.equal(runtime.components.runtime.state,'ok');
  await get(missions, 403, {cookie:'rw_session=expired'});
  await post('/api/charts', {action:'reset'}, 403, {origin:'https://invalid.example'});
  await post('/api/charts', {action:'reset'}, 403, {origin:null});
  const {revision} = await get('/api/charts');
  assert.equal((await post('/api/charts', {action:'reset',revision})).revision, revision+1);
  await post('/api/charts', {action:'reset',revision}, 409);
  await get('/api/events?after=-1',400);
  const feed = await get('/api/events?after=0&limit=1');
  assert(feed.events.length);
  await get('/api/events?after='+feed.next_cursor);
  await get('/api/robots');
  await get(robot+'/status');
  await get(robot+'/stream');
  await get(robot+'/frame');
  await post(robot+'/capture', undefined, 403);
  const photo = async fields => {
    const {evidence_id:id} = await post(robot+'/capture', undefined, 201, capture);
    await call('PATCH','/api/evidence/'+id,fields,200);
    return id;
  };
  const fields = {inspection_point_id:'P04',category:'other',description:'演练',risk_level:'low'};
  const id = await photo(fields);
  await get('/api/evidence?limit=1&offset=0');
  const record = await get('/api/evidence/'+id);
  const original = await get('/api/evidence/'+id+'/image',200,undefined,{expectedMime:record.mime_type});
  assert.equal(original.length,record.file_size);
  assert.equal(createHash('sha256').update(original).digest('hex'),record.sha256);
  const report = {evidence_id:id,...fields};
  const accepted = await post('/api/events',report,201);
  assert.equal((await post('/api/events',report)).id,accepted.id);

  async function spatial(path) {
    const {grid} = await get(path);
    const bytes = await get(path+'/grid');
    assert.equal(bytes.length,grid.width*grid.height);
    assert(new Int8Array(bytes).every(v=>v>=-1 && v<=100));
  }
  await spatial('/api/spatial/replay');
  await get(sessions);
  const event = feed.events[0];
  const {session_id} = await post(sessions,{incident_id:event.id},201);
  assert.equal((await post(sessions,{evidence_id:event.evidence_id},201)).session_id,session_id);
  const session = sessions+'/'+session_id;
  const wait = async (check, path=session) => {
    for(let i=0;i<100;i++) {
      const current = await get(path);
      assert.notEqual(current.status,'failed',current.error);
      if(check(current)) return current;
      await pause(50);
    }
    assert.fail('Session did not reach expected decision');
  };
  const first = await get(session+'/stream');
  assert.equal(first.sequence,1);
  const next = await get(session+'/stream?after=0',200,{'Last-Event-ID':'1'});
  assert.equal(next.sequence,2);
  await spatial(session+'/spatial');
  for(const action of ['supply_photo','approve','acknowledge','feedback','accept']) {
    const {pending_action:p} = await wait(s=>s.pending_action?.actions.includes(action));
    const view = await assistant(session_id,get);
    const {reason,...pending} = p;
    assert.deepEqual(view.pending_action,pending);
    assert.equal(view.active_agent,null);
    assert.deepEqual(view.next_step.required_inputs[action],
      ['supply_photo','feedback'].includes(action)?['note','evidence_refs']:['note']);
    const load = await dashboard(get);
    assert.equal(load.human_pending_count,initial.human_pending_count+1);
    assert(load.pending_items.some(item=>item.session_id===session_id));
    assert.equal(load.session_counts[view.status],1);
    assert(view.evidence.photos.some(x=>x.id===event.evidence_id));
    const body = {action,action_id:'test-'+action,note:'人工确认',interrupt_id:p.interrupt_id};
    for(const key of ['expected_version','work_order_id']) if(key in p) body[key]=p[key];
    if(['supply_photo','feedback'].includes(action)) {
      body.evidence_refs = [await photo({mission_id:'M-04',inspection_point_id:event.location})];
    }
    await post(session+'/actions',body,202);
  }
  const done = await wait(s=>s.status==='completed');
  const view = await assistant(session_id,get);
  assert.equal(view.report_id,done.report_id);
  assert.equal(view.lesson_id,done.lesson_id);
  assert.equal(view.work_order.accepted,true);
  assert.equal(view.assessment.decision,'plan');
  assert.equal(view.pending_action,null);
  assert.equal(view.next_step.owner,'none');
  assert.equal(view.provenance.execution,'mock_model');
  assert(view.evidence.knowledge.some(k=>k.usage==='cited' && k.version));
  assert(view.evidence.photos.some(p=>p.usage==='receipt'));
  assert.equal((await dashboard(get)).human_pending_count,initial.human_pending_count);
  const items = [];
  let after = 0;
  for (;;) {
    const history = await page(session_id,after,3,get);
    assert.equal(history.last_sequence,view.last_sequence);
    for (const item of history.items) {
      assert(item.sequence>after);
      assert.equal(item.id,session_id+'/'+item.sequence);
      items.push(item);
    }
    assert(history.next_after>after);
    after = history.next_after;
    if (!history.has_more) break;
  }
  assert.deepEqual(items.filter(i=>i.version).map(i=>i.version),[1,2,3,4,5]);
  assert.deepEqual(items.slice(-3).map(i=>i.type),['report.created','lesson.pending_review','session.completed']);
  assert.deepEqual((await page(session_id,after,1,get)).items,[]);
  await get(session+'/stream?after=0');
  await get(session+'/messages');
  await get(session+'/report');
  await post(session+'/cancel',{},409);
  await post(session+'/retry',{},409);
  const cancelled = await post(sessions,{incident_id:accepted.id},201);
  await get(sessions+'/'+cancelled.session_id+'/stream');
  await post(sessions+'/'+cancelled.session_id+'/cancel',{},202);
  assert.equal((await assistant(cancelled.session_id,get)).status,'cancelled');
  await get(sessions+'/'+cancelled.session_id+'/stream?after=0',200,undefined,{streamUntil:'session.cancelled'});

  await get(missions);
  const {categories} = await get(missions+'/catalog?mode=exercise');
  assert.deepEqual(categories,(await get('/api/evidence')).categories);
  assert.deepEqual(Object.entries(categories), [
    ['lining_crack','衬砌裂缝'], ['water_leak','渗漏水'], ['lining_damage','衬砌破损'],
    ['road_obstacle','路面障碍物'], ['fire_facility','消防设施异常'], ['lighting','照明设施异常'],
    ['evacuation_passage','疏散通道异常'], ['environment_anomaly','环境异常'],
    ['equipment_overtemperature','设备温度异常'], ['electrical_anomaly','电气异常'],
    ['meter_reading_anomaly','仪表读数异常'], ['indicator_anomaly','机柜指示灯异常'], ['other','其他异常'],
  ]);
  const target_id = 'P02-LIN';
  const plan = {title:'演练',mode:'exercise',action_id:'plan',expected_revision:0,
    targets:[{target_id,requirement:'核验'}]};
  async function reviewMission(decision) {
    const request = {...plan,action_id:'plan-'+decision};
    const receipt = await post(missions,request,201);
    assert.deepEqual(await post(missions,request,201),receipt);
    const mission = missions+'/'+receipt.mission_id;
    await get(mission);
    await post(mission+'/actions',{action:'activate',action_id:'start-'+decision,expected_revision:1});
    const evidence = await post(mission+'/captures',{target_id,action_id:'capture-'+decision,expected_revision:2},201,capture);
    const observation = await post(mission+'/observations',{target_id,action_id:'observe-'+decision,expected_revision:3,
      observed_at:new Date().toISOString(),category:'lining_crack',result:'abnormal',note:'检查',
      evidence_ids:[evidence.evidence_id]},201);
    const incident = await post(mission+'/incidents',{action_id:'incident-'+decision,expected_revision:4,risk_level:'low',
      observation_id:observation.observation_id,evidence_id:evidence.evidence_id},201);
    await get(mission+'/history?target_id='+target_id);
    const created = await post(sessions,{incident_id:incident.event_id},201);
    const path = sessions+'/'+created.session_id;
    const gates = decision==='reject' ? ['reject'] : ['approve','acknowledge','request_review'];
    const actions = [['approve','reject','request_review'],['acknowledge','request_review'],['feedback','request_review']];
    for (const [index,action] of gates.entries()) {
      const state = await wait(s=>s.pending_action?.expected_version===index+1,path);
      const {actions:available,interrupt_id,expected_version,work_order_id} = state.pending_action;
      assert.deepEqual(available,actions[index]);
      const input = {action_id:'review-'+action,action,note:'人工核对',interrupt_id,expected_version,work_order_id};
      await post(path+'/actions',{...input,expected_version:expected_version+1},409);
      await post(path+'/actions',input,202);
      await post(path+'/actions',input,202);
      await post(path+'/actions',{...input,note:'不同操作'},409);
    }
    const review = await wait(s=>s.status==='needs_review',path);
    assert.deepEqual(review.pending_action.actions,['record_review']);
    assert.equal(review.work_order.status,decision==='reject'?'rejected':'needs_review');
    assert.deepEqual(review.work_order.receipts.map(item=>item.action),gates);
    assert.equal(review.work_order_version,gates.length+1);
    await post(path+'/actions',{interrupt_id:review.pending_action.interrupt_id,
      action_id:'finish',action:'record_review',note:'已登记复核'},202);
    const done = await wait(s=>s.status==='completed',path);
    assert.equal(done.report_id,null);
    assert.equal(done.lesson_id,null);
    assert.equal((await get(path+'/messages')).at(-1).kind,'review_record');
    await get(path+'/report',404);
    await post(mission+'/observations',{target_id,action_id:'correct-'+decision,expected_revision:5,
      observed_at:new Date().toISOString(),result:'normal',note:'更正',supersedes:observation.observation_id},201);
    await post(mission+'/actions',{action:'close',action_id:'close-'+decision,expected_revision:6});
    const closed = await get(mission+'/report');
    const maintenance = closed.snapshot.follow_ups.filter(item=>item.reason==='maintenance');
    assert.deepEqual(maintenance.map(item=>item.order_id),[review.work_order.order_id]);
    assert.equal(maintenance[0].observation_id,observation.observation_id);
    assert.equal(closed.snapshot.evidence.find(item=>item.evidence_id===evidence.evidence_id).observation_id,
      observation.observation_id);
    return {mission,closed};
  }
  const {mission,closed} = await reviewMission('reject');
  await reviewMission('request_review');
  const {follow_ups} = await get(missions+'/follow-ups');
  const follow = await post(missions,{...plan,action_id:'follow-plan'},201);
  const link = {action:'associate',action_id:'associate',mission_id:follow.mission_id,
    expected_revision:follow.revision,follow_up_id:follow_ups.find(item=>item.mission_id===closed.snapshot.mission_id).follow_up_id};
  assert.equal((await post(missions+'/follow-ups',link)).follow_up_id,link.follow_up_id);
  assert.deepEqual(await get(mission+'/report'),closed);
  await post(missions+'/follow-ups',{},400);

  for (const [category,label] of Object.entries(categories).slice(7,-1)) {
    const values = {...fields,category};
    const ref = await photo(values);
    const path = '/api/evidence/'+ref;
    const invalid = category+'_x';
    await call('PATCH',path,{category:invalid},400);
    await post('/api/events',{...values,evidence_id:ref,category:invalid},400);
    assert.equal((await get(path)).category,category);
    const reported = await post('/api/events',{...values,evidence_id:ref},201);
    assert.equal(reported.event.category_label,label);
    assert(reported.event.title.includes(label));
    assert.equal((await get(path)).event_id,reported.id);

    const created = await post(missions,{...plan,action_id:'create-'+category},201);
    const root = missions+'/'+created.mission_id;
    await post(root+'/actions',{action:'activate',action_id:'start-'+category,expected_revision:1});
    const frame = await post(root+'/captures',{target_id,action_id:'capture-'+category,expected_revision:2},201,capture);
    const obs = {target_id,observed_at:new Date().toISOString(),note:'人工检查',result:'abnormal',
      expected_revision:3,evidence_ids:[frame.evidence_id]};
    for (const [n,bad] of [{category:invalid},{},{result:'normal',category}].entries()) {
      await post(root+'/observations',{...obs,...bad,action_id:'bad-'+n+'-'+category},400);
    }
    const {observation_id} = await post(root+'/observations',{...obs,category,action_id:'observe-'+category},201);
    const {event_id} = await post(root+'/incidents',{observation_id,evidence_id:frame.evidence_id,
      risk_level:'low',action_id:'report-'+category,expected_revision:4},201);
    assert.equal((await get(root)).observations[0].category,category);
    const history = await get(root+'/history?target_id='+target_id);
    assert.deepEqual(history.precedents,[]);
    await post(root+'/actions',{action:'choose_lesson',action_id:'invalid-choice-'+category,expected_revision:5,
      observation_id,document_id:'EXP-'+'0'.repeat(32),version:1,adopt:true},409);
    assert.deepEqual((await get(root)).lesson_choices,[]);
    assert.equal(history.recurrence.category,category);
    assert.equal(history.recurrence.occurrences,1);
    await post(root+'/actions',{action:'close',action_id:'close-'+category,expected_revision:5});
    const {snapshot} = await get(root+'/report');
    assert.equal(snapshot.observations[0].category,category);
    assert.equal(snapshot.incidents[0].event_id,event_id);
    assert.equal(snapshot.evidence[0].sha256,frame.sha256);
  }

  await post(knowledge+'/search',{query:'配电柜'});
  const {lessons} = await get(knowledge+'/lessons');
  await post(knowledge+'/lessons/'+lessons[0].document_id+'/review',{action:'approve'});
  const {documents} = await get(knowledge+'/documents');
  const pending = documents.filter(doc=>doc.status==='pending_review');
  for(const [i,{revision,digest}] of pending.slice(0,2).entries()) {
    const doc = knowledge+'/documents/'+revision;
    await get(doc+'?offset=0');
    const action = i ? 'reject' : 'approve';
    const body = {action,digest,reason:'已核对'};
    assert.equal((await post(doc+'/review',body)).status,i?'rejected':'approved');
    await post(doc+'/review',body,409);
  }
  const released = documents.find(doc=>doc.document_id==='ENG-MOCK-DRAIN' && doc.status==='released');
  const searchDrain = () => post(knowledge+'/search',{query:'排水沟'});
  assert((await searchDrain()).results.some(hit=>hit.revision_digest===released.digest));
  const doc = knowledge+'/documents/'+pending[0].revision;
  const {digest} = await get(doc);
  await post(doc+'/conflict',{other:pending[1].revision,digest,reason:'演练冲突'});
  await post(knowledge+'/documents/'+released.revision+'/conflict',
    {other:pending[0].revision,digest:released.digest,reason:'已发布资料冲突'});
  const conflict = await searchDrain();
  assert.equal(conflict.outcome,'conflict');
  assert.deepEqual(conflict.results,[]);
  assert.deepEqual(conflict.matches,[]);
  const {results} = await post(knowledge+'/search',{query:'核对图像'});
  assert(!results.some(hit=>pending.some(item=>item.revision===hit.document_id+'@'+hit.version)));
  await deviceJourney(get,post,accepted.id);
}

async function deviceJourney(get,post,wrongIncident) {
  const base = '/api/device-operations';
  const {incident_id,devices} = await get('/api/devices');
  assert.equal(devices.length,6);
  await get(base+'?limit=101',400);
  await get(base+'?actor=me',400);
  const proposal = {action_id:'create',incident_id,device_id:'sim-success',expected_revision:1,
    capability:'set_indicator',parameters:{indicator:'amber'}};
  assert.equal((await post(base,{...proposal,incident_id:wrongIncident},409)).code,'invalid_evidence');
  for (const target_id of ['P04','P04-CAB']) {
    const mission=await post(missions,{title:'不匹配的设备',mode:'exercise',targets:[{target_id,requirement:'核对'}],
      action_id:'wrong-'+target_id,expected_revision:0},201);
    const root=missions+'/'+mission.mission_id;
    await post(root+'/actions',{action:'activate',action_id:'start-'+target_id,expected_revision:1});
    const {evidence_id}=await post(root+'/captures',{target_id,action_id:'frame-'+target_id,expected_revision:2},201,capture);
    const {observation_id}=await post(root+'/observations',{target_id,action_id:'note-'+target_id,expected_revision:3,
      observed_at:new Date().toISOString(),result:'abnormal',category:'indicator_anomaly',note:'异常',evidence_ids:[evidence_id]},201);
    const {event_id}=await post(root+'/incidents',{action_id:'report-'+target_id,expected_revision:4,
      observation_id,evidence_id,risk_level:'low'},201);
    assert.equal((await post(base,{...proposal,action_id:'deny-'+target_id,incident_id:event_id},409)).code,'invalid_evidence');
  }
  const target_id = 'P04-SENSOR';
  const mission = await post(missions,{title:'模拟设备',mode:'exercise',targets:[{target_id,requirement:'核对'}],
    action_id:'device-plan',expected_revision:0},201);
  const root = missions+'/'+mission.mission_id;
  await post(root+'/actions',{action:'activate',action_id:'device-start',expected_revision:1});
  const {evidence_id} = await post(root+'/captures',{target_id,action_id:'device-photo',expected_revision:2},201,capture);
  const {observation_id} = await post(root+'/observations',{target_id,action_id:'device-note',expected_revision:3,
    observed_at:new Date().toISOString(),result:'abnormal',category:'other',note:'异常',evidence_ids:[evidence_id]},201);
  const {event_id} = await post(root+'/incidents',{action_id:'device-report',expected_revision:4,
    observation_id,evidence_id,risk_level:'low'},201);
  const managed = await post(base,{...proposal,incident_id:event_id,action_id:'managed'},201);
  assert.equal(managed.proposal.context.mission.observation_id,observation_id);
  const actions = base+'/'+managed.operation_id+'/actions';
  await post(actions,{action:'submit',action_id:'managed-submit',expected_revision:1});
  await post(actions,{action:'authorize',action_id:'managed-approve',expected_revision:2});
  await post(root+'/observations',{target_id,action_id:'device-correct',expected_revision:5,
    observed_at:new Date().toISOString(),result:'normal',note:'更正',supersedes:observation_id},201);
  const blocked = await post(actions,{action:'dispatch',action_id:'managed-dispatch',expected_revision:3},409);
  assert.equal(blocked.code,'invalid_evidence');
  const pending = await post(base,{...proposal,action_id:'withdraw'},201);
  const path = base+'/'+pending.operation_id;
  const act = (action,expected_revision,status=200,action_id='withdraw-'+action) =>
    post(path+'/actions',{action,expected_revision,action_id},status);
  await act('submit',1);
  const approval = await act('authorize',2);
  assert.equal((await act('revoke',2,409)).code,'revision_conflict');
  const revoked = await act('revoke',3);
  assert.equal(revoked.state,'revoked');
  assert.deepEqual(revoked.authorization,approval.authorization);
  assert.deepEqual(await act('revoke',3),revoked);
  assert.equal((await act('dispatch',3,409,'withdraw-revoke')).code,'action_conflict');
  assert.equal((await act('dispatch',4,409)).code,'invalid_transition');
  const event = (await get(path)).events.at(-1);
  assert.equal(event.action_id,'withdraw-revoke');
  assert.equal(event.actor,approval.authorization.actor);
  assert.equal(event.command_id,null);
  assert.equal((await post(base,{...proposal,expected_revision:1.25},400)).code,'invalid_request');
  const declined = await post(base,{...proposal,action_id:'decline'},201);
  const decision = base+'/'+declined.operation_id+'/actions';
  await post(decision,{action:'submit',action_id:'decline-submit',expected_revision:1});
  await post(decision,{action:'reject',action_id:'decline-reject',expected_revision:2});
  await post(decision,{action:'dispatch',action_id:'decline-send',expected_revision:3},409);
  await post(base,{...proposal,parameters:{indicator:'red'}},400);
  for (const key of ['actor','destination','verification','acknowledgment','reported','work_order_id'])
    await post(base,{...proposal,[key]:'forged'},400);
  for (const device of devices) {
    const {device_id} = device;
    const body = {...proposal,device_id,action_id:'new-'+device_id};
    if (device_id==='sim-unavailable') {
      await post(base,body,409);
      continue;
    }
    const created = await post(base,body,201);
    assert.deepEqual(await post(base,body,201),created);
    await post(base,{...body,parameters:{indicator:'off'}},409);
    const path = base+'/'+created.operation_id;
    const act = (action,expected_revision,status=200) => post(path+'/actions',
      {action,expected_revision,action_id:device_id+'-'+action},status);
    await act('dispatch',1,409);
    await act('submit',1);
    await act('authorize',1,409);
    const approval = await act('authorize',2);
    assert.deepEqual(approval.authorization.proposal,created.proposal);
    const receipt = await act('dispatch',3);
    assert.equal(receipt.state,'dispatched');
    assert.equal(receipt.revision,4);
    assert.equal(receipt.acknowledgment,undefined);
    assert.equal(receipt.readback,undefined);
    assert.deepEqual(await act('dispatch',3),receipt);
    const detail = await get(path);
    assert.deepEqual(detail.command,receipt.command);
    assert.equal(detail.revision,detail.events.length);
    detail.events.forEach((event,i)=>{
      assert.equal(event.sequence,i+1);
      assert.equal(event.event_id,created.operation_id+'/'+(i+1));
      assert.equal(event.command_id,i<3 ? null : receipt.command.command_id);
    });
    const projected = (await get('/api/devices')).devices.find(d=>d.device_id===device_id);
    const review = {action_id:'review-'+device_id,command_id:receipt.command.command_id,
      expected_revision:detail.revision,opinion:'consistent',note:'检查'};
    const url = path+'/reviews';
    assert.deepEqual(detail.reviews,[]);
    const reason = {'sim-success':'match','sim-refusal':'device_refused','sim-ambiguous':'reported_uncertain',
      'sim-mismatch':'mismatch'}[device_id];
    assert.equal(detail.verification_summary?.reason_code,reason);
    if (['verified','acknowledged'].includes(detail.state)) {
      assert.equal(detail.review_status,'not_required');
      assert.equal((await post(url,review,409)).code,'invalid_transition');
    } else {
      assert.equal(detail.review_status,'pending');
      await post(url,review,403,{cookie:null});
      await post(url,review,403,{cookie:'rw_session=expired'});
      await post(url,review,403,{origin:'https://invalid.example'});
      await post(url,review,415,{'content-type':'text/plain'});
      await post(url,{...review,note:'x'.repeat(17000)},413);
      for (const fields of [{actor:'other'},{at:'now'},{state:'verified'},{opinion:'approved'},
          {note:' '},{note:'😃'.repeat(501)},{note:'x\u0000'},{note:'\ud800'}]) {
        assert.equal((await post(url,{...review,...fields},400)).code,'invalid_request');
      }
      for (const [fields,code] of [[{action_id:body.action_id},'action_conflict'],
          [{command_id:'wrong'},'scope_conflict'],[{expected_revision:4},'revision_conflict']]) {
        assert.equal((await post(url,{...review,...fields},409)).code,code);
      }
      const row = await post(url,{...review,note:'　检查 '},201);
      assert.deepEqual(await post(url,review,201),row);
      assert.equal(row.sequence,1);
      assert.equal(row.note,review.note);
      assert.equal((await post(url,{...review,note:'不同'},409)).code,'action_conflict');
      if (device_id!=='sim-refusal') {
        assert.equal((await post(url,{...review,action_id:'review-sim-refusal'},409)).code,'action_conflict');
      }
      const second = await post(url,{...review,action_id:review.action_id+'-2',note:'😃'.repeat(500)},201);
      assert.equal(second.sequence,2);
      assert.deepEqual(await get(path),{...detail,review_status:'recorded',reviews:[row,second]});
      assert.deepEqual(await act('dispatch',3),receipt);
      assert.deepEqual((await get('/api/devices')).devices.find(d=>d.device_id===device_id),projected);
      assert.deepEqual(await get(path+'/stream?after='+(detail.revision-1)),detail.events.at(-1));
    }
    assert.deepEqual(projected.reported,detail.readback?.state ?? null);
    assert.deepEqual(projected.desired,receipt.command.desired);
    assert.equal(projected.outstanding,device_id==='sim-timeout' ? receipt.command.command_id : null);
    assert.equal(projected.hold,device_id==='sim-ambiguous');
    assert.equal(detail.authorization.consumed_by,receipt.command.command_id);
    assert.equal(detail.state,({'sim-success':'verified','sim-refusal':'failed','sim-timeout':'acknowledged',
      'sim-ambiguous':'unknown','sim-mismatch':'verification_failed'})[device_id]);
    const history = await get(base+'?incident_id='+incident_id+'&device_id='+device_id+'&limit=1');
    assert.equal(history.operations[0].operation_id,created.operation_id);
    if (device_id==='sim-success') {
      assert.deepEqual(detail.events.map(e=>e.state),['proposed','pending_authorization','authorized','dispatched',
        'acknowledged','readback_received','verified']);
      assert.deepEqual(await get(path+'/stream'),detail.events[0]);
      assert.deepEqual(await get(path+'/stream?after=0',200,{'Last-Event-ID':'4'}),detail.events[4]);
      await get(path+'/stream?after=-1',400);
      await get(path+'/stream',403,{cookie:'rw_session=expired'});
      await post(base,{...body,action_id:'stale'},409);
    }
  }
}
