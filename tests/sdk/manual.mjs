// The manual scenarios expose a direct loopback Mock to any authorized local
// client. Faults are selected at fixture creation, never by a production route.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {diagnose} from '../../docs/sdk-examples/doctor-core.mjs';
import {fixtures} from './fixtures.mjs';
import {host} from './hosts.mjs';

export const scenarios = {
  S01:'正常空场，预期四角色、零会话、零待办',
  S02:'Live 关闭，查看 LIVE_DISABLED 和回放',
  S03:'对比无监听与 503 CHECK_FAILED',
  S04:'公开读取成功，受保护读取 403 后停止',
  S05:'等订阅 open 后翻页并确认 request_review，观察断流续传',
  S06:'两席先 inspect，依次确认 request_review，观察过期或竞争',
  S07:'确认 request_review 后先 check，核对截断的 202',
};

export async function unusedURL(requested = 0) {
  const server = createServer().listen(requested, '127.0.0.1');
  await once(server, 'listening');
  const {port} = server.address();
  await new Promise(resolve => server.close(resolve));
  return 'http://127.0.0.1:' + port;
}

const replayFiles = new Map([
  ['/swarm.html?mode=replay', 'text/html'], ['/assets/swarm.css', 'text/css'],
  ['/assets/swarm.js', 'text/javascript'], ['/assets/swarm-replay.js', 'text/javascript'],
  ['/assets/demo-evidence/cabinet-before.jpg', 'image/jpeg'],
  ['/assets/demo-evidence/cabinet-after.jpg', 'image/jpeg'],
]);

// Only the first stream is cut. A pending check still gets a real SSE
// handshake, but no event proving that the action was registered.
function controls(id, variant) {
  let interrupted = false, lost = false, held;
  return (req, res, proceed) => {
    const url = req.url;
    if (id === 'S02' && req.method === 'GET' && replayFiles.has(url)) {
      res.writeHead(200, {'Content-Type':replayFiles.get(url)});
      return res.end(readFileSync('.' + url.split('?')[0]));
    }
    if (id === 'S04') req.headers.origin = 'http://127.0.0.1:1';
    if (url.includes('/stream?after=')) {
      const write = res.write.bind(res);
      if (id === 'S05' && !interrupted) {
        interrupted = true;
        let done = false;
        res.write = chunk => {
          if (done) return false;
          if (String(chunk).startsWith('id: ')) {
            done = true;
            queueMicrotask(() => res.end());
          }
          return write(chunk);
        };
      }
      if (lost && variant === 'pending') {
        res.write = () => true;
        queueMicrotask(() => res.end());
      }
    }
    if (req.method === 'POST' && url.endsWith('/actions')) {
      if (id === 'S06' && variant === 'race') {
        if (!held) {
          // Both participants must actually confirm. Never submit for the
          // second seat when its operator does not arrive.
          const release = () => {
            if (held !== release) return;
            clearTimeout(timer);
            held = undefined;
            if (!res.destroyed) proceed();
          };
          const timer = setTimeout(() => { if (held === release) held = undefined; res.destroy(); }, 4000);
          held = release;
          res.once('close', () => { clearTimeout(timer); if (held === release) held = undefined; });
          return;
        }
        res.once('finish', held);
      }
      if (id === 'S07' && !lost) {
        const end = res.end.bind(res);
        res.shouldKeepAlive = false;
        res.end = body => {
          if (res.statusCode !== 202) return end(body);
          // The Mock already committed the action and declared the full length.
          lost = true;
          res.write(body.slice(0, 1));
          res.socket.end();
          return res;
        };
      }
    }
    return proceed();
  };
}

export async function prepare(createRoadWatch, id, variant) {
  assert(Object.hasOwn(scenarios, id));
  assert(variant === undefined || id === 'S06' && variant === 'race' || id === 'S07' && variant === 'pending');
  const service = await host('mock', ({S02:'disabled', S03:'outage'})[id] ?? 'empty',
    {intercept:controls(id, variant)});
  const options = {auth:'local_trusted', baseURL:service.url};
  let rw;
  try {
    const report = await diagnose({load:() => ({createRoadWatch}), options:() => options});
    assert.equal(report.exitCode, ({S02:2, S03:1, S04:3})[id] ?? 0);
    assert.equal(report.deployment.auth, 'local_trusted');
    if (id === 'S04') {
      assert.deepEqual(report.requests.map(row => row.status), [200, 200, 403]);
      assert.equal(report.requests[2].code, 'ORIGIN_REJECTED');
    } else if (id === 'S02') {
      assert.equal(report.checks[5].reason, 'LIVE_DISABLED');
      for (const path of replayFiles.keys()) {
        const response = await fetch(service.url + path, {signal:AbortSignal.timeout(3000)});
        assert(response.ok && (await response.arrayBuffer()).byteLength);
      }
    } else if (id === 'S03') {
      assert.equal(report.checks[5].reason, 'CHECK_FAILED');
      service.offline = await unusedURL();
      const offline = await diagnose({load:() => ({createRoadWatch}),
        options:() => ({...options, baseURL:service.offline})});
      assert.equal(offline.exitCode, 1);
      assert.deepEqual(offline.requests.map(row => row.kind), ['network']);
    } else {
      assert.deepEqual(report.team, {sessions:0, pending:0});
      const seed = await fixtures(service.url, {Origin:service.url}).seed();
      service.incident = seed.incident;
      if (id !== 'S01') {
        rw = createRoadWatch(options);
        service.sid = (await rw.swarm.start({incidentId:seed.incident})).session_id;
        const decision = await rw.actions.inspect(service.sid);
        assert(decision.pending_action.actions.includes('request_review'));
        assert.equal(decision.incident_id, service.incident);
      }
    }
    return service;
  } catch (error) {
    await service.close();
    throw error;
  } finally { rw?.close(); }
}
