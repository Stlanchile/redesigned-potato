// Loopback only. The external example's ordinary proxy can serve the built
// workspace here without granting it access to Vite, /src or the old dashboard.
import {once} from 'node:events';
import {readFile, readdir, realpath} from 'node:fs/promises';
import {createServer} from 'node:http';
import {extname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createMock} from './mock.mjs';
import {label} from './site.mjs';

const root = fileURLToPath(new URL('../../',import.meta.url));
const types = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.jpg':'image/jpeg'};

export async function listenMock(port = 0) {
  const mock = createMock({requireSession:true});
  const files = new Map();
  async function add(url, location) {
    const path = join(root,location);
    if (await realpath(path) !== path) throw Error('请使用本地常规文件。');
    const bytes = await readFile(path);
    files.set(url,{type:types[extname(url)], body:url === '/swarm.html' ? label(bytes.toString()) : bytes});
  }
  await add('/swarm.html','frontend/dist/swarm.html');
  for (const name of await readdir(join(root,'frontend/dist/swarm-assets'))) {
    if (/^[\w-]+\.(js|css)$/.test(name)) await add('/swarm-assets/'+name,'frontend/dist/swarm-assets/'+name);
  }
  for (const name of ['swarm-replay.js','robot-camera.js','inspection-evidence.js','inspection-evidence.css',
    'demo-evidence/cabinet-before.jpg','demo-evidence/cabinet-after.jpg','demo-evidence/patrol-jk-launch.jpg']) {
    await add('/assets/'+name,'assets/'+name);
  }
  await add('/assets/demo-evidence/spatial-grate.jpg','roadwatch_evaluation/fixtures/grate.jpg');
  const server = createServer((req,res) => mock(req,res,() => {
    const file = files.get(req.url.split('?')[0]);
    if (!file || !['GET','HEAD'].includes(req.method)) return res.writeHead(404).end();
    res.writeHead(200,{'Content-Type':file.type,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});
    res.end(file.body);
  }));
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  return server;
}

if (import.meta.main) {
  await listenMock(8895);
  console.log('Node Mock · http://127.0.0.1:8895 · 重启后清空模拟数据');
}
