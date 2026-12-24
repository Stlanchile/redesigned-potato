// QoL evidence remains separate from the fixed 30-file npm package, original
// three-entry journey and exact HTTP coverage.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, statSync, symlinkSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {deliver, destination} from '../../scripts/sdk_delivery.mjs';
import {hashFile, payload, verify} from '../../scripts/sdk_verify.mjs';
import {verifyDiagnostics} from './diagnostic-check.mjs';
import {languageService} from './ide.mjs';
import {verifyManual} from './manual-check.mjs';
import {command, read, save} from './package.mjs';
import {verifyScenarios} from './scenarios.mjs';

function documents() {
  const files = ['README.md', 'docs/development.md', 'docs/deployment.md', 'docs/api-integration.md',
    'docs/sdk-quickstart.md', 'docs/sdk-delivery.md', 'docs/sdk-compatibility.md', 'packages/roadwatch-sdk/README.md'];
  for (const path of files) {
    const text = readFileSync(path, 'utf8');
    for (const keyword of ['V0.11.2', '0.10.8', 'HTTP V0.11.2', 'SSE v1', 'session', 'local_trusted', 'token']) {
      assert(text.includes(keyword), path + ' missing ' + keyword);
    }
  }
  const doc = readFileSync('docs/sdk-quickstart.md', 'utf8');
  const parts = doc.split('### 仍沿用原 HTTP 的 62 项');
  const rows = parts.map(part => [...part.matchAll(/\x60(\w+)\x60 \| \x60(GET|POST|PATCH) (\/[^\x60]+)\x60/g)]
    .map(([, operationId, method, path]) => ({operationId, method, path})));
  assert.deepEqual(rows.map(group => group.length), [14, 62]);
  const byId = (a, b) => a.operationId.localeCompare(b.operationId);
  const expected = read('contracts/coverage.json').map(({operationId, method, path}) => ({operationId, method, path}));
  assert.deepEqual(rows.flat().sort(byId), expected.sort(byId));
  return {guides:files.length, mapped:rows[0].map(row => row.operationId), original:rows[1].length};
}

async function guards(folder, artifact, output, delivery) {
  const name = 'roadwatch-sdk-0.10.8-qol-' + delivery.build;
  const root = join(output, name);
  assert.equal(statSync(output).mode & 0o777, 0o700);
  assert.equal(verify(root).sdk.sha256, artifact.sha256);
  const scratch = mkdtempSync(join(folder, 'delivery-negative-'));
  try {
    const copy = join(scratch, 'copy');
    const copied = () => cpSync(root, copy, {recursive:true});
    const rejected = () => {
      const result = spawnSync(process.execPath, ['verify.mjs'], {cwd:copy, encoding:'utf8', timeout:5000});
      assert.equal(result.status, 1);
      assert.match(result.stderr, /校验失败/);
      rmSync(copy, {recursive:true});
    };
    copied();
    appendFileSync(join(copy, 'examples/doctor.mjs'), '\n// changed\n');
    rejected();
    copied();
    unlinkSync(join(copy, 'examples/diagnostics.mjs'));
    rejected();
    copied();
    appendFileSync(join(copy, 'internal.log'), 'private');
    rejected();
    const link = join(scratch, 'unsafe');
    symlinkSync(output, link);
    assert.throws(() => destination(join(link, 'nested')));
    assert.throws(() => destination(join(process.cwd(), 'delivery')));
    assert.throws(() => destination(scratch + '/../unsafe'));
    await assert.rejects(deliver(output, artifact), /目标已存在/);
    assert.equal(hashFile(join(output, name + '.tar.gz')), delivery.sha256);
    assert.equal(verify(root).build, delivery.build);
    await assert.rejects(deliver(join(scratch, 'bad'), {...artifact, bytes:artifact.bytes + 1}));
    assert.deepEqual(readdirSync(scratch), ['unsafe']);
    return ['tamper', 'missing', 'extra', 'symlink', 'inside', 'traversal', 'existing', 'cleanup'];
  } finally { rmSync(scratch, {force:true, recursive:true}); }
}

export async function verifyQol(directory, consumer, artifact, providers, mode, env) {
  const folder = join(directory, 'qol');
  mkdirSync(folder, {mode:0o700});
  const sdk = await import(pathToFileURL(join(consumer, 'examples/connect.mjs')));
  const {createRoadWatch} = await sdk.loadNode();
  const result = {mode, sha256:artifact.sha256, files:payload.length + 2, completed:[]};
  function record(name, proof) {
    save(join(folder, name + '.json'), proof);
    result[name] = proof;
    result.completed.push(name);
    console.log('QoL passed', name);
  }
  record('documents', documents());
  record('ide', languageService(consumer));
  record('diagnostics', await verifyDiagnostics(consumer, createRoadWatch));
  record('manual', await verifyManual(consumer));
  for (const provider of providers) {
    record(provider, await verifyScenarios(createRoadWatch, provider));
    record(provider + '-session', read(join(directory, 'browser', provider + '-doctor.json')));
  }
  command(process.cwd(), {...env, RW_CHECK_DIR:folder, PYTHON:env.PYTHON || 'python3'},
    'scripts/test-electron.sh', ['sdk-launcher', mode]);
  record('launch', read(join(folder, 'launcher.json')));
  const output = join(directory, 'delivery');
  const delivery = await deliver(output, artifact);
  record('delivery', delivery);
  record('guards', await guards(folder, artifact, output, delivery));
  save(join(directory, 'qol.json'), result);
}
