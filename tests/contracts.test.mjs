import assert from 'node:assert/strict';
import test from 'node:test';
import { readSse } from '../frontend/dev/interactions.mjs';

const sessionId = 'SWARM-'+'a'.repeat(32);
const incidentId = 'EVT-API-000000000001';
const start = (id, args = {}) => ['tool.started', {tool:'evidence.load', call_id:id, arguments:args}];
const success = (id, args = {}) => ['tool.completed', {...start(id, args)[1], outcome:'success'}];
const interrupted = id => ['tool.failed', {...start(id)[1], outcome:'failed', reason:'interrupted'}];
const rejected = id => ['tool.rejected', {...start(id)[1], outcome:'denied', reason:'budget'}];
const finished = ['session.completed', {}];

function replay(records, {after = 0, until = 'session.completed'} = {}) {
  const frames = records.map(([type, payload], index) => {
    const sequence = after+index+1;
    const event = {session_id:sessionId, incident_id:incidentId, event_id:sessionId+'/'+sequence,
      sequence, type, payload};
    return 'id: '+sequence+'\ndata: '+JSON.stringify(event)+'\n\n';
  });
  return readSse(new Response(frames.join('')+': heartbeat\n\n'),
    {sessionId, after, until, validate:() => {}});
}

test('full replay pairs tool attempts by ID and closes interrupted calls', async () => {
  const result = await replay([
    ['tool.started', {tool:'sense'}],
    ['tool.completed', {tool:'sense'}],
    start('first'), start('second'),
    success('second'), interrupted('first'),
    rejected('third'), finished,
  ]);
  assert.equal(result.type, 'session.completed');
  assert.equal(result.sequence, 8);
});

test('full replay rejects an interrupted call without its start or terminal', async () => {
  await assert.rejects(replay([interrupted('missing-start'), finished]), /no tool.started/);
  await assert.rejects(replay([start('unclosed'), finished]), /left an open tool attempt/);
  await assert.rejects(replay([start('cancelled'), ['session.cancelled', {}]],
    {until:'session.cancelled'}), /left an open tool attempt/);
});

test('full replay rejects duplicate IDs, wrong attribution and inconsistent interruption outcomes', async () => {
  await assert.rejects(replay([start('duplicate'), success('duplicate'), success('duplicate'), finished]),
    /repeats a terminal event/);
  await assert.rejects(replay([start('duplicate'), success('duplicate'), rejected('duplicate'), finished]),
    /reused a tool call_id/);
  await assert.rejects(replay([start('mismatched', {reference:1}), success('mismatched'), finished]),
    /changed arguments/);
  const badTerminal = ['tool.completed', interrupted('wrong-kind')[1]];
  await assert.rejects(replay([start('wrong-kind'), badTerminal, finished]), /must close as tool.failed/);
});

test('a cursor-based read can retrieve the next terminal from an earlier attempt', async () => {
  const result = await replay([interrupted('previous')], {after:4, until:null});
  assert.equal(result.sequence, 5);
  assert.equal(result.payload.call_id, 'previous');
});
