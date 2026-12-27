// Local integration example only. Never derive the upstream or a file path from a request.
import {once} from 'node:events';
import {readFile, realpath} from 'node:fs/promises';
import {createServer, request} from 'node:http';
import {join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {files, output} from './build.mjs';

const host = '127.0.0.1';
const shared = new Set([
  '/swarm.html', '/assets/swarm.js', '/assets/swarm.css', '/assets/swarm-replay.js',
  '/assets/robot-camera.js', '/assets/robot-camera.css',
  '/assets/inspection-evidence.js', '/assets/inspection-evidence.css',
  '/assets/demo-evidence/cabinet-before.jpg', '/assets/demo-evidence/cabinet-after.jpg',
  '/assets/demo-evidence/patrol-jk-launch.jpg', '/assets/demo-evidence/spatial-grate.jpg',
]);

async function sessionPort(backend) {
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(backend);
  if (!match || Number(match[1]) > 65535) throw Error('请显式指定 http://127.0.0.1:端口 的后端。');
  const response = await fetch(backend + '/api/runtime/capabilities', {
    redirect: 'error', signal: AbortSignal.timeout(3000),
  });
  if (response.status !== 200 || !/^application\/json\b/i.test(response.headers.get('content-type')) ||
      (await response.json()).authentication?.mode !== 'session') {
    throw Error('后端必须启用 session。');
  }
  return Number(match[1]);
}

function end(res, status) {
  res.writeHead(status, {'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8'});
  res.end(String(status));
}

function forwarded(headers) {
  const copy = {...headers};
  for (const key of ['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization',
    'proxy-authenticate', 'te', 'trailer', 'transfer-encoding', 'upgrade']) delete copy[key];
  return copy;
}

function forward(req, res, port) {
  const upstream = request({hostname: host, port, path: req.url, method: req.method,
    headers: forwarded(req.headers), agent: false});
  function failed() {
    if (res.destroyed) return;
    if (res.headersSent) res.destroy();
    else end(res, 502);
  }
  req.on('error', () => upstream.destroy());
  res.on('close', () => upstream.destroy());
  upstream.on('error', failed);
  upstream.setTimeout(90000, () => upstream.destroy(Error('timeout')));
  upstream.on('response', reply => {
    const headers = forwarded(reply.headers);
    if (/^(text\/event-stream|application\/octet-stream)\b/i.test(headers['content-type'])) {
      headers['cache-control'] = 'no-store, no-transform';
      headers['x-accel-buffering'] = 'no';
    }
    reply.on('error', failed);
    res.writeHead(reply.statusCode, headers);
    res.flushHeaders();
    reply.pipe(res);
  });
  req.pipe(upstream);
}

export async function listen({backend, port = 5193, directory = output, assets = files}) {
  const target = await sessionPort(backend);
  const pages = new Map();
  for (const [url, mime] of assets) {
    const file = join(resolve(directory), url);
    if (await realpath(file) !== file) throw Error('示例文件不能是链接。');
    pages.set(url, {mime, body: await readFile(file)});
  }
  const server = createServer((req, res) => {
    if (req.headers.host !== host + ':' + server.address().port || req.headersDistinct.host.length !== 1 ||
        req.headersDistinct.origin?.length > 1) return end(res, 400);
    const path = req.url.split('?', 1)[0];
    if (/^\/(?:api|auth)(?:\/|$)/.test(path) || shared.has(path) ||
        /^\/swarm-assets\/[A-Za-z0-9_-]+\.(?:js|css)$/.test(path)) {
      return forward(req, res, target);
    }
    const page = pages.get(path === '/' ? '/index.html' : path);
    if (!page) return end(res, 404);
    if (req.method !== 'GET' && req.method !== 'HEAD') return end(res, 405);
    res.writeHead(200, {'Content-Type': page.mime + '; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Content-Length': page.body.length});
    res.end(page.body);
  });
  server.listen(port, host);
  await once(server, 'listening');
  return server;
}

if (import.meta.main) {
  try {
    const {values} = parseArgs({options: {
      backend: {type: 'string'}, port: {type: 'string', default: '5193'}, 'check-session': {type: 'boolean'},
    }});
    if (!/^[1-9]\d{0,4}$/.test(values.port) || Number(values.port) > 65535) throw Error();
    if (values['check-session']) {
      await sessionPort(values.backend);
      console.log('已确认回环后端使用 session。');
    } else {
      const server = await listen({backend: values.backend, port: Number(values.port)});
      console.log('浏览器入口 http://127.0.0.1:' + server.address().port + '/');
      for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
        server.close();
        server.closeAllConnections();
      });
    }
  } catch (error) {
    console.error(error.code === 'EADDRINUSE' ? '前端端口已占用，请修改 --port。' :
      '启动失败。请先构建示例，并核对 --port 和 --backend http://127.0.0.1:端口 的 session 后端。');
    process.exitCode = 1;
  }
}
