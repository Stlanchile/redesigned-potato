import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRoadWatch as browser, RoadWatchError} from '@roadwatch/sdk';
import {createRoadWatch as server} from '@roadwatch/sdk/node';
import {client, failure, incident, origin, reply, session, sid, tick, vector, view} from './vectors.mjs';
import {is} from '../dist/validation.js';
import {schemas} from '../dist/contract.js';
import {parseJSON} from '../dist/precision.js';
import examples from '../../../contracts/examples.json' with {type:'json'};

test('T01 T02 import and client creation have no timers or IO, including with two identities', async t => {
  const fetcher = t.mock.method(globalThis,'fetch',assert.fail);
  const timer = t.mock.method(globalThis,'setTimeout',assert.fail);
  await import('../dist/index.js?import-only');
  const a = client(), b = server({baseURL:origin, auth:'token', token:'one'});
  a.close();
  b.close();
  assert.equal(fetcher.mock.callCount(),0);
  assert.equal(timer.mock.callCount(),0);
});

test('T03 bind session to the page origin and normalized proxy prefix, with no token fallback', async () => {
  Object.defineProperty(globalThis,'location',{value:new URL(origin+'/page'),configurable:true});
  try {
    for (const [baseURL, base] of [['/','/api'],['/api/','/api'],[origin+'/proxy/api/','/proxy/api'],['/proxy','/proxy/api']]) {
      let call;
      const rw = browser({baseURL, fetch:async (url,init)=>{call={url,init};return reply({status:'ok'});}});
      assert.deepEqual(await rw.runtime.health(),{status:'ok'});
      assert.equal(call.url,origin+base+'/health');
      assert.equal(call.init.credentials,'same-origin');
      assert.equal(call.init.redirect,'error');
      assert(!call.init.headers.has('authorization'));
      rw.close();
    }
    for (const baseURL of ['https://other.test','//other.test','/../api','/%2e%2e','/proxy/..','/..\\api',
      '/api/api','/proxy?credential','/api#token','http://a:b@127.0.0.1:8889','http://127.0.0.1:8888']) {
      assert.throws(()=>browser({baseURL}),RoadWatchError);
    }
    assert.throws(()=>browser({auth:'token',token:'private'}),RoadWatchError);
    assert.throws(()=>browser({auth:'local_trusted',baseURL:'/proxy/api'}),RoadWatchError);
  } finally { delete globalThis.location; }
  assert.throws(()=>browser(),RoadWatchError);
});

test('T03 server clients pin credentials to a fixed origin and expose only loopback direct mode', async () => {
  const config={baseURL:origin,auth:'token',token:'private'};
  for (const baseURL of ['/api','http://proxy.test','file:///api','https://foo:secret@bar','https://x/a/../api','https://x/%2f']) {
    assert.throws(()=>server({...config,baseURL}),e=>e.kind==='input' && !String(e).includes('secret'));
  }
  for (const baseURL of ['https://localhost','http://127.0.0.2',origin+'/proxy','http://localhost.test']) {
    assert.throws(()=>server({baseURL,auth:'local_trusted'}),RoadWatchError);
  }
  for (const token of ['', ' ', 'bad\nvalue']) assert.throws(()=>server({...config,token}),RoadWatchError);
  assert.throws(()=>server({...config,auth:'local_trusted'}),RoadWatchError);
  assert.throws(()=>server({auth:'session',baseURL:origin}),RoadWatchError);
  const targets = [];
  const fetch = async (url,init)=>{
    targets.push([url,init.credentials,init.headers.get('origin'),init.headers.get('authorization')]);
    return reply({status:'ok'});
  };
  const options = {...config,fetch};
  const a=server(options), b=server({...config,baseURL:'https://b.test/site/',token:'two',fetch});
  options.token='changed';
  options.baseURL='https://untrusted.test';
  await Promise.all([a.runtime.health(),b.runtime.health(),client(fetch).runtime.health()]);
  assert.deepEqual(targets, [
    [origin+'/api/health','omit',null,'Bearer private'],
    ['https://b.test/site/api/health','omit',null,'Bearer two'],
    [origin+'/api/health','omit',origin,null],
  ]);
});

test('T03 actual redirect is refused before a second request', async t => {
  const seen = [];
  const host=createServer((req,res)=>{
    seen.push(req.url);
    res.writeHead(307,{Location:'/private'});
    res.end();
  }).listen(0,'127.0.0.1');
  await once(host,'listening');
  t.after(()=>{host.closeAllConnections();host.close();});
  const rw=server({baseURL:'http://127.0.0.1:'+host.address().port,auth:'token',token:'secret'});
  await assert.rejects(rw.runtime.health(), e=>e.kind==='network' && !JSON.stringify(e).includes('secret'));
  assert.deepEqual(seen,['/api/health']);
});

test('T04 all reachable contract samples match the build-time response graph', () => {
  let count=0;
  for (const {name,schema,value,valid} of examples) {
    if (!Object.hasOwn(schemas,schema)) continue;
    count++;
    let pass;
    try { pass=is(schema,parseJSON(JSON.stringify(value))); }
    catch (e) { assert.equal(e.kind,'protocol');pass=false; }
    assert.equal(pass,valid,name);
  }
  assert.equal(count,51);
});

test('T05 valid not-ready is a value with trace, 403 and inconsistent probes are errors', async () => {
  const disabled=vector('LiveNotReady'), traces=[];
  const options={onTrace:info=>traces.push(info)};
  const rw=client(async()=>reply(disabled,503,disabled.reason_code));
  assert.deepEqual(await rw.runtime.ready(options),disabled);
  assert.equal(traces[0].status,503);
  assert.equal(traces[0].requestId,'a'.repeat(32));
  assert.equal(traces[0].code,disabled.reason_code);
  assert.equal(traces[0].kind,null);
  assert.deepEqual(await client(async()=>reply(vector('RuntimeStatus'))).runtime.status(),vector('RuntimeStatus'));
  await assert.rejects(client(async()=>failure(403,'AUTH_REQUIRED')).runtime.ready(),{code:'AUTH_REQUIRED'});
  for (const response of [reply(disabled),reply(disabled,503,'STORAGE_BUSY'),
    reply({ready:false},503,'LIVE_DISABLED'),reply(vector('LiveReady'),503,'LIVE_DISABLED')]) {
    await assert.rejects(client(async()=>response).runtime.ready(),RoadWatchError);
  }
});

test('T06 selectors, sid, response identity and exact 201 are validated',async () => {
  const calls=[];
  const rw=client(async(url,init)=>{calls.push(JSON.parse(init.body));return reply(session,201);});
  const evidenceId='EV-'+'A'.repeat(32);
  for (const input of [null, {}, {incidentId:incident, evidenceId}, {incidentId:'bad'}, {incidentId:incident,mode:'live'},
    {evidenceId:'bad'}, {incidentId:incident,evidenceId:undefined}]) await assert.rejects(rw.swarm.start(input),{kind:'input'});
  for (const invalid of ['../'+sid,sid+'/actions',sid+'?a',sid+'#',null]) {
    await assert.rejects(rw.swarm.get(invalid),{kind:'input'});
    assert.throws(()=>rw.swarm.subscribe(invalid,{onUpdate(){}}),{kind:'input'});
  }
  assert.equal(calls.length,0);
  await rw.swarm.start({incidentId:incident});
  await rw.swarm.start({evidenceId});
  assert.deepEqual(calls,[{incident_id:incident},{evidence_id:evidenceId}]);
  for (const response of [reply(session),reply({...session,incident_id:'EVT-API-'+'A'.repeat(12)},201),
    reply({error:'private'},201)]) {
    await assert.rejects(client(async()=>response).swarm.start({incidentId:incident}),{recovery:'CHECK_RESULT'});
  }
});

test('T07 invalid cursors and limits never reach fetch, valid cursors stay bigint',async () => {
  let fetched=0;
  const rw=client(async()=>{fetched++; return reply(vector('SwarmTimeline'));});
  for (const after of [-1,1.2,2**53,NaN,Infinity,'-1','1e2','+1',' 1','','1.2',2n**63n,null,{},true]) {
    await assert.rejects(rw.swarm.timeline(sid,{after}),{kind:'input'});
  }
  for (const limit of [0,-1,101,1.5,'1',NaN,null]) await assert.rejects(rw.swarm.timeline(sid,{limit}),{kind:'input'});
  assert.equal(fetched,0);
  const result=await rw.swarm.timeline(sid);
  assert.equal(typeof result.items[0].sequence,'bigint');
  assert.equal(typeof result.last_sequence,'bigint');
  for (const token of ['-1','-0','1e2','1.0','9223372036854775808','"23"','true']) {
    const body=JSON.stringify(view).replace('"last_sequence":71','"last_sequence":'+token);
    await assert.rejects(client(async()=>reply(body)).swarm.overview(sid),{kind:'protocol'});
  }
});

test('T07 filtered windows use next_after, including concurrent pages and page cancellation',async () => {
  const pending = [];
  const rw=client(url=>new Promise(resolve=>pending.push({url,resolve})));
  const abort=new AbortController();
  const old=rw.swarm.timeline(sid,{signal:abort.signal});
  const a=rw.swarm.timeline(sid,{limit:1});
  const b=rw.swarm.timeline(sid,{after:230n,limit:100});
  assert(pending[0].url.endsWith('?after=0&limit=20'));
  abort.abort();
  await assert.rejects(old,{kind:'cancelled'});
  pending[0].resolve(reply({}));
  const page = {...vector('SwarmTimeline'),items:[],last_sequence:231,next_after:230,has_more:true};
  const item = {...vector('SwarmTimeline').items[0],sequence:235,id:sid+'/235'};
  pending[2].resolve(reply({...page,items:[item],last_sequence:235,next_after:235,has_more:false}));
  pending[1].resolve(reply(page));
  assert.equal((await b).items[0].sequence,235n);
  assert.equal((await a).next_after,230n);
  assert.equal((await a).has_more,true);
  await assert.rejects(client(async()=>reply({...page,next_after:0})).swarm.timeline(sid),{kind:'protocol'});
});

test('T10 malformed headers, bodies, HTTP success errors and unknown codes never trigger recovery',async () => {
  for (const response of [
    failure(503,'STORAGE_BUSY',{'X-Request-ID':'bad'}),
    failure(503,'STORAGE_BUSY',{'X-RoadWatch-Recovery':'NONE'}),
    failure(503,'NEW_CODE',{'X-RoadWatch-Recovery':'RETRY_LATER'}),
    failure(503,'STORAGE_BUSY',{'Content-Type':'text/html'}),
    reply('<html>private</html>',503,'STORAGE_BUSY'),reply('{"error":',503,'STORAGE_BUSY'),
    reply({},503,'STORAGE_BUSY'),reply(view,200,'STORAGE_BUSY'),reply({error:'private'}),reply('{"private":'),
    new Response('{}',{status:503}),new Response(JSON.stringify(view),{headers:{'content-type':'application/json'}}),
  ]) {
    let calls=0;
    const traces=[];
    const rw=client(async()=>{calls++;return response;});
    await assert.rejects(rw.swarm.overview(sid,{onTrace:t=>traces.push(t)}),
      e=>e.code==='UNCLASSIFIED_ERROR' && e.recovery==='NONE' && !JSON.stringify(e).includes('private'));
    assert.equal(calls,1);
    assert(!JSON.stringify(traces).includes('private'));
  }
  const rw=client(async()=>{throw new Error('private')});
  await assert.rejects(rw.runtime.status(),e=>e.kind==='network' && e.requestId===null && !e.cause &&
    !e.stack.includes('private'));
});

test('T10 traces belong to the individual request across reversed responses and callback failures', async () => {
  const pending=[], got=[];
  const rw=client(()=>new Promise(resolve=>pending.push(resolve)),{onTrace(){throw Error('private');}});
  const tasks=['a','b'].map(label=>rw.runtime.health({onTrace:trace=>got.push([label,trace.requestId])}));
  for(const index of [1,0]) pending[index](reply({status:'ok'},200,null,{'X-Request-ID':('ab'[index]).repeat(32)}));
  await Promise.all(tasks);
  assert.deepEqual(got,[['b','b'.repeat(32)],['a','a'.repeat(32)]]);
});

test('T11 only overview retries after 250 and 500 ms with verified headers, then stops', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const traces=[];
  let calls=0;
  const rw=client(async()=>failure(503,++calls===2 ? 'CHECK_TIMEOUT' : 'STORAGE_BUSY'));
  const failed=assert.rejects(rw.swarm.overview(sid,{onTrace:trace=>traces.push(trace)}),{code:'STORAGE_BUSY'});
  await tick();
  for(const [ms,expected] of [[249,1],[1,2],[499,2],[1,3]]) {
    t.mock.timers.tick(ms);await tick();assert.equal(calls,expected);
  }
  await failed;
  assert.deepEqual(traces.map(t=>t.attempt),[1,2,3]);
  await assert.rejects(rw.agents.status(),{code:'STORAGE_BUSY'});
  await assert.rejects(rw.swarm.get(sid),{code:'STORAGE_BUSY'});
  await assert.rejects(rw.swarm.start({incidentId:incident}),{recovery:'CHECK_RESULT'});
  assert.equal(calls,6);
});

test('T11 cancellation and shared deadline interrupt backoff, including uncooperative reads',async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let calls=0;
  const rw=client(async()=>{calls++;return failure(503,'CHECK_TIMEOUT');},{timeoutMs:350});
  const timed=assert.rejects(rw.swarm.overview(sid),{kind:'timeout'});
  await tick();t.mock.timers.tick(250);await tick();t.mock.timers.tick(100);await timed;
  assert.equal(calls,2);
  const controller=new AbortController();
  const cancelled=assert.rejects(rw.swarm.overview(sid,{signal:controller.signal}),{kind:'cancelled'});
  await tick(); controller.abort('private'); await cancelled;
  t.mock.timers.tick(5000);
  assert.equal(calls,3);
  const late=client(()=>new Promise(()=>{}));
  const hang=assert.rejects(late.runtime.health({timeoutMs:8}),{kind:'timeout'});
  t.mock.timers.tick(8); await hang;
  const close=assert.rejects(late.agents.list(),{kind:'closed'});
  late.close(); late.close(); await close;
  await assert.rejects(late.agents.list(),{kind:'closed'});
});

test('T09 a stalled body releases its lock on timeout even if fetch ignores abort',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let cancelled=0;
  const body=new ReadableStream({cancel(){cancelled++;}});
  const rw=client(async()=>new Response(body,{headers:{
    'Content-Type':'application/json','X-Request-ID':'a'.repeat(32),
  }}));
  const result=assert.rejects(rw.runtime.health({timeoutMs:10}),{kind:'timeout'});
  await tick();
  assert(body.locked);
  t.mock.timers.tick(10);await result;
  assert.equal(body.locked,false);
  assert.equal(cancelled,1);
});

test('T07 no source text means an explicit unsupported error, never cursor rounding',async t=>{
  const parse=JSON.parse;
  t.mock.method(JSON,'parse',(text,revive)=>parse(text,revive && ((k,v)=>revive(k,v))));
  const rw=client(async()=>reply(view));
  await assert.rejects(rw.swarm.overview(sid),{kind:'unsupported'});
  rw.close();
});

test('T03 malformed signals and oversized cursor text fail locally',async ()=>{
  assert.throws(()=>client(assert.fail,{signal:{}}),{kind:'input'});
  const rw=client(assert.fail);
  await assert.rejects(rw.swarm.overview(sid,{signal:'bad'}),{kind:'input'});
  await assert.rejects(rw.swarm.timeline(sid,{after:'9'.repeat(20000)}),{kind:'input'});
  rw.close();
});

test('T05 degraded knowledge and unknown model remain business facts on a valid 200',async()=>{
  const status=vector('RuntimeStatus');
  status.components.knowledge={state:'degraded',reason_code:'NO_REVISIONS'};
  const actual=await client(async()=>reply(status)).runtime.status();
  assert.equal(actual.components.knowledge.state,'degraded');
  assert.equal(actual.components.model.state,'unknown');
  assert.equal(actual.readiness.ready,false);
  assert.equal(actual.readiness.reason_code,'MODEL_POLICY_DENIED');
});
