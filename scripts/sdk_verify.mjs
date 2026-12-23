// Copied as verify.mjs. This file must remain standalone, including before npm init.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {lstatSync, readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

export const tarball = 'roadwatch-sdk-0.10.8.tgz';
export const examples = ['assistant.mjs', 'connect.mjs', 'dashboard.mjs', 'diagnostics.mjs',
  'doctor.mjs', 'doctor-core.mjs', 'doctor-browser.mjs', 'operator.mjs', 'team.mts', 'workbench.mjs'];
export const documents = ['quickstart.md', 'compatibility.md', 'scenarios.md', 'troubleshooting.md'];
export const payload = ['README.md', 'verify.mjs', 'package/' + tarball,
  ...examples.map(name => 'examples/' + name), ...documents.map(name => 'docs/' + name)].sort();
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const hashFile = path => sha256(readFileSync(path));
export const sums = (root, paths) => paths.map(name => hashFile(join(root, name)) + '  ' + name + '\n').join('');
export const buildId = (root, base, source) =>
  sha256(JSON.stringify([base, source]) + '\n' + sums(root, payload)).slice(0, 16);

export function verify(root) {
  const expected = [...payload, 'version.json'].sort();
  const names = [];
  function walk(dir = '') {
    for (const entry of readdirSync(join(root, dir))) {
      const name = join(dir, entry);
      const file = lstatSync(join(root, name));
      assert(!file.isSymbolicLink(), '不接受符号链接');
      if (file.isDirectory()) {
        assert(['examples', 'docs', 'package'].includes(name), '交付目录含多余子目录');
        walk(name);
      } else {
        assert(file.isFile() && file.nlink === 1, '只接受独立普通文件');
        names.push(name);
      }
    }
  }
  walk();
  assert.deepEqual(names.sort(), [...expected, 'SHA256SUMS'].sort());
  assert.equal(readFileSync(join(root, 'SHA256SUMS'), 'utf8'), sums(root, expected));
  const version = JSON.parse(readFileSync(join(root, 'version.json')));
  assert.match(version.base, /^[0-9a-f]{64}$/);
  assert.match(version.source.revision, /^[0-9a-f]{64}$/);
  assert.match(version.source.sha256, /^[0-9a-f]{64}$/);
  assert.equal(typeof version.source.dirty, 'boolean');
  assert.equal(version.build, buildId(root, version.base, version.source));
  const file = join(root, 'package', tarball);
  assert.deepEqual(version.sdk, {version:'0.10.8', bytes:lstatSync(file).size, sha256:hashFile(file)});
  assert.deepEqual(version.compatibility, {app:'V0.11.1', http:'V0.11.1', sse:'v1', mapped:14, native:58, total:72});
  return version;
}

if (import.meta.main) {
  try {
    const version = verify(import.meta.dirname);
    console.log('校验通过，SDK 0.10.8，QoL 构建', version.build);
  } catch {
    console.error('校验失败。请在全新目录解压并重新核对外层摘要，暂勿安装。');
    process.exitCode = 1;
  }
}
