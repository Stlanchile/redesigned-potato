import assert from 'node:assert/strict';

// Identical status, contract and receipt assertions through Vite/Python and Node Mock.
export async function telemetryJourney(call) {
  const latest = '/api/telemetry/latest', history = '/api/telemetry/history', alerts = '/api/telemetry/alerts';
  const unknown = 'TEL-'+'f'.repeat(32);
  const review = id => alerts+'/'+id+'/reviews';
  const get = path => call('GET',path,undefined,200);
  const write = (path, data) => call('POST',path,data,200);
  const reject = (path,data,status,expectedCode,headers,raw) =>
    call(data === undefined?'GET':'POST',path,data,status,headers,{expectedCode,raw});
  const routes = [[latest],[history+'?channel=co'],[alerts],[review(unknown),{}]];
  for (const [path,data] of routes) await reject(path,data,403,'AUTH_REQUIRED');
  await call('POST','/auth/login?next=missions',new URLSearchParams({password:'roadwatch-mock-only'}),303);
  for (const [path,data] of routes) await reject(path,data,403,'ORIGIN_REJECTED',{origin:'https://invalid.example'});
  for (const path of [latest+'?url=other',history,history+'?channel=smoke',history+'?channel=rgb1',
    history+'?channel=co&start=2026-12-01T00:00:00Z&end=2026-12-03T00:00:00Z',
    alerts+'?pending=yes',alerts+'?pending=true&pending=true']) await reject(path,undefined,400,'INVALID_REQUEST');
  for (const path of [alerts+'?limit=51',history+'?channel=co&cursor=bad'])
    await reject(path,undefined,400,'INVALID_CURSOR');
  const data = await get(latest);
  assert.equal(data.source.origin,'synthetic');
  assert.equal(data.source.purpose,'exercise');
  assert.equal(data.source.mission_id,null);
  assert.equal(data.source.target_id,null);
  assert.equal(data.link,'connected');
  assert.equal(data.channels.ch4.unit,'%LEL');
  assert.equal(data.channels.o2.unit,'%VOL');
  assert.equal(data.channels.thermal.unit,'°C');
  assert.equal(data.channels.rgb1.available,true);
  assert.deepEqual(data.controls.alarms,['co','smoke','thermal']);
  const series = history+'?channel=co&limit=1';
  const first = await get(series);
  assert.equal(first.source.mission_id,null);
  assert(first.next_cursor);
  const second = await get(series+'&cursor='+first.next_cursor);
  assert(first.items[0].at > second.items[0].at);
  await reject(history+'?channel=o2&limit=1&cursor='+first.next_cursor,undefined,400,'INVALID_CURSOR');
  const before = await get('/api/notifications');
  const filter = alerts+'?pending=true&limit=1';
  const page = await get(filter);
  assert.equal(page.source.mission_id,null);
  assert.equal(page.pending_count,3);
  assert(page.next_cursor);
  assert.notEqual((await get(filter+'&cursor='+page.next_cursor)).items[0].alert_id,page.items[0].alert_id);
  await reject(alerts+'?limit=1&cursor='+page.next_cursor,undefined,400,'INVALID_CURSOR');
  await reject(alerts+'?alert_id='+unknown,undefined,404,'NOT_FOUND');
  const all = (await get(alerts)).items;
  const co = all.find(r=>r.channel==='co'), smoke = all.find(r=>r.channel==='smoke');
  assert.equal(smoke.basis,null);
  assert.equal(smoke.quality,'status_only');
  assert.equal(co.read_at,null);
  const url = review(co.alert_id);
  const read = {action:'read',action_id:'tele-read',expected_version:co.version};
  await reject(review(unknown),read,404,'NOT_FOUND');
  await reject(url,{action:'lookup',action_id:read.action_id},404,'NOT_FOUND');
  await reject(url,{...read,action:'buzzer'},400,'INVALID_REQUEST');
  await reject(url,{...read,expected_version:true},400,'INVALID_REQUEST');
  await reject(url,'{',400,'INVALID_JSON',undefined,true);
  await reject(url,read,415,'UNSUPPORTED_MEDIA_TYPE',{'Content-Type':'text/plain'});
  await reject(url,{...read,note:'x'.repeat(8192)},413,'BODY_SIZE_INVALID');
  const receipt = await write(url,read);
  assert.deepEqual(await write(url,read),receipt);
  assert.equal(receipt.change.version,co.version+1);
  assert.equal((await get(alerts)).pending_count,3);
  await reject(url,{...read,expected_version:co.version+1},409,'ACTION_ID_CONFLICT');
  await reject(url,{...read,action_id:'stale'},409,'REVISION_CONFLICT');
  await reject(url,{...read,action_id:'second',expected_version:co.version+1},409,'STATE_CONFLICT');
  const note = {action:'note',note:'保留复核',expected_version:co.version+1,action_id:'tele-note'};
  const saved = await write(url,note);
  assert.equal((await get(alerts)).pending_count,3);
  await write(url,{action:'review',note:'已复核',expected_version:saved.change.version,action_id:'tele-review'});
  assert.deepEqual(await write(url,{action:'lookup',action_id:read.action_id}),receipt);
  const detail = alerts+'?alert_id='+co.alert_id+'&limit=2';
  const recent = await get(detail);
  assert.equal(recent.pending_count,2);
  assert(recent.next_cursor);
  const older = await get(detail+'&cursor='+recent.next_cursor);
  assert.deepEqual([recent,older].flatMap(p=>p.items[0].changes.map(c=>c.action)),['review','note','read','upstream']);

  const {mission_id,target_id} = smoke.source;
  const mission = await get('/api/missions/'+mission_id);
  const {event_id:incident_id,observation_id,evidence_id} = mission.incidents[0];
  const {observed_at} = mission.observations.find(o=>o.observation_id===observation_id);
  const ref = {mission_id,mode:mission.mode,target_id,incident_id,observation_id,evidence_id,observed_at};
  const link = {action_id:'tele-link',action:'link',expected_version:smoke.version,note:'核对任务、点位、时间及原图',association:ref};
  const path = review(smoke.alert_id);
  for (const bad of [{target_id:'P04-CAB'},{mode:'field'},{mission_id:'MIS-'+'a'.repeat(32)},
    {evidence_id:'EV-'+'A'.repeat(32)},{observed_at:'2020-12-01T10:00:00Z'}]) {
    await reject(path,{...link,association:{...ref,...bad}},409,'EVIDENCE_CONFLICT');
  }
  assert.equal((await get(alerts)).pending_count,2);
  const confirmed = await write(path,link);
  assert.equal(confirmed.association.incident_id,incident_id);
  assert.deepEqual(await write(path,link),confirmed);
  assert.deepEqual(await write(path,{action:'lookup',action_id:link.action_id}),confirmed);
  assert.equal((await get(alerts)).pending_count,1);
  const orders = await get('/api/work-orders?incident_id='+incident_id);
  assert.equal(orders.locator.state,'not_started');
  assert.equal(orders.total,0);
  const after = await get('/api/notifications');
  for (const key of ['unread_count','pending_count','total']) assert.equal(after[key],before[key]);
}
