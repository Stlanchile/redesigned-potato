import {test} from 'node:test';
import assert from 'node:assert/strict';
import {client, failure, frame, reply, sid, stream, tick, view} from './vectors.mjs';

function source() {
  let writer, cancelled=0;
  const body=new ReadableStream({start(c){ writer=c; }, cancel(){ cancelled++; }});
  return {body, send(text) {writer.enqueue(typeof text==='string' ? new TextEncoder().encode(text) : text);},
    finish() {writer.close();}, get cancelled() {return cancelled;}};
}

function watch(fetch, options) {
  const rw=client(fetch,options);
  const errors=[], states=[], views=[];
  const sub=rw.swarm.subscribe(sid,{onUpdate:v=>views.push(v),onError:e=>errors.push(e),onState:s=>states.push(s)});
  return {rw,sub,errors,states,views};
}

test('T08 split UTF-8, CR, LF, CRLF, comments and duplicate frames produce one refresh', async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const s=source();
  let reads=0;
  const {sub,views,errors}=watch(async url=>url.includes('/stream')?stream(s.body):reply({...view,last_sequence:71+reads++}));
  await sub.ready; await tick();
  const event=frame(72,{payload:{text:'合成数据'}});
  const data=': heartbeat\r\n\r\n'+event.replaceAll('\n','\r\n')+event.replaceAll('\n','\r')+event;
  for (const byte of new TextEncoder().encode(data)) s.send(Uint8Array.of(byte));
  await tick(); t.mock.timers.tick(49);await tick();
  assert.equal(reads,1);
  t.mock.timers.tick(1);await tick();
  assert.deepEqual(views.map(v=>v.last_sequence),[71n,72n]);
  assert.deepEqual(errors,[]);
  sub.close(); sub.close();await tick();
  assert.equal(s.cancelled,1);
  assert.equal(s.body.locked,false);
});

test('T08 signed 64-bit event ids stay exact across reconnects and newer snapshots', async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for (const n of [2n**53n-1n,2n**53n,2n**53n+1n,2n**63n-1n]) {
    const paths=[], sockets=[source(),source()];
    let reads=0;
    const {sub,errors}=watch(async url=>{
      if (url.includes('/stream')) {
        paths.push(new URL(url).searchParams.get('after'));
        return stream(sockets[paths.length-1].body);
      }
      return reply({...view,last_sequence:JSON.rawJSON(String(reads++ ? 2n**63n-1n : n-1n))});
    });
    await sub.ready; await tick();
    sockets[0].send(frame(n)+'id: 8\ndata: {"partial":');
    await tick(); t.mock.timers.tick(50);await tick();
    sockets[0].finish(); await tick();
    t.mock.timers.tick(250);await tick();
    assert.deepEqual(paths,[String(n-1n),String(n)]);
    assert.deepEqual(errors.map(e=>e.kind),['network']);
    sub.close(); await tick();
    assert(!sockets[1].body.locked);
  }
});

test('T08 a gap resumes from the last consecutive event even as the timeline and snapshot advance',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const paths=[], sockets=[source(),source(),source()];
  let sequence=71;
  const {sub,errors,states,views,rw}=watch(async url=>{
    if (url.includes('/stream')) {
      paths.push(new URL(url).searchParams.get('after'));
      return stream(sockets[paths.length-1].body);
    }
    if(url.includes('/timeline')) return reply({session_id:sid,incident_id:view.incident_id,
      last_sequence:99,next_after:99,has_more:false,items:[]});
    return reply({...view,last_sequence:sequence});
  });
  await sub.ready; await tick();
  sockets[0].send(frame(72)+frame(74)); await tick();
  sequence=99;
  await rw.swarm.timeline(sid);await sub.refresh();
  t.mock.timers.tick(250);await tick();
  sockets[1].send(frame(73)+frame(74)); await tick();
  t.mock.timers.tick(50);await tick();
  sockets[1].finish();await tick();
  t.mock.timers.tick(500);await tick();
  assert.deepEqual(paths,['71','72','74']);
  assert.deepEqual(errors.map(e=>e.kind),['gap','network']);
  assert.equal(views.at(-1).last_sequence,99n);
  assert(states.includes('interrupted') && states.includes('recovered'));
  sub.close();await tick();
  assert(sockets.every(s=>!s.body.locked));
});

test('T08 permanently missing raw event stops after five bounded reconnects',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const paths=[];
  const {sub,errors}=watch(async url=>{
    if (url.includes('/stream')) {paths.push(url);return stream(frame(73));}
    return reply(view);
  });
  await sub.ready; await tick();
  for (const ms of [250,500,1000,2000,4000]) {
    const count=paths.length;
    t.mock.timers.tick(ms-1); await tick();assert.equal(paths.length,count);
    t.mock.timers.tick(1);await tick(); assert.equal(paths.length,count+1);
  }
  t.mock.timers.tick(100000);await tick();
  assert.equal(paths.length,6);
  assert(paths.every(url=>url.endsWith('after=71')));
  assert.equal(sub.state,'terminated');
  assert.equal(errors.at(-1).kind,'gap');
});

test('T08 disconnect then expired credentials terminates without fallback or infinite retries',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let count=0;
  const {sub,errors}=watch(async url=>url.includes('/stream') ?
    (++count===1 ? stream(': heartbeat\n\n') : failure(403,'AUTH_REQUIRED')) : reply(view));
  await sub.ready; await tick();
  t.mock.timers.tick(250);await tick();t.mock.timers.tick(100000);await tick();
  assert.equal(sub.state,'unauthorized');
  assert.equal(errors.at(-1).recovery,'REAUTHENTICATE');
  assert.equal(count,2);
});

test('T08 invalid identity, numeric ids, corrupt UTF-8, oversized frames and partial buffers fail closed',async ()=>{
  for (const data of [frame(72,{schema_version:2}),frame(72,{event_id:sid+'/1'}),
    frame(72,{session_id:'SWARM-'+'0'.repeat(32)}),frame(72,{incident_id:'EVT-API-'+'0'.repeat(12)}),
    frame(72,{sequence:73}),frame(2n**63n),frame(-1),frame(1.5),frame(0),frame(72).replace('id: 72','id: bad'),
    'id: 72\nid: 72\ndata: {}\n\n',new Uint8Array([100,97,116,97,58,255,10,10]),
    'data: '+'a'.repeat(1024*1024),': '+'a'.repeat(1024*1024)+'\n\n']) {
    const s=source();
    const {sub,errors}=watch(async url=>url.includes('/stream') ? stream(s.body) : reply(view));
    await sub.ready;await tick(); s.send(data);await tick();
    assert.equal(sub.state,'terminated');
    assert.equal(errors.length,1);
    assert.equal(errors[0].kind,'protocol');
    assert.equal(s.cancelled,1);
  }
});

test('T08 handshake and idle deadlines are independent of short HTTP timeout and heartbeat resets idle',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const s=source();
  let count=0;
  const {sub,errors}=watch(async url=>{
    if (!url.includes('/stream')) return reply(view);
    return ++count===1 ? new Promise(()=>{}) : stream(s.body);
  },{timeoutMs:5});
  await sub.ready;await tick();
  t.mock.timers.tick(9999);await tick();assert.equal(errors.length,0);
  t.mock.timers.tick(1);await tick();assert.equal(errors[0].kind,'timeout');
  t.mock.timers.tick(250);await tick();
  t.mock.timers.tick(60000);s.send(': heartbeat\n\n');await tick();
  t.mock.timers.tick(89999);await tick();assert.equal(errors.length,1);
  t.mock.timers.tick(1);await tick();assert.equal(errors[1].kind,'timeout');
  sub.close(); await tick(); assert.equal(s.cancelled,1);
});

test('T09 concurrent refreshes discard late HTTP results but render a newer equal watermark',async ()=>{
  const s=source(),pending=[];
  let reads=0;
  const status=status=>reply({...view,status,pending_action:null,next_step:{owner:'runtime',label:'等待',required_inputs:{}}});
  const {sub,views}=watch(async url=>{
    if (url.includes('/stream')) return stream(s.body);
    if (!reads++) return status('failed');
    return new Promise(resolve=>pending.push(resolve));
  });
  await sub.ready; await tick();
  const old=sub.refresh(),recent=sub.refresh();
  await tick();
  pending[1](status('queued'));await recent;
  pending[0](status('failed'));await old;
  const late=assert.rejects(sub.refresh(),{kind:'closed'});await tick();
  sub.close(); pending[2](status('completed')); await late; await tick();
  assert.deepEqual(views.map(v=>v.status),['failed','queued']);
  assert.equal(s.cancelled,1);
});

test('T09 notification bursts merge during an in-flight refresh and keep the final change',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const s=source();
  let reads=0, resolve;
  const {sub,views}=watch(async url=>{
    if (url.includes('/stream')) return stream(s.body);
    if (++reads===2) return new Promise(r=>{resolve=r;});
    return reply({...view,last_sequence:reads===1 ? 71 : 201});
  });
  await sub.ready; await tick();
  s.send(frame(72));await tick();t.mock.timers.tick(50);await tick();
  for (let n=73;n<=201;n++) s.send(frame(n));
  await tick();t.mock.timers.tick(500);await tick();
  assert.equal(reads,2);
  resolve(reply({...view,last_sequence:72}));await tick();
  t.mock.timers.tick(50);await tick();
  assert.equal(reads,3);
  assert.equal(views.at(-1).last_sequence,201n);
  sub.close();
});

test('T09 initial cancellation, session switches and callback exceptions are isolated per client',async ()=>{
  const s=source(), states=[],errors=[];
  const a=client(()=>new Promise(()=>{}));
  const b=client(async url=>url.includes('/stream') ? stream(s.body) : reply(view));
  const closed=a.swarm.subscribe(sid,{onUpdate:assert.fail});
  const sub=b.swarm.subscribe(sid,{onUpdate(){throw Error('private');},
    onState(state){states.push(state);},onError(e){errors.push(e);throw Error('private');}});
  a.close();a.close();await assert.rejects(closed.ready,{kind:'closed'});
  await sub.ready; await tick();
  assert.equal(sub.state,'open'); assert.equal(errors[0].kind,'callback');
  await sub.refresh();
  assert.equal(errors.length,2);
  assert(!JSON.stringify(errors).includes('private'));
  b.close();await tick();
  assert.equal(sub.state,'closed');assert.equal(s.cancelled,1);
  const abort=new AbortController();
  const rw=client(async()=>reply(view));
  const off=rw.swarm.subscribe(sid,{signal:abort.signal,onUpdate:assert.fail});
  abort.abort();await assert.rejects(off.ready,{kind:'cancelled'});
  await tick();assert.equal(off.state,'closed');
});

test('T08 heartbeats cannot erase a known gap or keep a broken recovery alive',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const sockets=[source(),source(),source()];
  const paths=[];
  const {sub,states,errors}=watch(async url=>{
    if(!url.includes('/stream')) return reply(view);
    paths.push(new URL(url).searchParams.get('after'));
    return stream(sockets[paths.length-1].body);
  },{idleTimeoutMs:1000});
  await sub.ready; await tick();
  sockets[0].send(frame(74)); await tick();
  t.mock.timers.tick(250); await tick();
  assert.equal(sub.state,'connecting');
  t.mock.timers.tick(800); sockets[1].send(': still here\n\n'); await tick();
  t.mock.timers.tick(200); await tick();
  assert.equal(sockets[1].cancelled,1);
  assert.deepEqual(errors.map(e=>e.kind),['gap','gap']);
  t.mock.timers.tick(500); await tick();
  sockets[2].send(frame(72)+frame(73)); await tick();
  assert(!states.includes('recovered'));
  sockets[2].send(frame(74)); await tick();
  assert.equal(sub.state,'recovered');
  assert.deepEqual(paths,['71','71','71']);
  sub.close(); await tick();
  assert(sockets.every(s=>s.cancelled===1 && !s.body.locked));
});

test('T09 continuous notifications cannot move the 250 ms maximum wait',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const s=source();
  let reads=0;
  const {sub}=watch(async url=>url.includes('/stream')?stream(s.body):reply({...view,last_sequence:71+reads++}));
  await sub.ready; await tick();
  for (let n=72;n<=78;n++) {
    if(n>72) t.mock.timers.tick(40);
    s.send(frame(n));await tick();
  }
  t.mock.timers.tick(9);await tick();assert.equal(reads,1);
  t.mock.timers.tick(1);await tick();assert.equal(reads,2);
  s.send(frame(79));await tick();
  sub.close();
  t.mock.timers.tick(100000);await tick();
  assert.equal(reads,2);
  assert.equal(s.cancelled,1);
});

test('T09 rapid session switches suppress late snapshots, old timers and deferred callbacks',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const observed=[], late=[], sources=[];
  const rw=client(async url=>{
    const id=url.match(/SWARM-[0-9a-f]{32}/)[0];
    if (url.includes('/stream')) {
      const socket=source();
      sources.push(socket);
      return stream(socket.body);
    }
    const result=reply({...view, session_id:id});
    if (id.endsWith('f')) return new Promise(resolve=>late.push(()=>resolve(result)));
    return result;
  });
  const watchId=id=>rw.swarm.subscribe(id,{onUpdate:v=>observed.push(v.session_id)});
  const ids=['a','b','c'].map(ch=>'SWARM-'+ch.repeat(32));
  for (const id of ids) {
    const stale=watchId('SWARM-'+'f'.repeat(32));
    stale.close();
    await assert.rejects(stale.ready,{kind:'closed'});
    const current=watchId(id);
    await current.ready; await tick();
    sources.at(-1).send(frame(72,{session_id:id,event_id:id+'/72'}));
    await tick();
    current.close();
  }
  for(const finish of late.reverse()) finish();
  t.mock.timers.tick(100000); await tick();
  assert.deepEqual(observed,ids);
  assert.equal(sources.length,3);
  assert(sources.every(s=>s.cancelled===1 && !s.body.locked));
  rw.close();
});

test('T08 initial snapshot failure terminates without opening a stream',async ()=>{
  let calls=0;
  const {sub,errors,states}=watch(async()=>{calls++;return failure(403,'AUTH_REQUIRED');});
  await assert.rejects(sub.ready,{code:'AUTH_REQUIRED'});
  assert.deepEqual(states,['loading','unauthorized']);
  assert.equal(errors.length,1);
  assert.equal(calls,1);
  sub.close();
  await assert.rejects(sub.refresh(),{code:'AUTH_REQUIRED'});
  assert.equal(calls,1);
});
