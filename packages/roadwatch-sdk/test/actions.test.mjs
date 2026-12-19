import {test} from 'node:test';
import assert from 'node:assert/strict';
import {client, failure, frame, incident, reply, session, sid, stream, tick, view} from './vectors.mjs';

const fields={action:'record_review',note:'private'};
const order={order_id:'WO-TEST',version:2,status:'approved',accepted:false};
const photo='EV-'+'B'.repeat(32);

function decisionView(action) {
  const review=['record_review','reassess'].includes(action);
  const needsOrder=action!=='supply_photo' && !review;
  const inputs=['feedback','supply_photo'].includes(action) ? ['note','evidence_refs'] : ['note'];
  return {...view,status:review?'needs_review':needsOrder?'waiting_human':'waiting_evidence',
    work_order:needsOrder?order:null,
    pending_action:{interrupt_id:'current',actions:[action],
      ...(needsOrder && {work_order_id:order.order_id,expected_version:order.version})},
    next_step:{owner:'operator',label:'核对',required_inputs:{[action]:inputs}}};
}

function proof(id, action=fields.action, seq=72, extra={}, updateAction=action) {
  return frame(seq,{type:'approval.received',payload:{action_id:'server',client_action_id:id,action,
    note:'private',update:{order_id:null,action:updateAction,actor:'操作席',at:view.as_of,note:'private',fixture:true,evidence_refs:[]}},
    ...extra});
}

test('T12 all ten actions send only validated fields with the offered context, including new photos',async()=>{
  for (const action of ['approve','reject','acknowledge','feedback','accept','return_for_followup',
    'request_review','supply_photo','reassess','record_review']) {
    const snapshot=decisionView(action);
    const writes=[];
    const rw=client(async (url,{method,body})=>{
      if (method==='GET') return reply(snapshot);
      writes.push(JSON.parse(body));return reply(session,202);
    });
    const decision=await rw.actions.inspect(sid);
    const values={action,note:'处理'};
    if (action==='supply_photo'||action==='feedback') {
      for (const refs of [undefined,[],['bad'],[photo,photo],[view.evidence.photos[0].id]]) {
        await assert.rejects(rw.actions.submit(decision,{...values,evidence_refs:refs}),{kind:'input'});
      }
      values.evidence_refs=[photo];
    }
    const result=await rw.actions.submit(decision,values);
    assert.equal(result.state,'registered');
    assert.equal(writes.length,1);
    assert.match(writes[0].action_id,/^[a-f0-9-]{36}$/);
    assert.deepEqual(writes[0],{...values,interrupt_id:'current',action_id:result.submission.id,
      ...(snapshot.work_order && {work_order_id:order.order_id,expected_version:order.version})});
    await assert.rejects(rw.actions.replay(result.submission,{confirmed:true}),{kind:'input'});
  }
});

test('T12 decisions are deeply immutable, single-use and bound to the issuing client',async()=>{
  let posts=0;
  const fetch=async (url,init)=>{
    if(init.method==='GET') return reply(view);
    posts++;return reply(session,202);
  };
  const rw=client(fetch),other=client(fetch);
  const d=await rw.actions.inspect(sid);
  assert.throws(()=>d.pending_action.actions.push('accept'),TypeError);
  assert.throws(()=>{d.evidence.sensors[0].value='bad';},TypeError);
  for (const bad of [null,{}, {action:'approve',note:'private'}, {...fields,note:' '},{...fields,note:'a'.repeat(2001)},
    {...fields,evidence_refs:[photo]},{...fields,action_id:'fake'}]) {
    await assert.rejects(rw.actions.submit(d,bad),{kind:'input'});
  }
  await assert.rejects(other.actions.submit(d,fields),{kind:'input'});
  await assert.rejects(rw.actions.submit({...d},fields),{kind:'input'});
  const result=rw.actions.submit(d,fields);
  await assert.rejects(rw.actions.submit(d,fields),{kind:'input'});
  assert.equal((await result).state,'registered');
  assert.equal(posts,1);
  const none=client(async()=>reply({...view,next_step:{...view.next_step,owner:'runtime'}}));
  assert.equal(await none.actions.inspect(sid),null);
  const mismatch=decisionView('approve');
  mismatch.pending_action.expected_version++;
  const bad=client(async()=>reply(mismatch));
  await assert.rejects(bad.actions.submit(await bad.actions.inspect(sid),{action:'approve',note:'检查'}),{kind:'input'});
});

test('T12 a changed basis blocks the POST, while sample time, display text and raw watermark may change',async()=>{
  for(const changes of [
    {pending_action:{...view.pending_action,interrupt_id:'later'}},
    {assessment:{...view.assessment,basis:'historical'}}, {evidence:{...view.evidence,truncated:true}},
    {mission_binding:null}, {provenance:{execution:null,evidence:null}}, {work_order:order},
    {next_step:{...view.next_step,required_inputs:{reassess:['note']}}},
  ]) {
    let n=0;
    const rw=client(async (_,init)=>{
      assert.equal(init.method,'GET');
      return reply(++n===1?view:{...view,...changes});
    });
    const result=await rw.actions.submit(await rw.actions.inspect(sid),fields);
    assert.equal(result.state,'stale');assert.equal(n,2);
  }
  let reads=0;
  const rw=client(async (_,init)=>{
    if(init.method==='POST')return reply(session,202);
    return reply(++reads===1?view:{...view,as_of:'2026-12-18T00:00:00Z',summary:'new',last_sequence:98});
  });
  const result=await rw.actions.submit(await rw.actions.inspect(sid),fields);
  assert.equal(result.state,'registered');
  assert.equal(result.submission.after,98n);
});

test('T12 known rejects keep recovery and a confirmed 202 survives a failed refresh',async()=>{
  for (const status of [403,409,202]) {
    let posted=false;
    const rw=client(async(_,init)=>{
      if (init.method==='GET') return posted?failure(403,'AUTH_REQUIRED'):reply(view);
      posted=true;
      return status===202?reply(session,202):failure(status,status===409?'STALE_ACTION_CONTEXT':'AUTH_REQUIRED');
    });
    const result=await rw.actions.submit(await rw.actions.inspect(sid),fields);
    if (status===202) {
      assert.equal(result.state,'registered');
      assert.equal(result.refreshError.code,'AUTH_REQUIRED');
    } else {
      assert.equal(result.state,'rejected');
      assert.equal(result.error.status,status);
    }
    await assert.rejects(rw.actions.replay(result.submission,{confirmed:true}),{kind:'input'});
  }
});

async function lost(makeStream, post=()=>reply('{"truncated":',202)) {
  const writes=[];
  const rw=client(async(url,init)=>{
    if (init.method==='POST') {
      writes.push(init.body);
      return writes.length===1?post(init):reply(session,202);
    }
    if(url.includes('/stream')) {
      assert(url.endsWith('?after=71'));
      return makeStream(JSON.parse(writes[0]).action_id);
    }
    return reply(url.endsWith('/overview')?view:session);
  });
  const result=await rw.actions.submit(await rw.actions.inspect(sid),fields);
  assert.equal(result.state,'check_result');
  assert.equal(result.error.recovery,'CHECK_RESULT');
  assert(!JSON.stringify(result.error).includes('private'));
  assert(Object.isFrozen(result.submission));
  assert(!('body' in result.submission));
  return {rw,writes,submission:result.submission};
}

test('T13 wrong action, client ID, session, incident, ID, sequence and incomplete events are never proof', async()=>{
  const foreign='SWARM-'+'2'.repeat(32);
  for (const generate of [()=>proof('another'),id=>proof(id,'reassess'),id=>proof(id,fields.action,73),
    id=>proof(id,fields.action,72,{event_id:sid+'/99'}),id=>proof(id,fields.action,72,{incident_id:'EVT-API-'+'F'.repeat(12)}),
    id=>proof(id,fields.action,72,{session_id:'SWARM-'+'1'.repeat(32)}),id=>proof(id).slice(0,-2),
    id=>proof(id,fields.action,72,{session_id:foreign,event_id:foreign+'/72'}),
    id=>proof(id,fields.action,72,{},'reassess'),
    id=>frame(72)+proof(id),id=>proof(id,fields.action,72,{type:'some.other.event'}),
    id=>frame(72,{type:'approval.received',payload:{action:fields.action,client_action_id:id}})]) {
    const {rw,writes,submission}=await lost(id=>stream(generate(id)));
    const result=await rw.actions.check(submission);
    assert.equal(result.state,'check_result');
    assert.equal(writes.length,1);
    rw.close();
  }
});

test('T13 exact contiguous receipt ends reconciliation and permanently closes replay',async()=>{
  const {rw,writes,submission}=await lost(id=>stream(frame(72)+proof(id,fields.action,73)));
  const result=await rw.actions.check(submission);
  assert.equal(result.state,'registered');
  assert.equal(result.session.incident_id,incident);
  await assert.rejects(rw.actions.replay(submission,{confirmed:true}),{kind:'input'});
  assert.equal(writes.length,1);
});

test('T13 check and replay are mutually exclusive, replay requires original handle and explicit consent',async()=>{
  let cancel=0;
  const {rw,writes,submission}=await lost(()=>stream(new ReadableStream({cancel(){cancel++;}})));
  const controller=new AbortController();
  const checking=rw.actions.check(submission,{signal:controller.signal});
  await tick();
  await assert.rejects(rw.actions.replay(submission,{confirmed:true}),{kind:'input'});
  controller.abort();
  assert.equal((await checking).state,'check_result');
  assert.equal(cancel,1);
  await assert.rejects(rw.actions.replay(submission),{kind:'input'});
  await assert.rejects(rw.actions.replay(submission,{confirmed:1}),{kind:'input'});
  await assert.rejects(client().actions.replay(submission,{confirmed:true}),{kind:'input'});
  await assert.rejects(rw.actions.replay({...submission},{confirmed:true}),{kind:'input'});
  const replay=rw.actions.replay(submission,{confirmed:true});
  await assert.rejects(rw.actions.replay(submission,{confirmed:true}),{kind:'input'});
  assert.equal((await replay).state,'registered');
  await assert.rejects(rw.actions.replay(submission,{confirmed:true}),{kind:'input'});
  assert.deepEqual(writes,[writes[0],writes[0]]);
});

test('T13 check has one deadline even if a stream never sends a receipt',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let cancelled=0;
  const {rw,submission,writes}=await lost(()=>stream(new ReadableStream({cancel(){cancelled++;}})));
  const checking=rw.actions.check(submission);
  await tick(); t.mock.timers.tick(5000);
  const result=await checking;
  assert.equal(result.state,'check_result');
  assert.equal(result.error.kind,'timeout');
  assert.equal(cancelled,1);
  assert.equal(writes.length,1);
});

test('T13 network failure, invalid success, cancellation after dispatch and write timeout preserve the handle',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for (const post of [()=>{throw Error('private');},()=>reply({},202),()=>reply({...session,incident_id:'EVT-API-'+'9'.repeat(12)},202),
    ()=>failure(503,'WRITE_RESULT_UNKNOWN'),()=>new Response(null,{status:502}),()=>new Promise(()=>{})]) {
    const run=lost(()=>stream(''),post);
    await tick(); t.mock.timers.tick(5000);
    assert.equal((await run).writes.length,1);
  }
  const controller=new AbortController();
  let count=0;
  const rw=client(async(_,init)=>{
    if (init.method==='GET') return reply(view);
    count++;controller.abort('private');return reply(session,202);
  });
  const result=await rw.actions.submit(await rw.actions.inspect(sid),fields,{signal:controller.signal});
  assert.equal(result.state,'check_result');
  assert.equal(result.error.kind,'cancelled');
  assert.equal(count,1);
});

test('T13 closing a client revokes its still-pending submission',async()=>{
  const {rw,submission,writes}=await lost(()=>assert.fail());
  rw.close();
  await assert.rejects(rw.actions.check(submission),{kind:'closed'});
  await assert.rejects(rw.actions.replay(submission,{confirmed:true}),{kind:'closed'});
  assert.equal(writes.length,1);
});

test('T12 submitted photo references cannot be replaced during the basis refresh',async()=>{
  const snapshot=decisionView('supply_photo'), fields={action:'supply_photo',note:'核对',evidence_refs:[photo]};
  let posted;
  const rw=client(async(_,init)=>{
    if(init.method==='GET') return reply(snapshot);
    posted=JSON.parse(init.body);
    return reply(session,202);
  });
  const pending=rw.actions.submit(await rw.actions.inspect(sid),fields);
  fields.evidence_refs[0]='EV-'+'C'.repeat(32);
  fields.note='replaced';
  assert.equal((await pending).state,'registered');
  assert.deepEqual(posted.evidence_refs,[photo]);
  assert.equal(posted.note,'核对');
  rw.close();
});
