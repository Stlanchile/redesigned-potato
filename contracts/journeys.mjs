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
    const body = {action,action_id:'test-'+action,note:'人工确认',interrupt_id:p.interrupt_id};
    for(const key of ['expected_version','work_order_id']) if(key in p) body[key]=p[key];
    if(['supply_photo','feedback'].includes(action)) {
      body.evidence_refs = [await photo({mission_id:'M-04',inspection_point_id:event.location})];
    }
    await post(session+'/actions',body,202);
  }
  await wait(s=>s.status==='completed');
  await get(session+'/stream?after=0');
  await get(session+'/messages');
  await get(session+'/report');
  await post(session+'/cancel',{},409);
  await post(session+'/retry',{},409);
  const cancelled = await post(sessions,{incident_id:accepted.id},201);
  await get(sessions+'/'+cancelled.session_id+'/stream');
  await post(sessions+'/'+cancelled.session_id+'/cancel',{},202);
  await get(sessions+'/'+cancelled.session_id+'/stream?after=0',200,undefined,{streamUntil:'session.cancelled'});

  await get(missions);
  await get(missions+'/catalog?mode=exercise');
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
}
