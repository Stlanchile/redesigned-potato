// Local-only delivery. sdk_check passes its own tested tarball to deliver().
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {consumeDelivery} from '../tests/sdk/delivery.mjs';
import {install, pack, save} from '../tests/sdk/package.mjs';
import {buildId, documents, examples, hashFile, payload, sums, tarball, verify} from './sdk_verify.mjs';

const git = (...args) => execFileSync('git', args, {encoding:'utf8', maxBuffer:16 * 1024 * 1024}).trimEnd();
const inside = (path, root) => path === root || path.startsWith(root + '/');

export function destination(input) {
  assert(input && !input.split('/').includes('..'), '请指定全新私有输出目录');
  const output = resolve(input);
  assert(output !== '/' && realpathSync(dirname(output)) === dirname(output), '输出路径不得经过符号链接');
  assert(!lstatSync(output, {throwIfNoEntry:false}), '目标已存在，请选择新目录');
  for (const item of git('worktree', 'list', '--porcelain', '-z').split('\0')) {
    if (item.startsWith('worktree ')) assert(!inside(output, item.slice(9)), '交付物必须放在工作树外');
  }
  for (let path = dirname(output); path !== '/'; path = dirname(path)) {
    assert(!lstatSync(join(path, '.git'), {throwIfNoEntry:false}), '交付物必须放在仓库外');
  }
  return output;
}

function provenance() {
  const revision = git('rev-parse', 'HEAD');
  const base = process.env.BASE || revision;
  assert.match(base, /^[0-9a-f]{64}$/);
  git('merge-base', '--is-ancestor', base, revision);
  const hash = createHash('sha256');
  const inputs = git('ls-files', '--cached', '--others', '--exclude-standard', '-z', '--',
    'packages/roadwatch-sdk', 'contracts/openapi.json', 'docs/sdk*', 'scripts/sdk*');
  for (const path of inputs.split('\0').filter(Boolean).sort()) {
    if (!lstatSync(path, {throwIfNoEntry:false})) continue;
    assert.equal(realpathSync(path), resolve(path));
    hash.update(path + '\0' + hashFile(path) + '\n');
  }
  return {base, source:{revision, dirty:Boolean(git('status', '--porcelain')), sha256:hash.digest('hex')}};
}

function assemble(stage, artifact) {
  const root = join(stage, 'contents');
  mkdirSync(root);
  for (const dir of ['docs', 'package', 'examples']) mkdirSync(join(root, dir));
  const copy = (path, name) => {
    assert.equal(realpathSync(path), resolve(path));
    copyFileSync(path, join(root, name));
  };
  assert.equal(hashFile(artifact.tarball), artifact.sha256);
  copy(artifact.tarball, 'package/' + tarball);
  copy('scripts/sdk_verify.mjs', 'verify.mjs');
  const guide = name => {
    const file = 'docs/sdk-' + name;
    assert.equal(realpathSync(file), resolve(file));
    return readFileSync(file, 'utf8');
  };
  writeFileSync(join(root, 'README.md'), guide('delivery.md')
    .replaceAll('](sdk-examples/', '](examples/').replaceAll('](sdk-', '](docs/'));
  for (const name of examples) copy('docs/sdk-examples/' + name, 'examples/' + name);
  for (const name of documents) {
    if (name === 'quickstart.md') continue;
    writeFileSync(join(root, 'docs', name), guide(name).replaceAll('](sdk-', ']('));
  }
  const quickstart = guide('quickstart.md')
    .replaceAll('](sdk-examples/', '](../examples/').replaceAll('](sdk-', '](');
  writeFileSync(join(root, 'docs/quickstart.md'), quickstart);
  const {base, source} = provenance();
  const build = buildId(root, base, source);
  save(join(root, 'version.json'), {base, source, build,
    sdk:{version:'0.10.8', sha256:artifact.sha256, bytes:artifact.bytes},
    compatibility:{app:'V0.11.2', http:'V0.11.2', sse:'v1', mapped:14, native:62, total:76}});
  writeFileSync(join(root, 'SHA256SUMS'), sums(root, [...payload, 'version.json'].sort()));
  verify(root);
  const name = 'roadwatch-sdk-0.10.8-qol-' + build;
  renameSync(root, join(stage, name));
  const archive = name + '.tar.gz';
  execFileSync('tar', ['--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner',
    '--mode=u+rwX,go-rwx', '-czf', archive, name], {cwd:stage});
  writeFileSync(join(stage, archive + '.sha256'), sums(stage, [archive]));
  return {name, archive};
}

export async function deliver(input, candidate) {
  const output = destination(input);
  const stage = mkdtempSync(join(dirname(output), '.roadwatch-sdk-'));
  try {
    if (!candidate) {
      const env = {PATH:process.env.PATH, HOME:join(stage, 'home'), RW_CHECK_DIR:stage,
        npm_config_offline:'true', npm_config_update_notifier:'false'};
      candidate = pack(stage, env);
      install(join(stage, 'consumer'), env, candidate);
    }
    const {name, archive} = assemble(stage, candidate);
    const result = await consumeDelivery(join(stage, archive), join(stage, 'offline'), candidate.sha256);
    // Exclusive mkdir prevents even an empty, concurrently created target from
    // being replaced. Publish the detached checksum last, after consumption.
    mkdirSync(output, {mode:0o700});
    try {
      for (const entry of [name, archive, archive + '.sha256']) {
        renameSync(join(stage, entry), join(output, entry));
      }
    } catch (error) {
      rmSync(output, {force:true, recursive:true});
      throw error;
    }
    return result;
  } finally { rmSync(stage, {force:true, recursive:true}); }
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    assert(args.length === 2 && args[0] === '--output', '用法 node scripts/sdk_delivery.mjs --output 新目录');
    const result = await deliver(args[1]);
    console.log('已通过离线消费校验，构建', result.build, '归档 SHA-256', result.sha256);
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error('未生成交付包。请检查新目录、工作树依赖和校验结果。', error.code ?? '');
    process.exitCode = 1;
  }
}
