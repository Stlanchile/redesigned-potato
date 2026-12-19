import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {cli, local} from './cli.mjs';
import {operator} from '../../docs/sdk-examples/operator.mjs';

async function withScenario(name, variant, fn) {
  const server = cli(process.cwd(), ['scripts/sdk_scenarios.mjs', 'run', name, ...(variant ? ['--case', variant] : [])]);
  const seats = [];
  try {
    const lines = await server.wait('场景可用');
    const url = lines.match(/export RW_SDK_URL=(http:\/\/127\.0\.0\.1:\d+)/)[1];
    const sid = lines.match(/export SID=(SWARM-[a-f0-9]{32})/)?.[1];
    await fn({url, sid, lines, seats});
    const {code, stdout} = await server.stop('SIGINT');
    assert.equal(code, 130);
    assert.match(stdout, /本次场景已关闭/);
    const listener = createServer().listen(Number(new URL(url).port), '127.0.0.1');
    await once(listener, 'listening');
    await new Promise(resolve => listener.close(resolve));
  } finally {
    for (const seat of seats) await seat.stop();
    await server.stop();
  }
}

const command = async (seat, answer, prompt = '命令 > ') => {
  seat.input(answer);
  return seat.wait(prompt);
};

async function open(cwd, {url, sid, seats}) {
  assert(sid);
  const seat = cli(cwd, ['examples/workbench.mjs', '--sid', sid], local(url));
  seats.push(seat);
  await seat.wait('订阅 open');
  await seat.wait('命令 > ');
  return seat;
}

async function confirm(seat) {
  assert.match(await command(seat, 'inspect'), /核对依据/);
  await command(seat, 'submit', '选择当前允许的动作 > ');
  await command(seat, 'request_review', '说明 > ');
  await command(seat, '演练确认', '请输入 YES > ');
}

async function quit(seat, pending = false) {
  seat.input('quit');
  const {stdout, code} = await seat.exit;
  assert.equal(code, 0);
  assert.equal(stdout.includes('句柄将失效'), pending);
}

async function workbench(cwd, id, variant) {
  return withScenario(id, variant, async scenario => {
    const a = await open(cwd, scenario);
    if (id === 'S05') {
      assert.match(await command(a, 'page'), /下一页|当前末尾/);
      await confirm(a);
      assert.match(await command(a, 'YES'), /操作结果 registered/);
      await a.wait('订阅 recovered');
      await quit(a);
      const {stdout} = await a.exit;
      assert.equal(stdout.match(/当前状态 needs_review/g)?.length, 1);
      return;
    }
    if (id === 'S06') {
      const b = await open(cwd, scenario);
      await confirm(a);
      await confirm(b);
      if (!variant) {
        assert.match(await command(a, 'YES'), /操作结果 registered/);
        assert.match(await command(b, 'YES'), /操作结果 stale[\s\S]*重新读取/);
      } else {
        a.input('YES');
        b.input('YES');
        const combined = (await a.wait('命令 > ')) + (await b.wait('命令 > '));
        assert.match(combined, /操作结果 registered/);
        assert.match(combined, /操作结果 rejected/);
        const errors = (await command(a, 'summary')) + (await command(b, 'summary'));
        assert.match(errors, /HTTP 409.*STALE_ACTION_CONTEXT.*REFRESH_STATE/);
      }
      await quit(b);
      await quit(a);
      return;
    }
    await confirm(a);
    const lost = await command(a, 'YES');
    assert.match(lost, /结果未知，先核查，请勿重复提交/);
    const summary = await command(a, 'summary');
    assert.match(summary, /postSwarmAction.*HTTP 202.*CHECK_RESULT.*请求编号 [0-9a-f]{32}/);
    assert.match(await command(a, 'submit'), /仍待核查/);
    assert.match(await command(a, 'replay'), /先执行 check/);
    const handoff = await command(a, 'handoff');
    const info = JSON.parse(handoff.split('\n').find(line => line.startsWith('{"sid"')));
    assert.deepEqual(Object.keys(info), ['sid', 'incident', 'id', 'action', 'after']);
    assert.equal(info.sid, scenario.sid);
    assert.equal(info.action, 'request_review');
    assert.match(info.after, /^\d+$/);
    for (const value of [info.sid, info.id, info.incident, '演练确认']) assert(!summary.includes(value));
    assert(!lost.includes(info.id));
    const checked = await command(a, 'check');
    if (!variant) {
      assert.match(checked, /操作结果 registered/);
      assert.match(await command(a, 'summary'), /现已证实登记，请勿重复提交/);
      assert.match(await command(a, 'replay'), /先执行 check/);
      await quit(a);
      return;
    }
    assert.match(checked, /操作结果 check_result/);
    const original = summary.match(/待核查的原请求 postSwarmAction.*请求编号 [0-9a-f]{32}/)[0];
    assert((await command(a, 'summary')).includes(original));
    await command(a, 'replay', '请输入 REPLAY');
    assert.doesNotMatch(await command(a, 'NO'), /操作结果/);
    assert.match(await command(a, 'replay'), /先执行 check/);
    assert.match(await command(a, 'check'), /操作结果 check_result/);
    await command(a, 'replay', '请输入 REPLAY');
    assert.match(await command(a, 'REPLAY'), /操作结果 registered/);
    assert.match(await command(a, 'check'), /没有待核查句柄/);
    await quit(a);
  });
}

export async function verifyManual(cwd) {
  const list = await cli(process.cwd(), ['scripts/sdk_scenarios.mjs', 'list']).exit;
  assert.equal(list.code, 0);
  assert.equal(list.stdout.match(/^S0[1-7] /gm)?.length, 7);
  const codes = [];
  for (let pass = 0; pass < 2; pass++) {
    for (const [id, expected] of Object.entries({S01:0, S02:2, S03:1, S04:3})) {
      await withScenario(id, null, async ({url, lines}) => {
        const doctor = address => cli(cwd, ['examples/doctor.mjs', '--summary', '--json'], local(address)).exit;
        const run = await doctor(url);
        const report = JSON.parse(run.stdout);
        assert.equal(run.code, expected);
        assert.equal(report.exitCode, expected);
        if (id === 'S01') assert.deepEqual(report.team, {sessions:0, pending:0});
        if (id === 'S02') {
          assert.equal(report.checks[5].reason, 'LIVE_DISABLED');
          const page = await fetch(url + '/swarm.html?mode=replay', {signal:AbortSignal.timeout(2000)});
          assert.match(await page.text(), /演练回放/);
        }
        if (id === 'S03') {
          assert.equal(report.checks[5].reason, 'CHECK_FAILED');
          assert.equal(report.team, null);
          const offline = await doctor(lines.match(/无监听对照 (http:\S+)/)[1]);
          assert.equal(offline.code, 1);
          assert.equal(JSON.parse(offline.stdout).requests[0].kind, 'network');
        }
        if (id === 'S04') assert.deepEqual(report.requests.map(r => r.status), [200, 200, 403]);
        codes.push(run.code);
      });
    }
  }
  await workbench(cwd, 'S05');
  await workbench(cwd, 'S06');
  await workbench(cwd, 'S06', 'race');
  await workbench(cwd, 'S07');
  await workbench(cwd, 'S07', 'pending');
  await withScenario('S07', 'pending', async scenario => {
    const a = await open(cwd, scenario);
    await confirm(a);
    assert.match(await command(a, 'YES'), /操作结果 check_result/);
    await quit(a, true);
    const b = await open(cwd, scenario);
    assert.match(await command(b, 'check'), /没有待核查句柄/);
    assert.match(await command(b, 'replay'), /先执行 check/);
    await quit(b);
  });

  // A registered action remains registered if only its follow-up read failed.
  const output = [], refreshError = new Error();
  const handle = {after:9223372036854775807n};
  const seat = operator({actions:{
    submit:async () => ({state:'check_result', submission:handle}),
    check:async original => {
      assert.equal(original, handle);
      return {state:'registered', refreshError};
    },
  }}, error => { if (error) assert.equal(error, refreshError); }, (...parts) => output.push(parts.join(' ')));
  await seat.submit();
  seat.handoff();
  await seat.check();
  assert(output.some(line => line.includes('"after":"9223372036854775807"')));
  assert(output.some(line => line.includes('概览刷新失败，仅重新读取')));
  assert(!seat.pending);
  return {codes, scenarios:['S05', 'S06', 'S06-race', 'S07', 'S07-pending', 'S07-quit'],
    states:['registered', 'stale', 'rejected', 'check_result'], refreshFailure:'registered',
    handoffAfter:String(handle.after), reopened:'no-handle'};
}
