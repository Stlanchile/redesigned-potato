import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, join } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const badge = '<div id="rw-simulation" style="position:fixed;bottom:4px;right:6px;z-index:2147483647;pointer-events:none;background:#153343;color:white;font:12px sans-serif;padding:4px 8px;border-radius:6px">模拟数据 · MOCK</div>';
export const label = html => html.replace('</body>', badge + '</body>');

export function development(mockMode) {
  return {
    name: 'roadwatch-development',
    apply: 'serve',
    transformIndexHtml(html) { return mockMode ? label(html) : html; },
    async configureServer(server) {
      const api = mockMode && (await import(new URL('./mock.mjs', import.meta.url))).createMock({
        requireSession: mockMode === 'mock-session',
        failFirstSession: mockMode === 'mock-retry',
      });
      const assets = new Map();
      for (const dir of ['assets', 'assets/demo-evidence']) {
        for (const file of await readdir(join(root, dir))) {
          if (dir === 'assets' ? /^(mission-player|dispatch-studio|patrol-photos|patrol-film|robot-camera|inspection-evidence|knowledge-rag|inspection-missions|swarm|swarm-replay)\.(css|js)$/.test(file)
            : /^(construction-views\.png|[\w-]+\.jpg)$/.test(file)) {
            assets.set('/' + dir + '/' + file, join(root, dir, file));
          }
        }
      }
      assets.set('/assets/demo-evidence/spatial-grate.jpg', join(root, 'roadwatch_evaluation/fixtures/grate.jpg'));
      server.middlewares.use((req, res, next) => {
        const path = req.url.split('?')[0];
        if (/^\/(api|auth)(\/|$)/.test(path)) {
          if (!api) return next();
          return api(req, res, error => error ? next(error) : res.writeHead(404).end());
        }
        const dashboard = path === '/' || path === '/index.html';
        if (!dashboard && !assets.has(path)) {
          if (path.startsWith('/assets/')) return res.writeHead(404).end();
          return next();
        }
        const file = dashboard ? join(root, 'index.html') : assets.get(path);
        const type = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css',
          '.jpg':'image/jpeg', '.png':'image/png'}[extname(file)];
        readFile(file).then(bytes => {
          res.writeHead(200, {'Content-Type':type, 'Cache-Control':'no-store'});
          res.end(mockMode && dashboard ? label(bytes.toString()) : bytes);
        }).catch(next);
      });
    },
  };
}
