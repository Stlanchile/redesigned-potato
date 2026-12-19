import assert from 'node:assert/strict';
import {once} from 'node:events';
import http from 'node:http';
import {connect} from 'node:net';
import {PassThrough} from 'node:stream';
import {setTimeout as pause} from 'node:timers/promises';
import {drainRejected, recovery as catalog} from '../frontend/dev/mock-http.mjs';
import {test} from 'node:test';
import {createMock} from '../frontend/dev/mock.mjs';
import {actionClient,parseError} from '../docs/api-actions-example.mjs';
import spec from '../contracts/openapi.json' with {type:'json'};

const id = 'x-request-id', code = 'x-roadwatch-error-code', recovery = 'x-roadwatch-recovery';
const fake = 'a'.repeat(32);

async function listener(t, options = {}) {
  const records = [];
  const mock = createMock({...options, log: line => records.push(JSON.parse(line))});
  const server = http.createServer((req, res) => mock(req, res, () => res.end()));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const get = (path, headers = {}) => fetch(origin + path, {headers:{origin,...headers}});
  return {origin, get, records};
}

function expect(response, status, reason = null, action = null) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get(code), reason);
  assert.equal(response.headers.get(recovery), action);
  const value = response.headers.get(id);
  assert.match(value, /^[0-9a-f]{32}$/);
  assert.notEqual(value, fake);
  return value;
}

test('T02 separate requests on one persistent socket and concurrent requests ignore supplied headers', async t => {
  const {origin, get, records} = await listener(t);
  const agent = new http.Agent({keepAlive:true, maxSockets:1});
  t.after(() => agent.destroy());
  const ids = new Set();
  let socket;
  for (const path of ['/api/ready','/api/health','/api/unknown']) {
    const req = http.get(origin + path, {agent, headers:{[id]:fake,[code]:'INVALID_REQUEST',[recovery]:'FIX_INPUT'}});
    const [res] = await once(req, 'response');
    socket ??= req.socket;
    assert.equal(socket, req.socket);
    res.resume();
    await once(res, 'end');
    const expected = path.endsWith('ready') ? [403,'ORIGIN_REJECTED','MANUAL_REVIEW'] :
      path.endsWith('health') ? [200] : [404,'NOT_FOUND','NONE'];
    ids.add(expect({status:res.statusCode, headers:new Headers(res.headers)}, ...expected));
  }
  await Promise.all(Array.from({length:20}, async ()=>{
    const response = await get('/api/health');
    ids.add(expect(response, 200));
    await response.text();
  }));
  assert.equal(ids.size, 23);
  assert.equal(records.length, 23);
  assert.deepEqual(new Set(records.map(r=>r.request_id)), ids);
});

test('T03 T05 T10 distinguish auth, origin, disabled and degraded success', async t => {
  const {get} = await listener(t, {operatorToken:'operator',readinessFault:'LIVE_DISABLED'});
  const headers = {authorization:'Bearer operator'};
  expect(await get('/api/ready'), 403, 'AUTH_REQUIRED', 'REAUTHENTICATE');
  expect(await get('/api/ready', {...headers,origin:'https://invalid.example'}), 403,'ORIGIN_REJECTED','MANUAL_REVIEW');
  const ready = await get('/api/ready', headers);
  assert.deepEqual(await ready.json(), {scope:'live_intake',ready:false,reason_code:'LIVE_DISABLED'});
  expect(ready,503,'LIVE_DISABLED','MANUAL_REVIEW');
  expect(await get('/api/runtime/status', headers),200);
});

test('T12 no dynamic names or request secrets in structured logs', async t => {
  const {get, records} = await listener(t);
  await (await get('/api/unknown-sentinel?sentinel=1',{cookie:'sentinel-cookie'})).text();
  assert.equal(records.length,1);
  assert.equal(records[0].route,'unknown');
  assert.doesNotMatch(JSON.stringify(records), /sentinel/);
});

async function sessionCookie(origin) {
  const login = await fetch(origin+'/auth/login?next=missions', {method:'POST', redirect:'manual',
    headers:{origin}, body:new URLSearchParams({password:'roadwatch-mock-only'})});
  expect(login,303);
  assert.equal(login.headers.get('location'),'/index.html#tunnel');
  assert.match(login.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/);
  return login.headers.get('set-cookie').split(';')[0];
}

test('T03 direct access, expired session and capture header keep their own reasons', async t=>{
  const direct = await listener(t);
  expect(await direct.get('/api/agents'),200);
  expect(await direct.get('/api/agents',{via:'sentinel'}),403,'ORIGIN_REJECTED','MANUAL_REVIEW');
  let time = 10000;
  const {origin,get} = await listener(t,{requireSession:true,now:()=>time,sessionSeconds:1});
  const cookie = await sessionCookie(origin);
  expect(await get('/api/agents',{cookie}),200);
  const capture = () => fetch(origin+'/api/robots/TRON1-01/capture',{method:'POST',headers:{origin,cookie}});
  expect(await capture(),403,'CAPTURE_HEADER_REQUIRED','FIX_INPUT');
  time+=1000;
  expect(await capture(),403,'AUTH_REQUIRED','REAUTHENTICATE');
  for (const path of ['/api/agents','/api/swarm/sessions/SWARM-'+'0'.repeat(32)+'/overview']) {
    expect(await get(path,{cookie}),403,'AUTH_REQUIRED','REAUTHENTICATE');
  }
});

const reviewPath = '/api/device-operations/DOP-'+'0'.repeat(32)+'/reviews';
const token = {authorization:'Bearer operator','content-type':'application/json'};

test('T04 receive all 200 early 413 responses, including fragmented and over-cap requests', async t=>{
  const {origin, records} = await listener(t,{operatorToken:'operator'});
  const ids = new Set();
  async function oversized(length, parts, end=true) {
    const req = http.request(origin+reviewPath,{method:'POST',agent:false,signal:AbortSignal.timeout(3000),
      headers:{...token,'content-length':String(length)}});
    const pending = once(req,'response');
    for (const part of parts) req.write(part);
    if (end) req.end();
    const [res] = await pending;
    const bytes = [];
    for await (const chunk of res) bytes.push(chunk);
    ids.add(expect({status:res.statusCode,headers:new Headers(res.headers)},413,'BODY_SIZE_INVALID','FIX_INPUT'));
    assert.equal(JSON.parse(Buffer.concat(bytes)).code,'body_size');
    req.destroy();
  }
  for (let i=0;i<200;i++) {
    const length = [16385,17000,65536,98304][i%4];
    try { await oversized(length, [Buffer.alloc(100),Buffer.alloc(length-100)]); }
    catch (cause) { throw new Error('413 request '+i+' of size '+length,{cause}); }
  }
  assert.equal(ids.size,200);
  await oversized(100000, ['x'],false);
  await oversized(100000,Array(16).fill(Buffer.alloc(4096)),false);
  assert.equal(ids.size,202);
  for (let i=0;i<50 && records.length<202;i++) await pause(10);
  assert.equal(records.length,202);
  assert(records.every(row=>row.error_code==='BODY_SIZE_INVALID' && row.status===413));
});

test('T04 drain stops at 64 KiB and uses a single 100 ms deadline',async ()=>{
  const req = Object.assign(new PassThrough(),{method:'POST'});
  const res = {shouldKeepAlive:true};
  const start = performance.now();
  const drained = drainRejected(req,res);
  req.write(Buffer.alloc(63000));
  await pause(5);
  req.write(Buffer.alloc(7000));
  await drained;
  assert(performance.now()-start >= 80 && performance.now()-start < 1000);
  assert.equal(req.readableLength,70000-65536);
  assert.equal(res.shouldKeepAlive,false);
  assert.equal(req.listenerCount('readable'),0);
  req.destroy();
});

test('T04 invalid JSON, media, cursor, empty, truncated and parser-level requests',async t=>{
  const {origin,get} = await listener(t,{operatorToken:'operator'});
  for (const [body, type, status, reason] of [
    ['','application/json',413,'BODY_SIZE_INVALID'],['{}','text/plain',415,'UNSUPPORTED_MEDIA_TYPE'],
    ['{','application/json',400,'INVALID_JSON'],['{"x":NaN}','application/json',400,'INVALID_JSON'],
    [Buffer.from([255]),'application/json',400,'INVALID_JSON'],['[]','application/json',400,'INVALID_REQUEST'],
  ]) {
    const reply = await fetch(origin+reviewPath,{method:'POST',headers:{...token,'content-type':type},body});
    expect(reply,status,reason,'FIX_INPUT');
    await reply.text();
  }
  expect(await get('/api/events?after=-1'),400,'INVALID_CURSOR','FIX_INPUT');
  expect(await get('/api/missing'),404,'NOT_FOUND','NONE');
  for (const length of ['malformed','120']) {
    const socket = connect(Number(new URL(origin).port),'127.0.0.1');
    socket.setTimeout(2000,()=>socket.destroy(new Error('incomplete request not closed')));
    await once(socket,'connect');
    socket.end(['POST '+reviewPath+' HTTP/1.1','Host: '+new URL(origin).host, 'Authorization: Bearer operator',
      'Content-Type: application/json','Content-Length: '+length,'Connection: close','','{}'].join('\r\n'));
    let bytes='';
    for await (const chunk of socket) bytes+=chunk.toString();
    // Node's HTTP parser owns these connections, including the final premature FIN.
    assert.match(bytes,/^HTTP\/1\.1 400 /);
    assert(!bytes.includes('sentinel') && !bytes.includes('Bearer'));
    assert.equal(bytes.match(/HTTP\/1\.1/g).length,1);
  }
  expect(await get('/api/health'),200);
});

test('T05 T10 all structured readiness failures retain the strict body',async t=>{
  for (const fault of ['CHECK_TIMEOUT','MODEL_CONFIG_INVALID','MODEL_POLICY_DENIED','STORAGE_UNAVAILABLE','CHECK_FAILED']) {
    const {get} = await listener(t,{readinessFault:fault});
    const ready = await get('/api/ready');
    expect(ready,503, fault==='CHECK_FAILED' ? 'SERVICE_UNAVAILABLE' : fault,
      fault==='CHECK_TIMEOUT' ? 'RETRY_LATER' : 'MANUAL_REVIEW');
    const body = await ready.json();
    assert.deepEqual(body,{scope:'live_intake',ready:false,reason_code:fault});
    const status = await get('/api/runtime/status');
    if (fault==='CHECK_FAILED') {
      expect(status,503,'SERVICE_UNAVAILABLE','MANUAL_REVIEW');
      assert.equal((await status.json()).code,fault);
    } else {
      expect(status,200);
      assert.deepEqual((await status.json()).readiness,body);
    }
  }
});

test('T11 T12 stream failures after the first frame never append JSON or expose errors',async t=>{
  let fault = false;
  const {origin, get, records} = await listener(t,{requireSession:true,now:()=>{
    if (fault) throw new Error('sentinel-origin');
    return 10000;
  }});
  const cookie = await sessionCookie(origin);
  const frame = await get('/api/robots/TRON1-01/frame',{cookie});
  expect(frame,200);
  const jpeg = Buffer.from(await frame.arrayBuffer());
  const stream = await get('/api/robots/TRON1-01/stream',{cookie});
  const rid = expect(stream,200);
  const reader = stream.body.getReader();
  // A network read can split even the five-byte record header.
  let first = Buffer.alloc(0);
  while (first.length < 5+jpeg.length) {
    const {done,value} = await reader.read();
    assert(!done, 'premature end of camera frame');
    first = Buffer.concat([first,value]);
  }
  assert.equal(first[0],1);
  assert.equal(first.readUInt32BE(1),jpeg.length);
  assert.deepEqual(first.subarray(5),jpeg);
  fault=true;
  await assert.rejects(reader.read());
  // The peer may observe the disconnect before the server's close callback.
  // waitFor retries a thrown assertion, while a returned false resolves immediately.
  await t.waitFor(()=>{
    const rows = records.filter(row=>row.request_id===rid);
    assert.deepEqual(rows.map(row=>row.phase),['handshake','stream_closed']);
    assert(rows[1].interrupted && rows[1].lifetime_ms>=0);
  });
  const early = await get('/api/agents',{cookie});
  expect(early,500,'UNCLASSIFIED_ERROR','NONE');
  assert.doesNotMatch(await early.text()+JSON.stringify(records),/sentinel|rw_session|Bearer/);
});

test('T12 a failure past the mutation boundary requires a result check',async t=>{
  let fault = false;
  const {origin,records} = await listener(t,{operatorToken:'operator',now:()=>{
    if (fault) throw new Error('sentinel-clock');
    return 10000;
  }});
  fault=true;
  const result = await fetch(origin+'/api/robots/TRON1-01/capture',{method:'POST',
    headers:{...token,'X-RoadWatch-Capture':'1'}});
  expect(result,500,'WRITE_RESULT_UNKNOWN','CHECK_RESULT');
  assert.doesNotMatch(await result.text()+JSON.stringify(records),/sentinel|Bearer/);
});

const sid = 'SWARM-'+'1'.repeat(32);
const ref = 'EV-'+'A'.repeat(32);
const approval = {action:'approve',note:'已核对'};
const identity = {session_id:sid, incident_id:'incident'};
const view = {...identity,status:'waiting_human',last_sequence:7,as_of:'yesterday',
  work_order:{order_id:'order',version:3},assessment:{severity:'medium'},
  pending_action:{interrupt_id:'interruption',actions:['approve'],work_order_id:'order',expected_version:3},
  next_step:{owner:'operator',required_inputs:{approve:['note']}},evidence:{photos:[{id:ref}]}};
const jsonReply = (data,status=200) => new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});

function readRejection(reason='STORAGE_BUSY', action='RETRY_LATER', type='application/json', status=503, rid=fake) {
  return new Response('{"error":"busy"}',{status,headers:{'content-type':type,[code]:reason,[recovery]:action,[id]:rid}});
}

test('T06 T10 only a fresh overview after bounded lock contention can authorize the next step',async()=>{
  const reads = [];
  const changed = {...view,assessment:{severity:'high'}};
  const replies = [jsonReply(view),readRejection(),readRejection('CHECK_TIMEOUT'),jsonReply(changed)];
  const client = actionClient(async (path,init)=>{
    assert.equal(path,'/api/swarm/sessions/'+sid+'/overview');
    reads.push(init);
    return replies.shift();
  });
  const decision = await client.inspectAction(sid);
  const result = await client.submitAction(decision,approval);
  assert.equal(result.state,'stale');
  assert.equal(result.overview.assessment.severity,'high');
  assert.deepEqual(reads.map(r=>r.method??'GET'),['GET','GET','GET','GET']);
  assert.equal(new Set(reads.slice(1).map(r=>r.signal)).size,1,'one deadline across all attempts');

  let writes=0, refreshes=0;
  const active = actionClient(async (path,init)=>{
    if (init.method==='POST') {
      writes++;
      return jsonReply(identity,202);
    }
    if (writes && ++refreshes===1) return readRejection();
    return jsonReply(view);
  });
  const registered = await active.submitAction(await active.inspectAction(sid),approval);
  assert.equal(registered.state,'registered');
  assert.equal(registered.overview.session_id,sid);
  assert.equal(refreshes,2);
  assert.equal(writes,1);
});

test('T08 T10 stop on exhaustion, cancellation, malformed guidance, or an ambiguous write',async()=>{
  for (const [reply,expected] of [
    [()=>readRejection(),3],
    [()=>readRejection('STORAGE_UNAVAILABLE','MANUAL_REVIEW'),1],
    [()=>readRejection('STORAGE_BUSY','FIX_INPUT'),1],
    [()=>readRejection('STORAGE_BUSY','RETRY_LATER','text/html'),1],
    [()=>readRejection('STORAGE_BUSY','RETRY_LATER','application/json',403),1],
    [()=>readRejection('STORAGE_BUSY','RETRY_LATER','application/json',503,'bad'),1],
  ]) {
    let calls=0;
    const client=actionClient(async()=>{ calls++; return reply(); });
    await assert.rejects(client.inspectAction(sid));
    assert.equal(calls,expected);
  }
  for (const mode of ['cancel','deadline']) {
    const stop = new AbortController();
    let calls=0;
    const client=actionClient(async()=>{
      calls++;
      if (mode==='cancel') setTimeout(()=>stop.abort(new Error('sentinel')),10);
      return readRejection();
    },mode==='cancel'?5000:40);
    await assert.rejects(client.inspectAction(sid,{signal:stop.signal}),err=>!err.message.includes('sentinel'));
    assert.equal(calls,1);
  }
  const calls=[];
  const client=actionClient(async (path,init)=>{
    calls.push(init.method??'GET');
    return path.endsWith('/overview') ? jsonReply(view) : readRejection();
  });
  const result=await client.submitAction(await client.inspectAction(sid),approval);
  assert.equal(result.state,'check_result');
  assert.equal((await client.checkAction(result.submission)).state,'check_result');
  assert.deepEqual(calls,['GET','GET','POST','GET','GET']);
});

test('T05 every published pair is accepted, a different action is never trusted',()=>{
  const registry = spec['x-roadwatch-recovery'];
  assert.deepEqual(catalog,registry);
  const actions = new Set(Object.values(registry));
  assert.equal(actions.size,7);
  assert.equal(Object.keys(registry).length,29);
  for (const [key,value] of Object.entries(registry)) {
    for (const other of actions) {
      const failure = parseError(new Response('sentinel',{status:409,headers:{[code]:key,[recovery]:other,[id]:fake}}));
      assert.equal(failure.requestId,fake);
      assert.equal(failure.code,value===other ? key : 'UNCLASSIFIED_ERROR');
      assert.equal(failure.recovery,value===other ? value : 'NONE');
      assert.doesNotMatch(failure.message,/sentinel/);
    }
  }
});

test('T12 legacy headers, new codes, HTML, and ambiguous writes use safe fallbacks',()=>{
  for (const headers of [{}, {[id]:'unsafe', [code]:'FUTURE_CODE',[recovery]:'FIX_INPUT'},
    {[code]:'STORAGE_BUSY'}, {[recovery]:'CHECK_RESULT'}, {[code]:'INVALID_JSON',[recovery]:'NONE'}]) {
    const reply = new Response('<h1>sentinel</h1>',{status:502,headers:{...headers,'content-type':'text/html'}});
    assert.equal(parseError(reply).code,'UNCLASSIFIED_ERROR');
    assert.equal(parseError(reply).requestId,null);
    const fault = parseError(reply,{write:true});
    assert.equal(fault.recovery,'CHECK_RESULT');
    assert.doesNotMatch(JSON.stringify(fault),/sentinel|<h1>/);
  }
  const readOnly = new Response(null,{status:503,headers:{[code]:'STORAGE_BUSY',[recovery]:'RETRY_LATER'}});
  assert.equal(parseError(readOnly,{write:true}).recovery,'CHECK_RESULT');
  assert.equal(parseError(null,{write:true}).status,0);
  assert.equal(parseError(null,{write:true}).requestId,null);
});

test('T06 an earlier decision cannot survive changes to context, inputs or evidence',async()=>{
  const changes = [
    {incident_id:'other'},{session_id:'other'},{pending_action:null},
    {pending_action:{...view.pending_action,interrupt_id:'new'}},
    {pending_action:{...view.pending_action,actions:['reject']}},
    {next_step:{owner:'operator',required_inputs:{approve:['note','evidence_refs']}}},
    {work_order:{...view.work_order,version:4}},{work_order:{...view.work_order,order_id:'new'}},
    {evidence:{photos:[]}},{assessment:{severity:'high'}},{mission_binding:{id:'new'}},
  ];
  for (const change of changes) {
    const calls = [];
    const client = actionClient(async (path,init)=>{
      calls.push(init.method ?? 'GET');
      return jsonReply(calls.length===1 ? view : {...view,...change});
    });
    const decision = await client.inspectAction(sid);
    assert(Object.isFrozen(decision.pending_action.actions));
    const result = await client.submitAction(decision,approval);
    assert.equal(result.state,'stale');
    assert.deepEqual(calls,['GET','GET']);
  }
  const idle = actionClient(async()=>jsonReply({...view,pending_action:null}));
  assert.equal(await idle.inspectAction(sid),null);
  await assert.rejects(idle.submitAction(null,approval),TypeError);
  const partial = actionClient(async()=>jsonReply({...view,pending_action:{...view.pending_action,expected_version:undefined}}));
  await assert.rejects(partial.submitAction(await partial.inspectAction(sid),approval),TypeError);
});

test('T06 simultaneous clicks, a stale response after reread and a failed refresh after 202',async()=>{
  for (const status of [409,202]) {
    let writes=0;
    const client = actionClient(async (path,init)=>{
      if (init.method==='POST') {
        writes++;
        if (status===202) return jsonReply(identity,status);
        return new Response('sentinel',{status,headers:{[code]:'STALE_ACTION_CONTEXT',[recovery]:'REFRESH_STATE'}});
      }
      if (writes) throw new Error('sentinel');
      return jsonReply(view);
    });
    const decision = await client.inspectAction(sid);
    const first = client.submitAction(decision,approval);
    await assert.rejects(client.submitAction(decision,approval),TypeError);
    const result = await first;
    assert.equal(writes,1);
    if (status===202) {
      assert.equal(result.state,'registered');
      assert.doesNotMatch(result.refreshError.message,/sentinel/);
    } else {
      assert.equal(result.state,'rejected');
      assert.equal(result.error.recovery,'REFRESH_STATE');
    }
    assert.deepEqual(JSON.parse(result.submission.body),{...approval,action_id:result.submission.id,
      interrupt_id:'interruption',work_order_id:'order',expected_version:3});
  }
});

test('T07 photo actions freeze only required fields and never reuse an old reference',async()=>{
  for (const action of ['feedback','supply_photo']) {
    const ordered = action==='feedback';
    const current = {...view, status:ordered?'waiting_human':'waiting_evidence',
      pending_action:{...(ordered?view.pending_action:{interrupt_id:'new'}),actions:[action]},
      next_step:{owner:'operator',required_inputs:{[action]:['note','evidence_refs']}}};
    let reads=0;
    const writes=[];
    const client=actionClient(async (path,init)=>{
      if (init.method==='POST') {
        writes.push(init.body);
        return jsonReply(identity,202);
      }
      return jsonReply({...current,as_of:String(++reads),last_sequence:reads});
    });
    const basis=await client.inspectAction(sid);
    const newRef=ref.replaceAll('A','B');
    for (const evidence_refs of [undefined,[],[ref],['bad'],[newRef,newRef]]) {
      await assert.rejects(client.submitAction(basis,{action,note:'补拍',evidence_refs}),TypeError);
    }
    const input = {action,note:'补拍',evidence_refs:[newRef],private:'sentinel'};
    const pending = client.submitAction(basis,input);
    input.note='sentinel';
    input.evidence_refs[0]=ref;
    const {state,submission}=await pending;
    assert.equal(state,'registered');
    assert(Object.isFrozen(submission));
    assert.deepEqual(JSON.parse(submission.body),{action_id:submission.id,action,note:'补拍',evidence_refs:[newRef],
      interrupt_id:ordered?'interruption':'new',...(ordered&&{work_order_id:'order',expected_version:3})});
    assert.equal(submission.after,2);
    assert.throws(()=>client.replayAction(submission,{confirmed:1}));
    assert.throws(()=>client.replayAction({...submission},{confirmed:true}));
    assert.deepEqual(writes,[submission.body]);
    await client.replayAction(submission,{confirmed:true});
    assert.deepEqual(writes,[submission.body,submission.body]);
  }
});

test('T08 T12 absent, unreadable, aborted and timed out responses do not cause another write',async()=>{
  for (const fail of [
    ()=>{throw new TypeError('sentinel')},
    ()=>{throw new DOMException('sentinel','AbortError')},
    ()=>{throw new DOMException('sentinel','TimeoutError')},
    ()=>new Response('<h1>sentinel</h1>',{status:502}),
    ()=>new Response('{',{status:202,headers:{'content-type':'application/json'}}),
    ()=>jsonReply({...identity,session_id:'other'},202),
  ]) {
    let writes=0;
    const client = actionClient(async (path,init)=>{
      if (!init.method) return jsonReply(view);
      writes++;
      return fail();
    });
    const result = await client.submitAction(await client.inspectAction(sid),approval);
    assert.equal(writes,1);
    assert.equal(result.state,'check_result');
    assert.equal(result.error.requestId,null);
    assert.doesNotMatch(JSON.stringify(result.error),/sentinel/);
  }
});

test('T08 T13 only a complete, matching, ordered SSE event proves the lost action at a 64-bit watermark',async()=>{
  const last = 9223372036854775806n;
  const seq = last+1n;
  for (const mode of ['valid','session','incident','event','wrong-action','client','string','gap','truncated','timeout']) {
    let writes=0, aid, streamPath;
    const client=actionClient(async(path,init)=>{
      if (init.method==='POST') {
        writes++;
        aid=JSON.parse(init.body).action_id;
        throw Error('lost response');
      }
      if (path.endsWith('/overview')) return new Response(JSON.stringify({...view,last_sequence:'large'})
        .replace('"large"',String(last)),{headers:{'content-type':'application/json'}});
      if (!path.includes('/stream')) return jsonReply(identity);
      streamPath=path;
      const data={...identity,sequence:'large',event_id:sid+'/'+seq,type:'approval.received',
        payload:{action:'approve',client_action_id:aid,note:'中文'}};
      if (mode==='session') data.session_id='other';
      if (mode==='incident') data.incident_id='other';
      if (mode==='event') data.event_id='other';
      if (mode==='wrong-action') data.payload.action='reject';
      if (mode==='client') data.payload.client_action_id='other';
      const frame=': heartbeat\n\nid: '+(mode==='gap'?last:seq)+'\ndata: '+
        JSON.stringify(data).replace('"large"',mode==='string'?'"'+seq+'"':String(seq))+
        (mode==='truncated'?'\n':'\n\n');
      return new Response(new ReadableStream({start(controller){
        if (mode==='timeout') return;
        for (const byte of new TextEncoder().encode(frame)) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      }}),{headers:{'content-type':'text/event-stream'}});
    },mode==='timeout'?75:2000);
    const result=await client.submitAction(await client.inspectAction(sid),approval);
    assert.equal(result.submission.after,last);
    const running = setTimeout(()=>{},1000); // AbortSignal.timeout alone will not keep Node running.
    const proof = await client.checkAction(result.submission).finally(()=>clearTimeout(running));
    assert.equal(streamPath,'/api/swarm/sessions/'+sid+'/stream?after='+last);
    assert.equal(proof?.state,mode==='valid'?'registered':'check_result',mode);
    assert.equal(writes,1);
  }
});
