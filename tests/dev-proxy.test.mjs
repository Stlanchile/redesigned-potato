import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer as httpServer} from 'node:http';
import {createRequire} from 'node:module';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const frontend = new URL('../frontend/', import.meta.url);
const {createServer} = await import(createRequire(new URL('package.json', frontend)).resolve('vite'));
const capabilitiesPath = '/api/runtime/capabilities';

test('the development proxy admits only a session backend and preserves the browser origin', async t => {
  let authMode = 'local_trusted';
  let redirect = false;
  const requests = [];
  const backend = httpServer((req, res) => {
    requests.push({method: req.method, path: req.url, headers: req.headers});
    if (req.url === capabilitiesPath) {
      if (redirect) return res.writeHead(302, {Location: '/unexpected'}).end();
      return res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({
        authentication: {mode: authMode},
      }));
    }
    if (req.url === '/auth/login?next=missions') return res.writeHead(303, {
      Location: '/index.html#tunnel',
      'Set-Cookie': 'rw_session=fixture; HttpOnly; SameSite=Strict; Path=/',
    }).end();
    if (req.url === '/api/ready') return res.writeHead(503, {'Cache-Control':'no-store'}).end();
    res.writeHead(404).end();
  });
  backend.listen(0, '127.0.0.1');
  await once(backend, 'listening');
  let vite;
  const previousTarget = process.env.ROADWATCH_SERVER_URL;
  t.after(async () => {
    if (previousTarget === undefined) delete process.env.ROADWATCH_SERVER_URL;
    else process.env.ROADWATCH_SERVER_URL = previousTarget;
    try {
      await vite?.close();
    } finally {
      await new Promise(resolve => backend.close(resolve));
    }
  });
  const start = () => createServer({root: fileURLToPath(frontend), mode: 'development',
    server: {port: 0}, logLevel: 'silent'});
  process.env.ROADWATCH_SERVER_URL = 'http://127.0.0.1:' + backend.address().port;
  for (const mode of ['local_trusted', 'token', undefined]) {
    authMode = mode;
    await assert.rejects(start, /using session authentication/);
  }
  authMode = 'session';
  redirect = true;
  await assert.rejects(start, /Cannot read development backend capabilities/);
  assert.deepEqual(requests.map(({method, path}) => [method, path]),
    Array.from({length: 4}, () => ['GET', capabilitiesPath]));

  redirect = false;
  vite = await start();
  await vite.listen();
  const origin = 'http://127.0.0.1:' + vite.httpServer.address().port;
  const path = '/auth/login?next=missions';
  const response = await fetch(origin + path, {method: 'POST', headers: {Origin: origin}, redirect: 'manual',
    body: new URLSearchParams({password: 'synthetic-only'})});
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/index.html#tunnel');
  assert.match(response.headers.get('set-cookie'), /^rw_session=fixture;/);
  const forwarded = requests.at(-1);
  assert.equal(forwarded.method, 'POST');
  assert.equal(forwarded.path, path);
  assert.equal(forwarded.headers.host, new URL(origin).host);
  assert.equal(forwarded.headers.origin, origin);
  const ready = await fetch(origin + '/api/ready', {headers:{Origin:origin, Cookie:'rw_session=fixture'}});
  assert.equal(ready.status, 503);
  assert.equal(ready.headers.get('cache-control'), 'no-store');
  assert.equal(requests.at(-1).headers.cookie, 'rw_session=fixture');
  assert.equal(requests.at(-1).headers.authorization, undefined);
});
