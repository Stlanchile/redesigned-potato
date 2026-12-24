import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {build, files} from '../docs/external-dashboard/build.mjs';
import {listen} from '../docs/external-dashboard/proxy.mjs';
import {readSse} from '../frontend/dev/interactions.mjs';

const capabilities = '/api/runtime/capabilities';
const address = server => 'http://127.0.0.1:' + server.address().port;

function cleanup(t, server) {
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
}

async function fixture(t, handle, auth = () => 'session') {
  const directory = await mkdtemp(join(tmpdir(), 'dashboard-'));
  t.after(() => rm(directory, {recursive:true, force:true}));
  await build(directory);
  const server = createServer((req, res) => {
    if (req.url === capabilities) {
      const mode = auth();
      if (mode === 'redirect') return res.writeHead(302, {Location:'/login'}).end();
      return res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify({authentication:{mode}}));
    }
    handle(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup(t, server);
  return async (backend = address(server)) => {
    const proxy = await listen({backend, port:0, directory});
    cleanup(t, proxy);
    return address(proxy);
  };
}

test('standalone rebuild cannot overwrite another file through a linked output', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'dashboard-build-'));
  t.after(() => rm(temp, {recursive:true, force:true}));
  const site = join(temp, 'site');
  const target = join(temp, 'original');
  await writeFile(target, 'untouched');
  await build(site);
  await rm(join(site, 'index.html'));
  await symlink(target, join(site, 'index.html'));
  await build(site);
  assert.equal(await readFile(target, 'utf8'), 'untouched');
  assert.equal(await readFile(join(site, 'index.html'), 'utf8'),
    await readFile(new URL('../docs/external-dashboard/index.html', import.meta.url), 'utf8'));
});

test('external proxy accepts only explicit loopback session targets without redirects', async t => {
  let mode;
  const start = await fixture(t, () => assert.fail('unexpected upstream path'), () => mode);
  for (mode of ['token', 'local_trusted', undefined, 'redirect']) await assert.rejects(start());
  mode = 'session';
  for (const bad of ['', 'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://127.0.0.1:8893/path',
    'http://127.0.0.1:80@example.invalid', 'http://example.invalid:80', 'https://127.0.0.1:8893']) {
    await assert.rejects(start(bad), /显式指定/);
  }
  const url = await start();
  for (const path of ['/', '/index.html?mission=123', ...files.keys()]) {
    const response = await fetch(url + path);
    assert.equal(response.status, 200);
    const file = path.startsWith('/dashboard-assets/') ? path.split('/').at(-1) : 'index.html';
    assert.equal(await response.text(), await readFile(new URL('../docs/external-dashboard/' + file, import.meta.url), 'utf8'));
  }
  for (const path of ['/assets/dispatch-studio.js', '/assets/demo-evidence/jikeng-smoke.jpg', '/.env',
    '/dashboard-assets/unknown.js', '/dashboard-assets/build.mjs', '/docs/', '/swarm-assets/d/secret.js', '/unknown']) {
    assert.equal((await fetch(url + path)).status, 404);
  }
});

test('example nginx static allowlist covers the same browser modules as the standalone build', async () => {
  const conf = await readFile(new URL('../docs/external-dashboard/nginx.conf',import.meta.url),'utf8');
  const pattern = new RegExp(conf.match(/location ~ (\^\/\(index[^\s]+) \{/)[1]);
  for (const path of files.keys()) assert(pattern.test(path),path);
  for (const path of ['/.env','/dashboard-assets/proxy.mjs','/dashboard-assets/telemetry-fake.mjs']) {
    assert(!pattern.test(path),path);
  }
});

test('external proxy preserves session, origin, status, trace, recovery and capture headers', async t => {
  const seen = [];
  const cookie = 'rw_session=synthetic; Max-Age=3600; HttpOnly; SameSite=Strict; Path=/; Secure';
  const id = 'a'.repeat(32);
  const start = await fixture(t, (req, res) => {
    seen.push({path:req.url, method:req.method, headers:req.headers});
    if (req.url === '/auth/login?next=missions') return res.writeHead(303, {
      'Set-Cookie':cookie, Location:'/index.html#tunnel', 'X-Request-ID':id, 'Cache-Control':'no-store',
    }).end();
    res.writeHead(503, {'X-Request-ID':id, 'X-RoadWatch-Error-Code':'STORAGE_BUSY',
      'X-RoadWatch-Recovery':'RETRY_LATER', 'Retry-After':'1', 'Content-Type':'application/json'}).end('{}');
  });
  const url = await start();
  const login = await fetch(url + '/auth/login?next=missions', {method:'POST', redirect:'manual',
    headers:{Origin:url}, body:new URLSearchParams({password:'synthetic'})});
  assert.equal(login.status, 303);
  assert.equal(login.headers.get('location'), '/index.html#tunnel');
  assert.equal(login.headers.get('x-request-id'), id);
  assert.equal(login.headers.get('set-cookie'), cookie);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].headers.host, new URL(url).host);
  assert.equal(seen[0].headers.origin, url);
  const capture = await fetch(url + '/api/robots/TRON1-01/capture', {method:'POST',
    headers:{Origin:'http://wrong.invalid', Cookie:'rw_session=synthetic', 'X-RoadWatch-Capture':'1'}});
  assert.equal(capture.status, 503);
  assert.equal(capture.headers.get('x-request-id'), id);
  assert.equal(capture.headers.get('x-roadwatch-error-code'), 'STORAGE_BUSY');
  assert.equal(capture.headers.get('x-roadwatch-recovery'), 'RETRY_LATER');
  assert.equal(capture.headers.get('retry-after'), '1');
  assert.equal(capture.headers.get('access-control-allow-origin'), null);
  assert.equal(seen[1].headers['x-roadwatch-capture'], '1');
  assert.equal(seen[1].headers.origin, 'http://wrong.invalid');
  assert.equal(seen[1].headers.cookie, 'rw_session=synthetic');
  assert.equal(seen[1].headers.authorization, undefined);
});

async function openStream(t, path, type) {
  let upstream;
  const start = await fixture(t, (req, res) => {
    assert.equal(req.url, path);
    assert.equal(req.headers['last-event-id'], '4');
    upstream = res;
    res.writeHead(200, {'Content-Type':type});
    res.flushHeaders();
  });
  const url = await start();
  const signal = AbortSignal.timeout(5000);
  const response = await fetch(url + path, {signal, headers:{'Last-Event-ID':'4'}});
  assert.equal(response.headers.get('content-type'), type);
  assert.equal(response.headers.get('x-accel-buffering'), 'no');
  assert.match(response.headers.get('cache-control'), /no-store/);
  return {upstream, response, closed:once(upstream, 'close', {signal})};
}

test('camera passes split headers, JPEG, heartbeat and PNG before EOF and closes upstream on cancel', async t => {
  const {upstream, response, closed} = await openStream(t, '/api/robots/TRON1-01/stream', 'application/octet-stream');
  const reader = response.body.getReader();
  // Wait for each fragment at the client before producing the next. Buffering would deadlock.
  async function fragment(data) {
    upstream.write(data);
    let bytes = Buffer.alloc(0);
    while (bytes.length < data.length) {
      const {value, done} = await reader.read();
      assert(!done);
      bytes = Buffer.concat([bytes, value]);
    }
    assert.deepEqual(bytes, data);
  }
  const jpeg = await readFile(new URL('../assets/demo-evidence/cabinet-after.jpg', import.meta.url));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  function header(kind, image) {
    const bytes = Buffer.alloc(5, kind);
    bytes.writeUInt32BE(image.length, 1);
    return bytes;
  }
  const first = header(1, jpeg);
  await fragment(first.subarray(0, 2));
  await fragment(Buffer.concat([first.subarray(2), jpeg.subarray(0, 33)]));
  await fragment(Buffer.concat([jpeg.subarray(33), Buffer.alloc(5), header(2, png), png.subarray(0, 2)]));
  await fragment(png.subarray(2));
  assert(!upstream.writableEnded);
  await reader.cancel();
  await closed;
});

test('SSE v1 first event and comment arrive with the upstream open, cancellation propagates', async t => {
  const sessionId = 'SWARM-' + 'a'.repeat(32);
  const {upstream, response, closed} = await openStream(t, '/api/swarm/sessions/' + sessionId + '/stream?after=2',
    'text/event-stream; charset=utf-8');
  const event = {session_id:sessionId, incident_id:'EVT-API-000000000001', event_id:sessionId+'/5',
    type:'session.completed', sequence:5, payload:{}};
  upstream.write('id: 5\ndata: ' + JSON.stringify(event) + '\n\n: heartbeat\n\n');
  const first = await readSse(response, {sessionId, after:4, until:event.type, validate:value => assert.deepEqual(value,event)});
  assert.deepEqual(first, event);
  assert(!upstream.writableEnded);
  await closed;
});
