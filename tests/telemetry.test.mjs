import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import test from 'node:test';
import {createMock} from '../frontend/dev/mock.mjs';

async function host(t) {
  let clock = Date.parse('2026-12-23T11:00:00Z');
  const logs = [];
  const server = createServer(createMock({operatorToken:'isolated-seat', now:()=>clock, log:line=>logs.push(line)}));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  });
  const origin = 'http://127.0.0.1:'+server.address().port;
  async function api(path, data, status=200, code=null) {
    const response = await fetch(origin+'/api/telemetry/'+path,{method:data?'POST':'GET',
      headers:{Origin:origin, Authorization:'Bearer isolated-seat', 'Content-Type':'application/json'},
      body:data?JSON.stringify(data):undefined, redirect:'error'});
    assert.equal(response.status,status);
    assert.equal(response.headers.get('X-RoadWatch-Error-Code'),code);
    if (status===200) assert.equal(response.headers.get('X-RoadWatch-Mock'),'true');
    return response.json();
  }
  return {api,logs,advance:ms=>{ clock+=ms; }};
}

test('telemetry mock isolates episodes, cursors and receipts by listener and protects audit logs',async t=>{
  const a = await host(t), b = await host(t);
  const first = await a.api('alerts?limit=1');
  const {alert_id,version} = first.items[0];
  assert.equal(first.pending_count,3);
  assert.notEqual(alert_id,(await b.api('alerts?limit=1')).items[0].alert_id);
  const path = 'alerts/'+alert_id+'/reviews';
  const data = {action:'note',action_id:'private-operator-reference',expected_version:version,note:'private-note'};
  const receipt = await a.api(path,data);
  assert.deepEqual(await a.api(path,data),receipt);
  await b.api(path,data,404,'NOT_FOUND');
  const lookup = {action:'lookup',action_id:data.action_id};
  await b.api(path,lookup,404,'NOT_FOUND');
  await b.api('alerts?limit=1&cursor='+first.next_cursor,undefined,400,'INVALID_CURSOR');
  await a.api(path,{...data,action_id:'new',expected_version:version+1,note:'second'});
  assert.deepEqual(await a.api(path,lookup),receipt);
  const item = (await a.api('alerts?alert_id='+alert_id)).items[0];
  assert.equal(item.version,version+2);
  assert.equal(item.reviewed_at,null);
  assert.equal(item.read_at,null);
  assert.equal((await b.api('alerts')).pending_count,3);
  const text = a.logs.join('\n');
  assert(text.includes('/api/telemetry/alerts/{alert_id}/reviews'));
  for (const value of [alert_id, data.note, data.action_id, 'isolated-seat',first.next_cursor]) assert(!text.includes(value));
});

test('telemetry history has a stable page boundary, no RGB, no gap interpolation and explicit expiry',async t=>{
  const {api, advance} = await host(t);
  const path = 'history?channel=thermal';
  const first = await api(path+'&limit=12');
  const base = await api(path);
  const original = (await api('alerts')).items[0];
  assert.equal(original.source.target_id,null);
  assert.deepEqual(base.items.slice(0,12), first.items);
  assert.equal(base.source.mission_id,null);
  assert.equal(base.items[12].kind,'gap');
  assert(!Object.hasOwn(base.items[12],'sample'));
  advance(2000);
  const query = path+'&limit=12&cursor='+first.next_cursor;
  assert.deepEqual((await api(query)).items,base.items.slice(12,24));
  const later = await api(path);
  assert.notEqual(later.items[0].at,base.items[0].at);
  assert.deepEqual(later.items.find(i=>i.kind==='gap'),base.items[12]);
  const item = (await api('alerts?alert_id='+original.alert_id)).items[0];
  assert.equal(item.version,original.version);
  assert.equal(item.first_seen,original.first_seen);
  assert(item.last_seen>original.last_seen);
  advance(300001);
  await api(query,undefined,400,'INVALID_CURSOR');
  for (const invalid of ['rgb1','co2','smoke','__proto__','o2&start=2026-02-30T00:00:00Z']) {
    await api('history?channel='+invalid,undefined,400,'INVALID_REQUEST');
  }
});

test('telemetry mock marks synthetic data and rejects controls, invented links and extra action fields',async t=>{
  const {api} = await host(t);
  const latest = await api('latest');
  assert.equal(latest.source.origin,'synthetic');
  assert.equal(latest.source.purpose,'exercise');
  assert.equal(latest.channels.ch4.value,0);
  assert.equal(latest.channels.rgb2.value,null);
  assert.equal(latest.controls.buzzer,false);
  assert(latest.controls.alarms.includes('smoke'));
  assert(!JSON.stringify(latest).includes('image'));
  const {alert_id,version} = (await api('alerts')).items[0];
  const path = 'alerts/'+alert_id+'/reviews';
  const data = {action_id:'do-not-touch',expected_version:version,action:'review',note:'意见'};
  for (const extra of [{action:'capture'},{action:'buzzer'},{action:'link',association:{}},{mode:'field'},
    {note:' '},{note:'\ud800'},{url:'/snapshot'},{action_id:' '},{expected_version:0}]) {
    await api(path,{...data,...extra},400,'INVALID_REQUEST');
  }
  assert.equal((await api('alerts')).pending_count,3);
});
