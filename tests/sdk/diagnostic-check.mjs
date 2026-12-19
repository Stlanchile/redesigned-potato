import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {cpSync, readdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {formatDoctor, diagnose} from '../../docs/sdk-examples/doctor-core.mjs';
import {recorder, safeFields} from '../../docs/sdk-examples/diagnostics.mjs';
import spec from '../../contracts/openapi.json' with {type:'json'};
import {cli, local} from './cli.mjs';
import {host} from './hosts.mjs';
import {readPaths, roles} from './scenarios.mjs';

const marker = 'RW_PRIVATE_' + randomUUID().slice(0, 16);
const secret = 'Bearer ' + marker + ' rw_session=' + marker + ' /home/' + marker;
const doctor = ['examples/doctor.mjs', '--summary', '--json'];
function clean(text) {
  assert(!text.includes(marker), '合成私密标记泄露');
  assert.doesNotMatch(text, /Bearer |rw_session=|https?:\/\/|\/home\/|\/tmp\/|\n +at |SWARM-[a-f0-9]|EVT-API-/);
}

function parsed(run, expected) {
  clean(run.stdout + run.stderr);
  assert.equal(run.stderr, '');
  assert.equal(run.code, expected);
  const result = JSON.parse(run.stdout);
  assert.equal(run.stdout, JSON.stringify(result) + '\n');
  assert.equal(result.exitCode, expected);
  return result;
}

async function traffic(cwd, create) {
  let mode = 'normal', resolveCancel, closed = 0;
  const calls = [];
  let id;
  const monitor = await host('mock', 'empty', {intercept(req, res, route) {
    calls.push(req.method + ' ' + req.url);
    id = randomUUID().replaceAll('-', '');
    const headers = {'Content-Type':'application/json', 'X-Request-ID':id};
    if (mode === 'hang') {
      res.once('close', () => { closed++; });
      resolveCancel?.();
      return;
    }
    if (mode === 'html') return res.writeHead(502, {'Content-Type':'text/html'}).end('<p>' + secret + '</p>');
    if (mode === 'invalid') return res.writeHead(200, {...headers, 'X-Request-ID':marker}).end('{}');
    if (mode === 'missing') return res.writeHead(200, {'Content-Type':'application/json'}).end('{}');
    if (mode === 'malformed') return res.writeHead(200, headers).end('{"secret":"' + secret);
    if (mode === 'business' || mode === 'denied' && req.url === '/api/ready') {
      return res.writeHead(403, {...headers, 'X-RoadWatch-Error-Code':'AUTH_REQUIRED',
        'X-RoadWatch-Recovery':'REAUTHENTICATE', 'Set-Cookie':marker}).end(JSON.stringify({error:secret}));
    }
    if (mode === 'unavailable' && req.url === '/api/agents/status') {
      return res.writeHead(503, {...headers, 'X-RoadWatch-Error-Code':'SERVICE_UNAVAILABLE',
        'X-RoadWatch-Recovery':'MANUAL_REVIEW'}).end(JSON.stringify({error:secret}));
    }
    if (mode === 'changed' && req.url === '/api/ready') {
      return res.writeHead(503, {...headers, 'X-RoadWatch-Error-Code':'LIVE_DISABLED',
        'X-RoadWatch-Recovery':'MANUAL_REVIEW'}).end(JSON.stringify(
        {scope:'live_intake', ready:false, reason_code:'LIVE_DISABLED'}));
    }
    if (mode === 'normal' && req.url === '/api/runtime/status') {
      // A valid free-text field can contain untrusted content.
      const send = res.writeHead.bind(res);
      const end = res.end.bind(res);
      res.writeHead = (status, values) => {
        delete values['Content-Length'];
        return send(status, values);
      };
      res.end = value => end(JSON.stringify({...JSON.parse(value), next_steps:[secret]}));
    }
    return route();
  }});
  const env = {...local(monitor.url), PRIVATE_MARKER:marker};
  const expected = readPaths.map(path => 'GET ' + path);
  const cases = {};
  try {
    for (const [key, code, count] of [
      ['normal', 0, 6], ['denied', 3, 3], ['unavailable', 1, 6], ['changed', 2, 6],
      ['html', 1, 1], ['invalid', 1, 1], ['missing', 1, 1], ['malformed', 1, 1],
    ]) {
      mode = key;
      calls.length = 0;
      const data = parsed(await cli(cwd, doctor, env).exit, code);
      assert.deepEqual(calls, expected.slice(0, count));
      assert.equal(data.requests.length, count);
      assert(data.requests.every(r => r.durationMs >= 0 && r.attempt === 1));
      assert(data.checks.slice(3 + count).every(c => c.state === 'not_run'));
      const text = formatDoctor(data, true);
      clean(text);
      assert(text.includes(data.conclusion) && text.includes('退出码 ' + code));
      for (const request of data.requests) assert(text.includes(request.requestId ?? '未知'));
      if (key === 'normal') {
        assert.deepEqual(data.roles, roles);
        assert.deepEqual(data.team, {sessions:0, pending:0});
        assert.equal(data.components.model.state, 'unknown');
        assert.equal(data.hardware, 'untested');
      }
      if (key === 'changed') assert(data.changed && text.includes('重新核对'));
      if (key === 'unavailable') assert(!data.team && !text.includes('当前空场'));
      if (['html','invalid','missing'].includes(key)) assert.equal(data.requests[0].requestId, null);
      if (key === 'malformed' || key === 'denied') assert.equal(data.requests.at(-1).requestId, id);
      if (count === 1) assert.equal(data.requests[0].kind, 'protocol');
      cases[key] = {code, reads:count};
    }
    mode = 'normal';
    const human = await cli(cwd, doctor.slice(0, 2), env).exit;
    clean(human.stdout + human.stderr);
    assert.equal(human.code, 0);
    assert.match(human.stdout, /退出码 0[\s\S]*当前空场/);
    const rw = create({auth:'local_trusted', baseURL:monitor.url});
    try {
      const seed = await (await fetch(monitor.url + '/api/events')).json();
      const session = await rw.swarm.start({incidentId:seed.events[0].id});
      const active = parsed(await cli(cwd, doctor, env).exit, 0);
      assert.deepEqual(active.team, {sessions:1, pending:1});
      cases.active = active.team;
      mode = 'business';
      const requestIds = [];
      for (const args of [['assistant', session.session_id], ['workbench', '--sid', session.session_id], ['dashboard']]) {
        calls.length = 0;
        const result = parsed(await cli(cwd, ['examples/' + args[0] + '.mjs', ...args.slice(1),
          '--summary', '--json'], env).exit, 3);
        assert.equal(result.failure.requestId, id);
        requestIds.push(id);
        assert.equal(result.requests.length, 1);
        assert.equal(calls.length, 1);
        assert(calls[0].startsWith('GET '));
        assert.equal(result.failure.operationId, args[0] === 'dashboard' ? 'getHealth' : 'getSwarmOverview');
      }
      const raw = await cli(cwd, ['examples/assistant.mjs', session.session_id], env).exit;
      clean(raw.stdout + raw.stderr);
      assert(raw.stderr.includes(id));
      assert.equal(new Set(requestIds).size, 3);
      cases.business = {examples:3, requestsPerFailure:1, requestIds};
    } finally { rw.close(); }

    mode = 'hang';
    calls.length = 0;
    const timeout = parsed(await cli(cwd, doctor, env).exit, 1);
    assert.equal(timeout.requests[0].kind, 'timeout');
    const listening = new Promise(resolve => { resolveCancel = resolve; });
    const cancel = cli(cwd, doctor, env);
    await Promise.race([listening, cancel.exit.then(() => { throw Error('自检提前退出'); })]);
    const aborted = parsed(await cancel.stop('SIGINT'), 130);
    assert.equal(aborted.requests[0].kind, 'cancelled');
    for (let i = 0; i < 100 && closed !== 2; i++) await pause(10);
    assert.equal(closed, 2);
    assert.deepEqual(calls, [expected[0], expected[0]]);
    cases.stop = {timeout:timeout.exitCode, cancelled:aborted.exitCode, closed};
  } finally { await monitor.close(); }
  return cases;
}

export async function verifyDiagnostics(cwd, create) {
  const files = readdirSync(cwd);
  const result = await traffic(cwd, create);
  const session = await host('mock', 'empty', {requireSession:true});
  try {
    const data = parsed(await cli(cwd, doctor, local(session.url)).exit, 3);
    assert.match(data.conclusion, /同源页面/);
    assert.equal(data.requests.length, 2);
    result.session = {code:data.exitCode, reads:data.requests.length};
  } finally { await session.close(); }

  const dir = mkdtempSync(join(tmpdir(), 'rw-missing-sdk-'));
  try {
    cpSync(join(cwd, 'examples'), join(dir, 'examples'), {recursive:true});
    const missing = parsed(await cli(dir, doctor).exit, 1);
    assert.equal(missing.checks[1].state, 'failed');
  } finally { rmSync(dir, {recursive:true, force:true}); }
  const bad = parsed(await cli(cwd, doctor, {RW_SDK_URL:'http://127.0.0.1/?' + marker,
    RW_SDK_AUTH:'local_trusted', RW_SDK_TOKEN:marker}).exit, 3);
  assert.equal(bad.requests.length, 0);
  const invalid = parsed(await cli(cwd, ['examples/dashboard.mjs','--summary','--json'],
    {RW_SDK_AUTH:'token', RW_SDK_TOKEN:marker}).exit, 1);
  assert.equal(invalid.failure.kind, 'input');
  assert.equal(invalid.requests.length, 0);
  const thrown = await diagnose({load:() => { throw Error(secret); }});
  assert.equal(thrown.exitCode, 1);
  clean(JSON.stringify(thrown));
  const audit = recorder();
  audit.settings.onTrace({operationId:marker, requestId:marker, status:marker, attempt:marker,
    recovery:marker, code:marker, kind:marker, message:secret});
  audit.error(new Error(secret));
  clean(JSON.stringify(audit.summary()));
  const original = randomUUID().replaceAll('-', '');
  audit.settings.onTrace({operationId:'postSwarmAction', requestId:original, status:202, attempt:1,
    kind:'network', code:'WRITE_RESULT_UNKNOWN', recovery:'CHECK_RESULT'});
  for (let n = 0; n < 40; n++) audit.settings.onTrace({operationId:'getSwarmOverview', status:200, attempt:1});
  audit.error({kind:'protocol', code:'WRITE_RESULT_UNKNOWN', recovery:'CHECK_RESULT'});
  assert.equal(audit.summary().failure.requestId, null);
  assert.equal(audit.summary().original.requestId, original);
  assert.equal(audit.summary().requests.length, 32);
  audit.resolved();
  assert.equal(audit.summary().original, null);
  for (const [code, recovery] of Object.entries(spec['x-roadwatch-recovery'])) {
    assert.equal(safeFields({code, recovery}).code, code);
    assert.equal(safeFields({code, recovery:marker}).code, null);
  }
  assert.deepEqual(readdirSync(cwd), files);
  return {...result, local:['missing-sdk', 'identity', 'exception'], knownCodes:Object.keys(spec['x-roadwatch-recovery']).length};
}
