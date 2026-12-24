// This directory is self-contained. No Vite, package install or dashboard source is required.
import {copyFile, mkdir, mkdtemp, realpath, rename, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';

export const output = resolve('data/development/dashboard');
export const files = new Map([
  ['/index.html', 'text/html'],
  ['/dashboard-assets/app.mjs', 'text/javascript'],
  ['/dashboard-assets/telemetry.mjs', 'text/javascript'],
  ['/dashboard-assets/telemetry-labels.mjs', 'text/javascript'],
  ['/dashboard-assets/telemetry-chart.mjs', 'text/javascript'],
  ['/dashboard-assets/telemetry-reviews.mjs', 'text/javascript'],
  ['/dashboard-assets/mission-observation.mjs', 'text/javascript'],
  ['/dashboard-assets/dispatch.mjs', 'text/javascript'],
  ['/dashboard-assets/dispatch-ui.mjs', 'text/javascript'],
  ['/dashboard-assets/dispatch-forms.mjs', 'text/javascript'],
  ['/dashboard-assets/receipts.mjs', 'text/javascript'],
  ['/dashboard-assets/app.css', 'text/css'],
]);

export async function build(directory = output) {
  const root = resolve(directory);
  await mkdir(join(root, 'dashboard-assets'), {recursive: true});
  if (await realpath(join(root, 'dashboard-assets')) !== join(root, 'dashboard-assets')) {
    throw Error('请使用独立的本地构建目录。');
  }
  // Replace individual directory entries without writing through an old link.
  const stage = await mkdtemp(join(root, '.build-'));
  try {
    for (const url of files.keys()) {
      const name = url.slice(url.lastIndexOf('/') + 1);
      const file = join(stage, name);
      await copyFile(new URL(name, import.meta.url), file);
      await rename(file, join(root, url));
    }
  } finally {
    await rm(stage, {recursive: true, force: true});
  }
}

if (import.meta.main) {
  await build();
  console.log('已生成独立看板', output);
}
