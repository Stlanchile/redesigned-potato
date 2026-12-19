import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {copyFileSync, mkdirSync, readFileSync, realpathSync} from 'node:fs';
import {basename, join, resolve} from 'node:path';
import {promisify} from 'node:util';
import {examples} from './examples.mjs';
import {host} from './hosts.mjs';
import {command, read} from './package.mjs';
import {documents, hashFile, tarball, verify} from '../../scripts/sdk_verify.mjs';

export function guide(root) {
  for (const file of ['README.md', ...documents.map(name => 'docs/' + name)]) {
    const doc = readFileSync(join(root, file), 'utf8');
    for (const [, link] of doc.matchAll(/\]\(([^)]+)\)/g)) {
      const target = resolve(root, file, '..', link);
      assert(target.startsWith(root + '/') && realpathSync(target) === target, 'Broken offline link');
    }
    if (file === 'README.md' || file === 'docs/quickstart.md') {
      for (const line of ['node verify.mjs', 'npm init -y',
        'npm install --offline --ignore-scripts --no-audit --no-fund ./package/' + tarball,
        'node examples/doctor.mjs', 'node examples/doctor.mjs --summary --json',
        'node examples/dashboard.mjs', 'node examples/workbench.mjs --incident "$INCIDENT_ID"',
        'node examples/assistant.mjs "$SID"']) assert(doc.split('\n').includes(line), line);
    }
  }
}

// Start the synthetic service before timing the handoff. No consumer file is
// copied from the checkout. A successful health check alone cannot end the timer.
export async function consumeDelivery(archive, folder, expectedPackage) {
  const service = await host('mock', 'empty');
  try {
    mkdirSync(folder);
    const env = {PATH:process.env.PATH, HOME:join(folder, 'home'), npm_config_offline:'true',
      npm_config_update_notifier:'false', RW_SDK_URL:service.url, RW_SDK_AUTH:'local_trusted'};
    const name = basename(archive), root = join(folder, name.slice(0, -7));
    const phases = {};
    let previous = performance.now();
    const start = previous;
    function mark(phase) {
      const now = performance.now();
      phases[phase] = Math.round((now - previous) * 1000) / 1000;
      previous = now;
    }
    copyFileSync(archive, join(folder, name));
    copyFileSync(archive + '.sha256', join(folder, name + '.sha256'));
    command(folder, env, 'sha256sum', ['-c', name + '.sha256'], true);
    mark('receive');
    command(folder, env, 'tar', ['-xzf', name]);
    mark('extract');
    const output = command(root, env, process.execPath, ['verify.mjs'], true);
    assert.match(output, /校验通过/);
    const version = verify(root);
    assert.equal(version.sdk.sha256, expectedPackage);
    guide(root);
    mark('verify');
    command(root, env, 'npm', ['init', '-y'], true);
    command(root, env, 'npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund',
      './package/' + tarball], true);
    const installed = join(root, 'node_modules/@roadwatch/sdk');
    assert.equal(realpathSync(installed), installed);
    assert.equal(read(join(installed, 'package.json')).version, version.sdk.version);
    mark('install');
    const {stdout, stderr} = await promisify(execFile)(process.execPath,
      ['examples/doctor.mjs', '--summary', '--json'], {cwd:root, env, timeout:15000});
    const doctor = JSON.parse(stdout);
    assert.equal(stderr, '');
    assert.equal(doctor.exitCode, 0);
    assert.deepEqual(doctor.team, {sessions:0, pending:0});
    assert.equal(doctor.requests.at(-1).operationId, 'getAgentTeamStatus');
    assert.equal(doctor.requests.at(-1).status, 200);
    mark('doctor');
    const firstTeamMs = Math.ceil(previous - start);
    assert(firstTeamMs > 0 && firstTeamMs < 900000);
    const plain = await promisify(execFile)(process.execPath, ['examples/doctor.mjs'],
      {cwd:root, env, timeout:15000});
    assert.match(plain.stdout, /当前空场/);
    const sample = await examples(root, {archiveService:service});
    return {build:version.build, sha256:hashFile(archive), packageSha256:version.sdk.sha256,
      archiveBytes:readFileSync(archive).length, phases, firstTeamMs, doctor, sample, sharedSession:true};
  } finally { await service.close(); }
}
