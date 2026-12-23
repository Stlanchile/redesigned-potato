import {assistant, dashboard, directory, page} from '../docs/agent-team-example.mjs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';

const robot = '/api/robots/TRON1-01';
const capture = {'X-RoadWatch-Capture':'1'};
const missions = '/api/missions';
const knowledge = '/api/knowledge';
const sessions = '/api/swarm/sessions';

const orders = '/api/work-orders';
const notifications = '/api/notifications';
const lookup = '/api/dispatch/receipts/lookup';
const unknownOrder = 'WO-MAN-'+'f'.repeat(32);
const unknownNotice = 'N-P-'+'f'.repeat(32);

async function officeJourney(get,post,reject,sid,incident_id) {
  const check = (path,data,status,code) => reject(data ? 'POST' : 'GET',path,data,status,code);
  const order_id = 'WO-'+incident_id;
  const link = orders+'/'+order_id;
  const list = await get(orders+'?incident_id='+incident_id);
  assert.equal(list.partial,false);
  assert.equal(list.locator.state,'ordered');
  assert.equal(list.locator.session_id,sid);
  assert.deepEqual(list.items.map(row=>row.order_id),[order_id]);
  const original = await get(link);
  assert.equal(original.status,'resolved');
  assert.equal(original.version,5);
  assert.equal(original.receipts.length,4);
  assert.equal(original.accepted,true);
  const trail = await get(link+'/timeline');
  assert.equal(trail.total,9);
  assert.deepEqual(trail.items.filter(item=>item.type==='approval.received').map(item=>item.action_id),
    ['test-approve','test-acknowledge','test-feedback','test-accept']);
  assert.deepEqual(trail.items.filter(item=>item.version).map(item=>item.version),[1,2,3,4,5]);
  assert.equal((await get(notifications+'?order_id='+order_id+'&type=work_order')).total,5);
  await check(orders+'?limit=101',undefined,400,'INVALID_CURSOR');
  await check(orders+'?source=demo',undefined,400,'INVALID_REQUEST');
  await check(orders+'?incident_id=EVT-API-FFFFFFFFFFFF',undefined,404,'NOT_FOUND');
  await check(orders+'/'+unknownOrder,undefined,404,'NOT_FOUND');
  await check(link+'?write=1',undefined,400,'INVALID_REQUEST');
  await check(link+'/timeline?cursor=unknown',undefined,400,'INVALID_CURSOR');
  await check(orders+'/'+unknownOrder+'/timeline',undefined,404,'NOT_FOUND');
  const draft = {title:'核对值班交接',owner_role:'值班席',requirements:'提交文字说明',
    priority:'high',due_at:'2026-12-18T18:00:00+08:00',action_id:'dispatch-create'};
  await check(orders,{...draft,related_incident_id:incident_id},400,'INVALID_REQUEST');
  await check(orders,{...draft,source:'swarm'},400,'INVALID_REQUEST');
  const creation = await post(orders,draft,201);
  const oid = creation.order_id;
  assert.match(oid,/^WO-MAN-[0-9a-f]{32}$/);
  const path = orders+'/'+oid;
  const actions = path+'/actions';
  const supplement = await post(orders,{...draft,action_id:'supplement',relation:'supplement',
    related_order_id:order_id,reason:'协助资料核对'},201);
  assert.deepEqual((await get(link)).supplements,[supplement.order_id]);
  assert.equal((await get(orders+'?related_incident_id='+incident_id)).total,1);
  assert.equal((await get(orders+'?related_order_id='+order_id)).total,1);
  assert.equal((await get(orders+'/'+supplement.order_id)).related_incident_id,incident_id);
  const snapshot = await get(orders+'?source=manual&priority=high&limit=1');
  assert(snapshot.next_cursor);
  const action = {action:'approve',note:'同意',expected_version:1,action_id:'dispatch-approve'};
  await check(actions,{...action,action:'accept'},409,'STATE_CONFLICT');
  await check(actions,{...action,action:'edit',changes:{status:'resolved'}},400,'INVALID_REQUEST');
  await check(orders+'/'+unknownOrder+'/actions',action,404,'NOT_FOUND');
  const edit = {action:'edit',note:'修订要求',expected_version:1,action_id:'dispatch-edit',changes:{title:'核对交班记录'}};
  const edited = await post(actions,edit);
  assert.equal(edited.version,2);
  await check(actions,action,409,'REVISION_CONFLICT');
  await check(actions,{...edit,note:'different'},409,'ACTION_ID_CONFLICT');
  let version = 2;
  for (const name of ['approve','acknowledge','feedback','return_for_followup','feedback','accept']) {
    const receipt = await post(actions,{action:name,note:'人工登记',action_id:'desk-'+version,expected_version:version});
    assert.equal(receipt.version,++version);
  }
  const final = await get(path);
  assert.equal(final.status,'resolved');
  assert.equal(final.receipts.length,7);
  assert.equal(final.receipts.at(-1).registration,'人工登记');
  assert.deepEqual(await post(actions,edit),edited);
  assert.deepEqual(await post(orders,draft,201),creation);
  await check(orders,{...draft,title:'其他内容'},409,'ACTION_ID_CONFLICT');
  const fresh = await get(orders+'?source=manual&priority=high&limit=1&cursor='+snapshot.next_cursor);
  assert.equal(fresh.items[0].version,1);
  assert.equal(fresh.items[0].order_id,oid);
  await check(orders+'?source=manual&limit=1&cursor='+snapshot.next_cursor,undefined,400,'INVALID_CURSOR');
  const first = await get(path+'/timeline?limit=1');
  assert.equal(first.items[0].snapshot.title,draft.title);
  const second = await get(path+'/timeline?limit=1&cursor='+first.next_cursor);
  assert.equal(second.items[0].snapshot.title,edit.changes.title);
  assert.deepEqual(await post(lookup,{scope:'order_action',order_id:oid,action_id:edit.action_id}),edited);
  assert.deepEqual(await post(lookup,{scope:'create_order',action_id:draft.action_id}),creation);
  await check(lookup,{scope:'order_action',action_id:edit.action_id},400,'INVALID_REQUEST');
  await check(lookup,{scope:'publish',action_id:draft.action_id},404,'NOT_FOUND');
  const publish = {title:'班次安排',content:'核对下一班巡检资料',owner_role:'调度组',order_id:oid,action_id:'dispatch-hint'};
  await check(notifications,{...publish,url:'https://invalid.example'},400,'INVALID_REQUEST');
  await check(notifications,{...publish,order_id:unknownOrder},404,'NOT_FOUND');
  const notice = await post(notifications,publish,201);
  assert.deepEqual(await post(notifications,publish,201),notice);
  await check(notifications,{...publish,content:'变更'},409,'ACTION_ID_CONFLICT');
  const url = notifications+'/'+notice.notification_id;
  const row = await get(url);
  assert.equal(row.order_id,oid);
  assert.equal(row.unread,true);
  assert.equal(row.content,publish.content);
  assert.equal(row.current_status,'resolved');
  assert.equal((await get(notifications+'?type=announcement&owner_role='+encodeURIComponent('调度组'))).total,1);
  const stale = await get(notifications+'/'+creation.notification_id);
  assert.equal(stale.current_status,'resolved');
  assert.equal(stale.pending,false);
  assert.equal(stale.unread,true);
  const active = notifications+'?order_id='+supplement.order_id;
  assert.equal((await get(active+'&pending=true')).pending_count,1);
  await check(notifications+'?type=alarm',undefined,400,'INVALID_REQUEST');
  await check(notifications+'?cursor=bad',undefined,400,'INVALID_CURSOR');
  await check(notifications+'/'+unknownNotice,undefined,404,'NOT_FOUND');
  await check(url+'?mark=read',undefined,400,'INVALID_REQUEST');
  const read = notifications+'/read';
  const mark = {action_id:'dispatch-read',notification_ids:[notice.notification_id,supplement.notification_id]};
  await check(read,{...mark,notification_ids:[notice.notification_id,unknownNotice]},404,'NOT_FOUND');
  await check(read,{...mark,notification_ids:[notice.notification_id,notice.notification_id]},400,'INVALID_REQUEST');
  assert.equal((await get(url)).unread,true);
  const seen = await post(read,mark);
  assert.deepEqual(await post(read,mark),seen);
  await check(read,{...mark,notification_ids:[notice.notification_id]},409,'ACTION_ID_CONFLICT');
  assert.deepEqual(await post(lookup,{scope:'read',action_id:mark.action_id}),seen);
  assert.deepEqual(await post(lookup,{scope:'publish',action_id:publish.action_id}),notice);
  assert.equal((await get(url)).unread,false);
  assert.equal((await get(active+'&pending=true')).pending_count,1);
  assert.equal((await get(active+'&unread=true')).total,0);
  assert.equal((await get(link)).version,5);
}

export async function journeys(call) {
  const get = (path, status=200, headers, options) => call('GET', path, undefined, status, headers, options);
  const post = (path, body, status=200, headers) => call('POST', path, body, status, headers);
  const reject = (method,path,body,status,expectedCode,headers) =>
    call(method,path,body,status,headers,{expectedCode});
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
  for (const path of [orders,orders+'/'+unknownOrder,orders+'/'+unknownOrder+'/timeline',
    notifications,notifications+'/'+unknownNotice]) {
    await reject('GET',path,undefined,403,'AUTH_REQUIRED');
  }
  for (const path of [orders,orders+'/'+unknownOrder+'/actions',notifications,notifications+'/read',lookup]) {
    await reject('POST',path,{},403,'AUTH_REQUIRED');
  }
  // A protected lookup cannot disclose resource existence to an anonymous seat.
  for (const path of [sessions,missing, ...['stream','messages','report','spatial','spatial/grid'].map(s=>missing+'/'+s),
    missions+'/catalog', missions+'/follow-ups',knowledge+'/documents',knowledge+'/lessons',
    '/api/device-operations']) {
    await reject('GET',path,undefined,403,'AUTH_REQUIRED');
  }
  await post('/auth/login', new URLSearchParams({password:'wrong'}), 403);
  await post('/auth/login', new URLSearchParams({password:'roadwatch-mock-only'}), 403, {origin:null});
  await post('/auth/login?next=missions', new URLSearchParams({password:'roadwatch-mock-only'}), 303);
  for (const path of [orders,notifications]) {
    await reject('GET',path,undefined,403,'ORIGIN_REJECTED',{origin:'https://invalid.example'});
    await reject('POST',path,{},403,'ORIGIN_REJECTED',{origin:'https://invalid.example'});
  }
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
  const initial = await dashboard(get);
  assert.equal(initial.human_pending_count,initial.total_sessions,'Seed sessions must be awaiting review on the first read');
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
  const stale = await reject('POST','/api/charts',{action:'reset',revision},409,'REVISION_CONFLICT');
  assert.deepEqual(stale,{...await get('/api/charts'),error:'chart revision changed'});
  await reject('POST','/api/charts',{},403,'ORIGIN_REJECTED',{origin:'https://invalid.example'});
  await reject('POST','/api/charts',{},403,'AUTH_REQUIRED',{cookie:null});
  await reject('GET','/api/evidence?limit=0',undefined,400,'INVALID_CURSOR');
  await reject('GET',knowledge+'/documents?after=bad',undefined,400,'INVALID_CURSOR');
  await reject('GET',knowledge+'/lessons?after=bad',undefined,400,'INVALID_CURSOR');
  await reject('GET','/api/spatial/replay/grid?unknown=1',undefined,400,'INVALID_REQUEST');
  await reject('GET','/api/spatial/replay?unknown=1',undefined,400,'INVALID_REQUEST');
  await reject('GET','/api/device-operations?limit=0',undefined,400,'INVALID_CURSOR');
  await get('/api/events?after=-1',400);
  const feed = await get('/api/events?after=0&limit=1');
  assert(feed.events.length);
  await get('/api/events?after='+feed.next_cursor);
  await get('/api/robots');
  await get(robot+'/status');
  await get(robot+'/stream');
  await get(robot+'/frame');
  await reject('POST',robot+'/capture',undefined,403,'CAPTURE_HEADER_REQUIRED');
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
  await reject('POST','/api/events',{...report,description:'修改已锁定证据'},409,'EVIDENCE_CONFLICT');
  await reject('PATCH','/api/evidence/'+id,fields,409,'EVIDENCE_CONFLICT');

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
  await rejectionMatrix(call,session,id,report);
  const wait = async (check, path=session) => {
    for(let i=0;i<100;i++) {
      const current = await get(path);
      assert.notEqual(current.status,'failed',current.error);
      if(check(current)) return current;
      await pause(50);
    }
    assert.fail('Session did not reach expected decision');
  };
  await reject('GET',session+'/stream?after=-1',undefined,400,'INVALID_CURSOR');
  await reject('GET',session+'/stream',undefined,400,'INVALID_CURSOR',{'Last-Event-ID':'bad'});
  await reject('GET',session+'/spatial?bad=1',undefined,400,'INVALID_REQUEST');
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
      await reject('POST',session+'/actions',body,400,'INVALID_EVIDENCE');
      await reject('POST',session+'/actions',{...body,evidence_refs:[event.evidence_id]},400,'INVALID_EVIDENCE');
      body.evidence_refs = [await photo({mission_id:'M-04',inspection_point_id:event.location})];
    }
    if (action==='approve') {
      await reject('POST',session+'/actions',{...body,expected_version:p.expected_version+1},409,'STALE_ACTION_CONTEXT');
      const path = orders+'/'+p.work_order_id+'/actions';
      await reject('POST',path,{...body,work_order_id:unknownOrder},400,'INVALID_REQUEST');
      await reject('POST',path,{...body,expected_version:p.expected_version+1},409,'STALE_ACTION_CONTEXT');
      assert.equal((await post(path,body,202)).session_id,session_id);
      await reject('POST',path,{...body,evidence_refs:[]},409,'ACTION_ID_CONFLICT');
    } else if (action==='supply_photo') {
      const found = await get(orders+'?incident_id='+event.id);
      assert.equal(found.total,0);
      assert.equal(found.locator.state,'waiting_evidence');
      assert.equal((await get(notifications+'?type=evidence&pending=true')).items[0].session_id,session_id);
    } else if (action==='feedback') {
      await reject('POST',orders+'/'+p.work_order_id+'/actions',{...body,evidence_refs:[]},400,'INVALID_EVIDENCE');
    }
    await post(session+'/actions',body,202);
    if (action==='acknowledge') await post(orders+'/'+p.work_order_id+'/actions',body,202);
    if (action==='approve') {
      await reject('POST',session+'/actions',{...body,note:'不同决定'},409,'ACTION_ID_CONFLICT');
      await reject('POST',session+'/actions',{...body,action_id:'other-seat'},409,'STALE_ACTION_CONTEXT');
    }
  }
  const done = await wait(s=>s.status==='completed');
  const view = await assistant(session_id,get);
  assert.equal(view.report_id,done.report_id);
  assert.equal(view.lesson_id,done.lesson_id);
  assert.equal(view.work_order.accepted,true);
  await officeJourney(get,post,reject,session_id,event.id);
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
    await reject('POST',missions,{...request,title:'操作编号已用'},409,'ACTION_ID_CONFLICT');
    await reject('POST',mission+'/actions',{action_id:'stale-'+decision,expected_revision:0,action:'activate'},
      409,'REVISION_CONFLICT');
    await reject('POST',mission+'/captures',{},403,'CAPTURE_HEADER_REQUIRED');
    await get(mission);
    await post(mission+'/actions',{action:'activate',action_id:'start-'+decision,expected_revision:1});
    const evidence = await post(mission+'/captures',{target_id,action_id:'capture-'+decision,expected_revision:2},201,capture);
    const observation = await post(mission+'/observations',{target_id,action_id:'observe-'+decision,expected_revision:3,
      observed_at:new Date().toISOString(),category:'lining_crack',result:'abnormal',note:'检查',
      evidence_ids:[evidence.evidence_id]},201);
    const incident = await post(mission+'/incidents',{action_id:'incident-'+decision,expected_revision:4,risk_level:'low',
      observation_id:observation.observation_id,evidence_id:evidence.evidence_id},201);
    await get(mission+'/history?target_id='+target_id);
    await reject('GET',mission+'/history?target_id='+target_id+'&offset=-1',undefined,400,'INVALID_CURSOR');
    for (const suffix of ['captures','observations','incidents']) {
      await reject('POST',mission+'/'+suffix,{action_id:'stale-'+suffix,expected_revision:1},
        409,'REVISION_CONFLICT',capture);
    }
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
    const current = await get(orders+'?mission_id='+receipt.mission_id);
    assert.deepEqual(current.items.map(i=>i.order_id),[review.work_order.order_id]);
    const reviews = await get(notifications+'?type=review&pending=true&mission_id='+receipt.mission_id);
    assert.equal(reviews.pending_count,1);
    assert.equal(reviews.items[0].session_id,created.session_id);
    assert.equal((await get(orders+'/'+review.work_order.order_id)).pending,false);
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
  await reject('POST',missions+'/follow-ups',{...link,action_id:'old-link'},409,'REVISION_CONFLICT');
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
  const lesson = knowledge+'/lessons/'+lessons[0].document_id+'/review';
  await post(lesson,{action:'approve'});
  await reject('POST',lesson,{action:'reject'},409,'REVIEW_CONFLICT');
  const {documents} = await get(knowledge+'/documents');
  const pending = documents.filter(doc=>doc.status==='pending_review');
  for(const [i,{revision,digest}] of pending.slice(0,2).entries()) {
    const doc = knowledge+'/documents/'+revision;
    await get(doc+'?offset=0');
    const action = i ? 'reject' : 'approve';
    const body = {action,digest,reason:'已核对'};
    assert.equal((await post(doc+'/review',body)).status,i?'rejected':'approved');
    await reject('POST',doc+'/review',body,409,'REVIEW_CONFLICT');
  }
  const released = documents.find(doc=>doc.document_id==='ENG-MOCK-DRAIN' && doc.status==='released');
  const searchDrain = () => post(knowledge+'/search',{query:'排水沟'});
  assert((await searchDrain()).results.some(hit=>hit.revision_digest===released.digest));
  const doc = knowledge+'/documents/'+pending[0].revision;
  const {digest} = await get(doc);
  const conflictBody = {other:pending[1].revision,digest,reason:'演练冲突'};
  await post(doc+'/conflict',conflictBody);
  await reject('POST',doc+'/conflict',conflictBody,409,'REVIEW_CONFLICT');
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

// Independent stores keep the injected model timeout out of the normal journey.
export async function faultJourney(call, scenario, mock) {
  await call('POST','/auth/login?next=missions',new URLSearchParams({password:'roadwatch-mock-only'}),303);
  if (scenario==='outage') {
    for (const path of ['/api/ready','/api/runtime/status']) {
      const result = await call('GET',path,undefined,503,undefined,{expectedCode:'SERVICE_UNAVAILABLE'});
      assert.equal(result.reason_code ?? result.code,'CHECK_FAILED');
    }
    for (const endpoint of ['/stream','/frame']) {
      await call('GET',robot+endpoint,undefined,403,{cookie:'rw_session=expired'},{expectedCode:'AUTH_REQUIRED'});
    }
    if (mock) return; // Only Python owns these stores and transactions.
    const storage = {expectedCode:'STORAGE_UNAVAILABLE'};
    const uncertain = {expectedCode:'WRITE_RESULT_UNKNOWN'};
    const photo = '/api/evidence/EV-'+'A'.repeat(32);
    for (const path of ['/api/evidence',photo,photo+'/image']) await call('GET',path,undefined,500,undefined,storage);
    await call('PATCH',photo,{description:'核查'},500,undefined,uncertain);
    await call('POST','/api/events',{evidence_id:photo.split('/').at(-1),description:'核查',
      inspection_point_id:'P04',category:'other',risk_level:'low'},500,undefined,uncertain);
    await call('POST',robot+'/capture',undefined,500,capture,uncertain);

    const mission = missions+'/MIS-'+'0'.repeat(32);
    const device = '/api/device-operations/DOP-'+'0'.repeat(32);
    const doc = knowledge+'/documents/ENG-UI@1';
    for (const path of [missions,missions+'/follow-ups',mission,mission+'/history',mission+'/report',
      knowledge+'/documents',knowledge+'/lessons',doc,'/api/devices','/api/device-operations',device,device+'/stream']) {
      await call('GET',path,undefined,503,undefined,storage);
    }
    const action = {action_id:'offline',expected_revision:1};
    for (const path of [missions,missions+'/follow-ups',...['actions','captures','observations','incidents'].map(k=>mission+'/'+k)]) {
      await call('POST',path,{...action,mission_id:mission.split('/').at(-1)},503,capture,uncertain);
    }
    await call('POST','/api/device-operations',{...action,device_id:'sim-success',incident_id:'incident',
      capability:'set_indicator',parameters:{indicator:'amber'}},503,undefined,uncertain);
    await call('POST',device+'/actions',{...action,action:'submit'},503,undefined,uncertain);
    await call('POST',device+'/reviews',{...action,command_id:'command',opinion:'consistent',note:'核查'},503,undefined,uncertain);
    const review = {digest:'1'.repeat(64),reason:'核查'};
    for (const [path,body] of [[knowledge+'/search',{query:'核查'}],
      [knowledge+'/lessons/EXP-'+'0'.repeat(32)+'/review',{action:'approve'}],
      [doc+'/review',{...review,action:'approve'}],[doc+'/conflict',{...review,other:'ENG-UI@2'}]]) {
      // The store factory fails before any command is invoked.
      await call('POST',path,body,503,undefined,storage);
    }
    return;
  }
  if (scenario==='disabled') {
    if (!mock) {
      for (const endpoint of ['/stream','/frame']) {
        await call('GET',robot+endpoint,undefined,503,undefined,{expectedCode:'CAMERA_UNAVAILABLE'});
      }
      await call('POST',robot+'/capture',undefined,503,capture,{expectedCode:'CAMERA_UNAVAILABLE'});
      for (const [method,path] of [['GET','/api/devices'],['GET','/api/device-operations'],['POST','/api/device-operations']]) {
        const result = await call(method,path,undefined,404,undefined,{expectedCode:'SERVICE_UNAVAILABLE'});
        assert.equal(result.code,'simulation_disabled');
      }
    }
    const target = sessions+'/SWARM-'+'0'.repeat(32);
    for (const path of ['/api/ready','/api/agents/status',sessions,target,
      ...['overview','timeline','messages','report','stream','spatial','spatial/grid'].map(s=>target+'/'+s)]) {
      await call('GET',path,undefined,503,undefined,{expectedCode:'LIVE_DISABLED'});
    }
    for (const path of [sessions,target+'/actions',target+'/cancel',target+'/retry']) {
      await call('POST',path,{},503,undefined,{expectedCode:'LIVE_DISABLED'});
    }
    const status = await call('GET','/api/runtime/status',undefined,200);
    assert.deepEqual(status.readiness,{scope:'live_intake',ready:false,reason_code:'LIVE_DISABLED'});
    return;
  }
  // Legacy statuses differ for a syntactically valid but absent knowledge revision.
  await call('GET',knowledge+'/documents/ENG-ABSENT@1',undefined,mock?503:400,undefined,{expectedCode:'NOT_FOUND'});
  const {events:[event]} = await call('GET','/api/events',undefined,200);
  const {session_id} = await call('POST',sessions,{incident_id:event.id},201);
  const path = sessions+'/'+session_id;
  async function waitFor(status) {
    for (let i=0;i<100;i++) {
      const current = await call('GET',path,undefined,200);
      if (current.status===status) return;
      await pause(50);
    }
    assert.fail('Session never reached '+status);
  }
  await waitFor('failed');
  await call('POST',path+'/retry',{},202);
  await waitFor('waiting_evidence');
  return session_id;
}

// Reuse real fixture IDs where a provider resolves the resource before reading JSON.
// Every invalid write here must stop before changing a business record.
async function rejectionMatrix(call, session, evidenceId, report) {
  const missing = '0'.repeat(32);
  const mission = missions+'/MIS-'+missing;
  const swarm = sessions+'/SWARM-'+missing;
  const operation = '/api/device-operations/DOP-'+missing;
  const doc = knowledge+'/documents/ENG-UI@1';
  const lesson = knowledge+'/lessons/EXP-'+missing;
  const evidence = '/api/evidence/EV-'+missing;
  const reject = (path, status, expectedCode, data, headers, method='GET', raw=false) =>
    call(method,path,data,status,headers,{expectedCode,raw});
  for (const [path, headers] of [
    ['/api/events'],['/api/charts'],['/api/evidence/'+evidenceId], [sessions],
    ...['actions','retry','cancel'].map(s=>[session+'/'+s]),
    [missions],[missions+'/follow-ups'],[mission+'/captures',capture],
    ...['actions','observations','incidents'].map(s=>[mission+'/'+s]),
    [knowledge+'/search'],[lesson+'/review'],[doc+'/review'],[doc+'/conflict'],
    ['/api/device-operations'],[operation+'/actions'],[operation+'/reviews'],
  ]) {
    const method = path.startsWith('/api/evidence/') ? 'PATCH' : 'POST';
    await reject(path,403,'AUTH_REQUIRED',{}, {...headers,cookie:null},method);
    await reject(path,415,'UNSUPPORTED_MEDIA_TYPE',{}, {...headers,'Content-Type':'text/plain'},method);
    await reject(path,413,'BODY_SIZE_INVALID',undefined, {...headers,'Content-Type':'application/json'},method);
    await reject(path,400,'INVALID_JSON','{"broken":',headers,method,true);
  }
  for (const path of [mission,mission+'/history',mission+'/report',doc,operation,operation+'/stream']) {
    await reject(path,403,'AUTH_REQUIRED',undefined,{cookie:null});
  }
  await reject('/auth/login',400,'BODY_SIZE_INVALID',undefined,undefined,'POST');
  for (const path of [missions, missions+'/catalog', missions+'/follow-ups',mission,mission+'/report',
    '/api/devices',operation,session+'/spatial/grid']) await reject(path+'?bad=1',400,'INVALID_REQUEST');
  await reject(doc+'?offset=-1',400,'INVALID_CURSOR');
  await reject(operation+'/stream?after=bad',400,'INVALID_CURSOR');
  for (const path of [swarm,...['messages','stream','report','spatial','spatial/grid'].map(s=>swarm+'/'+s),
    evidence,evidence+'/image',mission,mission+'/history?target_id=P04',mission+'/report',operation,operation+'/stream',
    ...['frame','status','stream'].map(s=>'/api/robots/UNKNOWN/'+s)]) await reject(path,404,'NOT_FOUND');
  await reject('/api/robots/UNKNOWN/capture',404,'NOT_FOUND',undefined,capture,'POST');
  await reject(robot+'/capture',400,'INVALID_REQUEST',{},capture,'POST');
  await reject(evidence,404,'NOT_FOUND',{},undefined,'PATCH');
  await reject('/api/events',404,'NOT_FOUND',{...report,evidence_id:'EV-'+missing},undefined,'POST');
  await reject(sessions,404,'NOT_FOUND',{incident_id:'EVT-API-000000000000'},undefined,'POST');
  const action = {action_id:'missing',expected_revision:1};
  for (const resource of ['actions','retry','cancel']) {
    const body = resource==='actions' ? {action_id:'missing',action:'approve',note:'核对',interrupt_id:'none'} : {};
    await reject(swarm+'/'+resource,404,'NOT_FOUND',body,undefined,'POST');
  }
  for (const resource of ['actions','observations','incidents','captures']) {
    await reject(mission+'/'+resource,404,'NOT_FOUND',action,capture,'POST');
  }
  await reject(missions+'/follow-ups',404,'NOT_FOUND',{...action,mission_id:'MIS-'+missing},undefined,'POST');
  await reject(operation+'/actions',404,'NOT_FOUND',{...action,action:'submit'},undefined,'POST');
  await reject(operation+'/reviews',404,'NOT_FOUND',{...action,command_id:'missing',opinion:'consistent',note:'核对'},undefined,'POST');
}
