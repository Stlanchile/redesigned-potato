// Same module, same sequence of explicit decisions against each authenticated fixture.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {setTimeout as pause} from 'node:timers/promises';
import {actionClient, parseError} from '../docs/api-actions-example.mjs';

export async function exerciseActions(origin, sid) {
  const login = await fetch(origin+'/auth/login',{method:'POST',redirect:'manual',headers:{origin},
    body:new URLSearchParams({password:'roadwatch-mock-only'})});
  assert.equal(login.status,303);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const send = (path, init={}) => fetch(origin+path, {...init,headers:{...init.headers,origin,cookie}});
  const base = '/api/swarm/sessions/'+sid;
  const json = async (path, init) => {
    const response = await send(path, init);
    assert(response.ok);
    return response.json();
  };
  const {events:[event]} = await json('/api/events');
  const capture = async () => {
    const photo = await json('/api/robots/TRON1-01/capture',{method:'POST',headers:{'X-RoadWatch-Capture':'1'}});
    await json('/api/evidence/'+photo.evidence_id,{method:'PATCH',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({inspection_point_id:event.location, mission_id:event.mission_id})});
    return photo.evidence_id;
  };

  // A real TCP relay forwards exactly one write, consumes its full 202, then
  // cuts the downstream response after the first byte of the promised body.
  let forwarded = 0, accepted, interrupted;
  const relay = createServer(async (req,res) => {
    try {
      assert.equal(req.method,'POST');
      assert.equal(req.url,base+'/actions');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      forwarded++;
      const reply = await send(req.url,{method:'POST',headers:{'Content-Type':'application/json'},body:Buffer.concat(chunks)});
      const bytes = Buffer.from(await reply.arrayBuffer());
      assert.equal(reply.status,202);
      assert.equal(JSON.parse(bytes).session_id,sid);
      accepted = reply.headers.get('X-Request-ID');
      res.writeHead(202,{'Content-Type':'application/json','Content-Length':bytes.length,
        'X-Request-ID':accepted, Connection:'close'});
      res.write(bytes.subarray(0,1));
      res.socket.end();
    } catch (error) {
      interrupted = error;
      res.destroy();
    }
  });
  relay.listen(0,'127.0.0.1');
  await once(relay,'listening');
  const writes = [];
  const client = actionClient((path,init)=>{
    if (init.method==='POST') {
      writes.push(init.body);
      if (writes.length===1) return fetch('http://127.0.0.1:'+relay.address().port+path,init);
    }
    return send(path,init);
  });
  async function waiting(action) {
    for (let i=0;i<100;i++) {
      const decision = await client.inspectAction(sid);
      if (decision?.pending_action.actions.includes(action)) return decision;
      await pause(50);
    }
    assert.fail('Expected '+action);
  }
  try {
    const first = await waiting('supply_photo');
    const old = await waiting('supply_photo');
    const fields = {action:'supply_photo',note:'同点位补拍',evidence_refs:[await capture()]};
    const lost = await client.submitAction(first,fields);
    if (interrupted) throw interrupted;
    assert.equal(forwarded,1);
    assert.equal(lost.state,'check_result');
    assert.equal(lost.error.recovery,'CHECK_RESULT');
    assert.equal(lost.error.requestId,accepted);
    assert.match(accepted,/^[a-f0-9]{32}$/);
    assert.equal(lost.submission.body,writes[0]);
    const proof = await client.checkAction(lost.submission);
    assert.equal(proof.state,'registered');
    assert.equal(proof.session.session_id,sid);
    const approval = await waiting('approve');
    assert.equal((await client.submitAction(old,fields)).state,'stale');
    assert.throws(()=>client.replayAction(lost.submission));
    assert.equal(writes.length,1);
    const receipt = await client.replayAction(lost.submission,{confirmed:true});
    assert.equal(receipt.state,'registered');
    assert.equal(receipt.overview.work_order.version,1);
    assert.deepEqual(writes,[writes[0],writes[0]]);
    const conflict = await send(base+'/actions',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...JSON.parse(writes[0]),note:'另一决定'})});
    assert.equal(conflict.status,409);
    assert.equal(parseError(conflict).code,'ACTION_ID_CONFLICT');
    await conflict.arrayBuffer();
    for (const action of ['approve','acknowledge','feedback','accept']) {
      const decision = action==='approve' ? approval : await waiting(action);
      const result = await client.submitAction(decision,{action,note:'已核对',
        ...(action==='feedback' ? {evidence_refs:[await capture()]} : {})});
      assert.equal(result.state,'registered');
      assert.equal(result.overview.session_id,sid);
    }
    let current;
    for (let i=0;i<100;i++) {
      current = await json(base);
      if (current.status==='completed') break;
      await pause(50);
    }
    assert.equal(current.status,'completed');
    assert.equal(await client.inspectAction(sid),null);
    const events = await json(base+'/timeline?limit=100');
    assert(!events.has_more);
    assert.equal(events.items.filter(e=>e.type==='approval.received' && e.action==='supply_photo').length,1);
    assert.equal(writes.length,6);
    console.log('Independent client verified supply_photo, lost 202, SSE proof, stale stop, explicit replay, conflict and approval');
  } finally {
    relay.closeAllConnections();
    await new Promise(resolve=>relay.close(resolve));
  }
}
