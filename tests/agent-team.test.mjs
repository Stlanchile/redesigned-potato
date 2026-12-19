import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assistant, conflicts, read, workspace} from '../docs/agent-team-example.mjs';

const sid = 'SWARM-' + '1'.repeat(32);
const base = '/api/swarm/sessions/' + sid;

test('assistant reads exactly one overview and resolves the recorded conflict pair', async () => {
  const requests = [];
  const result = await assistant(sid, async url => {
    requests.push(url);
    return {evidence:{sensors:[{id:'A'},{id:'B'},{id:'C'}],
      gaps:[{kind:'conflict',evidence_refs:['C','A']},{kind:'missing',evidence_refs:[]}]}};
  });
  assert.deepEqual(requests, [base+'/overview']);
  assert.deepEqual(conflicts(result), [[{id:'C'},{id:'A'}]]);
});

test('workspace accepts retry at the same watermark and discards out-of-order and closed responses', async () => {
  const pending = [], seen = [];
  const view = workspace(sid, x=>seen.push(x.status), assert.fail,
    (url,signal)=>new Promise(resolve=>pending.push({resolve,url,signal})));
  const old = view.refresh(), recent = view.refresh();
  pending[1].resolve({status:'failed',last_sequence:7});
  await recent;
  pending[0].resolve({status:'running',last_sequence:6});
  await old;
  const retry = view.refresh();
  pending[2].resolve({status:'queued',last_sequence:7});
  await retry;
  const late = view.refresh();
  view.close();
  assert(pending[3].signal.aborted);
  pending[3].resolve({status:'running',last_sequence:8});
  await late;
  assert.deepEqual(seen,['failed','queued']);
});

test('reconnect resumes the SSE cursor independently of timeline and merged overview refreshes', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const streams = [], paths = [];
  let sequence = 12;
  const view = workspace(sid, ()=>{}, assert.fail, async path=>{
    paths.push(path);
    return path.includes('timeline') ? {next_after:6} : {last_sequence:sequence++};
  }, url=>{
    const source = {url,close(){ this.closed=true; }};
    streams.push(source);
    return source;
  });
  await view.connect();
  assert.equal(streams[0].url,base+'/stream?after=12');
  await view.nextPage();
  for (const id of [13,14,14]) streams[0].onmessage({lastEventId:String(id),
    data:JSON.stringify({session_id:sid,type:'approval.required'})});
  t.mock.timers.tick(55);
  await Promise.resolve();
  assert.equal(paths.filter(path=>path.endsWith('overview')).length,2);
  await view.connect();
  assert.equal(streams[1].url,base+'/stream?after=14');
  assert(streams[0].closed);
  await view.nextPage();
  assert.equal(paths.at(-1),base+'/timeline?after=6&limit=20');
  streams[1].onerror();
  streams[1].onopen();
  t.mock.timers.tick(55);
  assert.equal(paths.at(-1),base+'/overview');
  view.close();
});

test('same-origin fetch preserves signed 64-bit cursors and rejects HTTP errors', async t => {
  t.mock.method(globalThis,'fetch', async (url,init)=>{
    assert.equal(init.credentials,'same-origin');
    assert.equal(init.cache,'no-store');
    return url.endsWith('timeline') ? new Response('{"next_after":9223372036854775807}') :
      new Response('{}',{status:403});
  });
  assert.equal((await read(base+'/timeline')).next_after,9223372036854775807n);
  await assert.rejects(assistant(sid), {status:403});
});
