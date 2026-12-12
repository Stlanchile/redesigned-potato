import assert from 'node:assert/strict';
import test from 'node:test';
import {subscribeLiveSession} from '../frontend/src/swarm/hooks/useLiveSession.js';

test('a failed snapshot closes the old stream before resuming at the last event', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const streams = [];
  const errors = [];
  let snapshots = 0;
  t.mock.method(globalThis, 'fetch', async (url, {headers, signal}) => {
    if (!url.endsWith('/stream')) {
      if (++snapshots === 2) return Response.json({error: 'offline'}, {status: 503});
      return Response.json({session_id: 'A'});
    }
    streams.push({cursor: headers['Last-Event-ID'], signal});
    return new Response(new ReadableStream({
      start(controller) {
        const event = {session_id: 'A', sequence: 7, type: 'approval.required'};
        controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'));
        signal.addEventListener('abort', () => controller.close(), {once: true});
      },
    }));
  });
  const stop = subscribeLiveSession('A', {
    setEvents() {}, setSession() {}, setError(error) { if (error) errors.push(error); },
  });
  t.after(stop);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors, ['offline']);
  assert.equal(streams[0].signal.aborted, true);
  t.mock.timers.tick(1800);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(streams.map(s => s.cursor), ['0', '7']);
  assert.equal(streams[1].signal.aborted, false);
  stop();
  assert.equal(streams[1].signal.aborted, true);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(1800);
  assert.equal(streams.length, 2);
});
