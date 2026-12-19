import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assistant, conflicts, page, parseJSON, session as sessionPath} from '../../../docs/agent-team-example.mjs';
import {actionClient, parseError} from '../../../docs/api-actions-example.mjs';
import {RoadWatchError} from '@roadwatch/sdk';
import {client, failure, recovery, reply, sid, vector, view} from './vectors.mjs';

test('T06 the standalone assistant and SDK read exactly one overview and preserve both conflict sources', async () => {
  const paths = [];
  const send = path => { paths.push(new URL(path, 'http://localhost').pathname); return view; };
  const previous = await assistant(sid, send);
  const rw = client(async url=>reply(send(url)));
  const current = await rw.swarm.overview(sid);
  assert.deepEqual(paths, Array(2).fill(sessionPath(sid)+'/overview'));
  assert.deepEqual(conflicts(current), conflicts(previous));
  assert.deepEqual(conflicts(current)[0].map(row=>row.value), ['active','clear']);
  assert.equal(current.assessment.severity,'unassessed');
  assert.deepEqual(current.pending_action.actions,['reassess','record_review']);
  rw.close();
});

test('T07 standalone and SDK preserve cursor text and page query through signed int64 max', async () => {
  const rw = client(async url=>{
    const u = new URL(url);
    const after = u.searchParams.get('after');
    const before = await page(sid, after, 1, path=>path);
    assert.equal(u.pathname+u.search,before);
    return reply({...vector('SwarmTimeline'), items:[],has_more:false,next_after:JSON.rawJSON(after)});
  });
  for (const n of [2n**53n-1n,2n**53n,2n**53n+1n,2n**63n-1n]) {
    const result = await rw.swarm.timeline(sid,{after:String(n),limit:1});
    assert.equal(result.next_after,BigInt(parseJSON('{"next_after":'+n+'}').next_after));
  }
  rw.close();
});

test('T10 the complete recovery catalog matches the standalone consumer', async () => {
  assert.equal(Object.keys(recovery).length,29);
  assert.equal(new Set(Object.values(recovery)).size,7);
  for (const [code, action] of Object.entries(recovery)) {
    const response = failure(503,code);
    const legacy = parseError(response);
    const rw = client(async()=>response);
    await assert.rejects(rw.runtime.health(), e=> e instanceof RoadWatchError &&
      e.code === legacy.code && e.recovery === legacy.recovery && e.code === code && e.recovery === action);
    rw.close();
  }
});

test('T12 both clients invalidate a changed decision basis without submitting',async () => {
  for (const sdk of [false,true]) {
    let count=0;
    const send = async (_url,init)=>{
      assert.notEqual(init.method,'POST');
      return reply(++count===1 ? view : {...view,initial_risk:'high'});
    };
    const legacy = actionClient(send);
    const rw = client(send);
    const {inspect,submit} = sdk ? rw.actions : {inspect:legacy.inspectAction,submit:legacy.submitAction};
    const decision = await inspect(sid);
    assert(Object.isFrozen(decision.evidence.sensors[0]));
    const result = await submit(decision,{action:'record_review',note:'复核'});
    assert.equal(result.state,'stale');
    assert.equal(count,2);
    rw.close();
  }
});
