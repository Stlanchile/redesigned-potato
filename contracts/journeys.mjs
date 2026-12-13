import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';

const robot = '/api/robots/TRON1-01';
const capture = {'X-RoadWatch-Capture':'1'};
const missions = '/api/missions';
const knowledge = '/api/knowledge';
const sessions = '/api/swarm/sessions';

export async function journeys(call) {
  const get = (path, status=200, headers) => call('GET', path, undefined, status, headers);
  const post = (path, body, status=200, headers) => call('POST', path, body, status, headers);
  await get('/api/runtime/capabilities');
  await get('/auth/login');
  await get(missions, 403);
  await post('/auth/login', new URLSearchParams({password:'wrong'}), 403);
  await post('/auth/login?next=missions', new URLSearchParams({password:'roadwatch-mock-only'}), 303);
  await get(missions, 403, {cookie:'rw_session=expired'});
  await post('/api/charts', {action:'reset'}, 403, {origin:'https://invalid.example'});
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
  const original = await get('/api/evidence/'+id+'/image');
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
  const wait = async check => {
    for(let i=0;i<100;i++) {
      const current = await get(session);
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
  await post(sessions+'/'+cancelled.session_id+'/cancel',{},202);

  await get(missions);
  await get(missions+'/catalog?mode=exercise');
  const target_id = 'P02-LIN';
  const plan = {title:'演练',mode:'exercise',action_id:'plan',expected_revision:0,
    targets:[{target_id,requirement:'核验'}]};
  const receipt = await post(missions,plan,201);
  assert.deepEqual(await post(missions,plan,201),receipt);
  const mission = missions+'/'+receipt.mission_id;
  await get(mission);
  await post(mission+'/actions',{action:'activate',action_id:'start',expected_revision:1});
  const evidence = await post(mission+'/captures',{target_id,action_id:'capture',expected_revision:2},201,capture);
  const observation = await post(mission+'/observations',{target_id,action_id:'observe',expected_revision:3,
    observed_at:new Date().toISOString(),category:'lining_crack',result:'abnormal',note:'检查',
    evidence_ids:[evidence.evidence_id]},201);
  await post(mission+'/incidents',{action_id:'incident',expected_revision:4,risk_level:'low',
    observation_id:observation.observation_id,evidence_id:evidence.evidence_id},201);
  await get(mission+'/history?target_id='+target_id);
  await post(mission+'/actions',{action:'close',action_id:'close',expected_revision:5});
  await get(mission+'/report');
  const {follow_ups} = await get(missions+'/follow-ups');
  const follow = await post(missions,{...plan,action_id:'follow-plan'},201);
  const link = {action:'associate',action_id:'associate',mission_id:follow.mission_id,
    expected_revision:follow.revision,follow_up_id:follow_ups[0].follow_up_id};
  assert.equal((await post(missions+'/follow-ups',link)).follow_up_id,link.follow_up_id);
  await post(missions+'/follow-ups',{},400);

  await post(knowledge+'/search',{query:'配电柜'});
  const {lessons} = await get(knowledge+'/lessons');
  await post(knowledge+'/lessons/'+lessons[0].document_id+'/review',{action:'approve'});
  const {documents} = await get(knowledge+'/documents');
  for(const {revision,digest} of documents.slice(0,2)) {
    const doc = knowledge+'/documents/'+revision;
    await get(doc+'?offset=0');
    await post(doc+'/review',{action:'approve',digest,reason:'已核对'});
  }
  const doc = knowledge+'/documents/'+documents[0].revision;
  const {digest} = await get(doc);
  await post(doc+'/conflict',{other:documents[1].revision,digest,reason:'演练冲突'});
}
