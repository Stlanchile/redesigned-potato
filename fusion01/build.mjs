// One explicit static allowlist. The original, self-contained offline document never loads the API client.
import {mkdir, readFile, realpath, rename, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {states, indicators, scenarios} from '../frontend/src/swarm/device/model.js';

export const output = resolve('data/development/fusion01-site');
const shared = ['dispatch', 'dispatch-forms', 'dispatch-ui', 'receipts', 'telemetry-labels',
  'telemetry-chart', 'telemetry-reviews', 'mission-observation', 'telemetry-center'];
const modules = ['app', 'api', 'ui', 'overview', 'telemetry', 'missions', 'report', 'emblem',
  'evidence', 'detection', 'risks', 'orders', 'order-evidence', 'resources', 'knowledge'];
const styles = ['scene', 'situation', 'inspection', 'desks', 'navigation'];
export const files = new Map([
  ['/index.html', 'text/html'], ['/offline.html', 'text/html'],
  ['/fusion/prototype.css', 'text/css'], ['/fusion/connected.css', 'text/css'],
  ['/fusion/order-stats.mjs', 'text/javascript'], ['/fusion/scene.js', 'text/javascript'], ['/fusion/cloud.xyzi', 'application/octet-stream'],
  ...[...modules, ...shared, 'vision', 'device-labels'].map(name => ['/fusion/' + name + '.mjs', 'text/javascript']),
]);
const read = path => readFile(new URL(path, import.meta.url));
const text = async path => (await read(path)).toString('utf8');
const concat = async paths => (await Promise.all(paths.map(text))).join('\n');
const asset = async (name, mime) => 'data:' + mime + ';base64,' + (await read('media/' + name)).toString('base64');

const head = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><link rel="icon" href="data:,">
<title>巡联智枢 AI · 隧道智能巡检中台</title>`;

async function pages() {
  const style = await concat(styles.map(name => 'prototype/' + name + '.css'));
  const scene = await concat(['prototype/icons.js', 'prototype/scene.js']);
  const vision = await read('prototype/vision.mjs');
  const stats = await text('prototype/order-stats.mjs');
  const cloud = await read('media/cloud.xyzi');
  const shell = await text('prototype/shell.html');
  const offline = await concat(['situation', 'inspection', 'desks'].map(k => 'prototype/offline-' + k + '.js'));
  const photos = {};
  for (const name of ['cabinet-before', 'cabinet-after', 'crack-before', 'crack-after', 'jikeng-smoke']) {
    photos[name] = await asset(name + '.jpg', 'image/jpeg');
  }
  const demo = {
    source:'<a class="rw-return" href="./index.html#inspection" aria-label="离线演示，返回操作席">返回后端</a>',
    video:`poster="${await asset('poster.webp','image/webp')}" src="${await asset('patrol.mp4','video/mp4')}"`,
    crack:`src="${await asset('crack.webp','image/webp')}"`,
  };
  const render = parts => shell.replace(/\{\{(\w+)\}\}/g, (_, slot) => parts[slot] ?? '');
  const offlinePage = `${head}
<meta http-equiv="Content-Security-Policy" content="connect-src https://overpass-api.de; img-src data: blob:; media-src data: blob:; frame-src blob:; form-action 'none'; base-uri 'none'">
<style>${style}</style></head><body data-mode="offline">
${render(demo)}
<script id="cloud-data" type="application/json">"${cloud.toString('base64')}"</script>
<script type="module">
${scene}
${vision}
${stats}
const suppliedPhotos=${JSON.stringify(photos)};
${offline}
document.getElementById('demo').textContent='离线演示';
if(location.protocol==='file:')document.querySelector('.rw-return').hidden=true;
</script></body></html>`;
  const index = `${head}
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; base-uri 'none'; object-src 'none'; frame-src 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; worker-src blob:">
<link rel="stylesheet" href="/fusion/prototype.css">
<link rel="stylesheet" href="/fusion/connected.css"></head><body data-mode="session" class="rw-blocked">
${render({})}
<script src="/fusion/scene.js"></script><script type="module" src="/fusion/app.mjs"></script>
</body></html>`;
  const result = new Map([['/index.html', index], ['/offline.html', offlinePage],
    ['/fusion/prototype.css', style], ['/fusion/connected.css', await read('web/connected.css')],
    ['/fusion/scene.js', scene], ['/fusion/cloud.xyzi', cloud], ['/fusion/vision.mjs', vision],
    ['/fusion/order-stats.mjs', stats],
    // Share the Swarm display vocabulary without shipping device commands.
    ['/fusion/device-labels.mjs', 'export default '+JSON.stringify({states, indicators, scenarios})+';']]);
  for (const name of [...modules, ...shared]) {
    const base = shared.includes(name) ? '../docs/external-dashboard/' : 'web/';
    const path = base + (name === 'telemetry-center' ? 'telemetry' : name) + '.mjs';
    result.set('/fusion/' + name + '.mjs', await read(path));
  }
  return result;
}

export async function build(directory = output) {
  const result = await pages();
  const root = resolve(directory);
  await mkdir(join(root, 'fusion'), {recursive:true});
  if (await realpath(join(root, 'fusion')) !== join(root, 'fusion')) throw Error('构建目录不能使用链接');
  for (const url of files.keys()) {
    const temp = join(root, '.' + randomUUID());
    await writeFile(temp, result.get(url), {flag:'wx'});
    await rename(temp, join(root, url));
  }
}

if (import.meta.main) {
  await build();
  console.log('巡联智枢 AI · 已构建会话与独立离线入口', output);
}
