import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {prepare, scenarios} from '../tests/sdk/manual.mjs';
import {verifyScenarios} from '../tests/sdk/scenarios.mjs';

const stop = new AbortController();
process.once('SIGINT', () => stop.abort(130));
process.once('SIGTERM', () => stop.abort(143));

async function main([command, id, flag, variant, ...extra]) {
  if (command === 'list' && !id) {
    for (const [name, label] of Object.entries(scenarios)) console.log(name, label);
    console.log('run S06 --case race 或 run S07 --case pending。详见 docs/sdk-scenarios.md。');
    return;
  }
  const manual = command === 'run' && Object.hasOwn(scenarios, id) &&
    (flag === undefined || flag === '--case' &&
      (id === 'S06' && variant === 'race' || id === 'S07' && variant === 'pending'));
  if (extra.length || !manual && !(command === 'verify' && id === '--all' && !flag)) {
    console.error('请使用 list、run S01 至 S07 或 verify --all。仅 S06 支持 --case race，S07 支持 --case pending。');
    process.exitCode = 2;
    return;
  }
  if (!existsSync('packages/roadwatch-sdk/dist/node.js')) {
    execFileSync('npm', ['--prefix', 'packages/roadwatch-sdk', 'run', 'build'], {stdio:'inherit',
      env:{PATH:process.env.PATH, HOME:process.env.HOME, npm_config_offline:'true'}});
  }
  const {createRoadWatch} = await import('../packages/roadwatch-sdk/dist/node.js');
  if (!manual) {
    for (const provider of ['mock', 'python']) {
      const results = await verifyScenarios(createRoadWatch, provider, stop.signal);
      for (const [name, proof] of Object.entries(results)) console.log(provider, name, '通过', JSON.stringify(proof));
    }
    return;
  }
  const service = await prepare(createRoadWatch, id, variant);
  try {
    stop.signal.throwIfAborted();
    console.log(id, scenarios[id], variant ?? '');
    console.log('export RW_SDK_URL=' + service.url);
    console.log('export RW_SDK_AUTH=local_trusted\nunset RW_SDK_TOKEN');
    if (service.incident) console.log('export INCIDENT_ID=' + service.incident);
    if (service.sid) console.log('export SID=' + service.sid);
    if (service.offline) console.log('无监听对照', service.offline);
    if (id === 'S02') console.log('回放', service.url + '/swarm.html?mode=replay');
    console.log(service.sid ? 'node examples/workbench.mjs --sid "$SID"' : 'node examples/doctor.mjs --summary');
    console.log('场景可用 · 本机 Node Mock · 仅合成数据 · 按 Ctrl+C 退出');
    await new Promise(resolve => stop.signal.addEventListener('abort', resolve, {once:true}));
  } finally {
    await service.close();
    console.log('本次场景已关闭。');
  }
}

try { await main(process.argv.slice(2)); }
catch (error) {
  if (!stop.signal.aborted) {
    console.error('场景未完成，请核对参数、锁定依赖和本机回环权限。', error.code ?? '');
    process.exitCode = 1;
  }
}
if (stop.signal.aborted) process.exitCode = stop.signal.reason;
