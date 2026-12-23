import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Readable} from 'node:stream';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {createMock} from '../frontend/dev/mock.mjs';
import {robotId, seedEventId} from '../frontend/dev/mock-evidence.mjs';

const origin = 'http://localhost:5173';
const camera = '/api/robots/' + robotId;
const swarm = '/api/swarm/sessions';

function dispatch(mock, url, {method = 'GET', data, form, headers = {}, duplicateHeaders = {},
  socket = {}, streaming = false} = {}) {
  const body = form ?? (data === undefined ? '' : JSON.stringify(data));
  const req = Readable.from(body ? [Buffer.from(body)] : []);
  const requestHeaders = {host: 'localhost:5173', ...(body && {
    'content-type': form === undefined ? 'application/json' : 'application/x-www-form-urlencoded',
    'content-length': String(Buffer.byteLength(body)),
  }), ...headers};
  const headersDistinct = Object.fromEntries(Object.entries(requestHeaders).map(([name, value]) => [name, [value]]));
  Object.assign(req, {url, method, headers: requestHeaders, headersDistinct: {...headersDistinct, ...duplicateHeaders},
    socket: {localAddress: '127.0.0.1', remoteAddress: '127.0.0.1', localPort: 5173, ...socket}});
  return new Promise((resolve, reject) => {
    const res = new EventEmitter();
    const chunks = [];
    function result() {
      const bytes = Buffer.concat(chunks);
      return {status: res.status, headers: res.headers, bytes, json: () => JSON.parse(bytes), close: () => res.end()};
    }
    res.writeHead = (status, headers) => {
      res.status = status;
      res.headers = headers;
      res.headersSent = true;
      return res;
    };
    res.write = body => { chunks.push(Buffer.from(body)); return true; };
    res.end = body => {
      if (res.writableEnded) return;
      if (body) res.write(body);
      res.writableEnded = true;
      res.emit('finish');
      resolve(result());
    };
    res.destroy = () => {
      res.destroyed = true;
      res.emit('close');
    };
    mock(req, res, error => error ? reject(error) : resolve({next: true}));
    if (streaming) setImmediate(() => resolve(result()));
  });
}

function client(mock = createMock()) {
  const get = (url, {headers, ...opts} = {}) => dispatch(mock, url, {...opts, headers: {referer: origin + '/', ...headers}});
  const post = (url, data, headers) => dispatch(mock, url, {method: 'POST', data, headers: {origin, ...headers}});
  const patch = (url, data) => dispatch(mock, url, {method: 'PATCH', data, headers: {origin}});
  return {get, post, patch};
}

test('local-trusted mock requires a direct loopback request with a matching Origin or initiating GET page', async () => {
  const mock = createMock();
  const request = (url, options) => dispatch(mock, url, options);
  assert.equal((await request('/api/runtime/capabilities')).json().authentication.mode, 'local_trusted');
  assert.equal((await request('/auth/login')).status, 404);
  assert.equal((await request('/auth/login', {method: 'POST', form: 'password=roadwatch-mock-only',
    headers: {origin}})).status, 403);
  assert.equal((await request(swarm)).status, 403);
  assert.equal((await request(swarm, {headers: {referer: 'http://external.example/'}})).status, 403);
  assert.equal((await request(swarm, {headers: {referer: origin + '/swarm.html', 'sec-fetch-site': 'same-origin'}})).status, 200);
  assert.equal((await request(swarm, {headers: {origin}})).status, 200);
  const post = (headers, options) => request(swarm, {method: 'POST', data: {incident_id: seedEventId}, headers, ...options});
  for (const headers of [
    {}, {referer: origin + '/swarm.html'}, {origin: 'null'}, {origin: ''},
    {origin: 'http://external.example'}, {origin, 'sec-fetch-site': 'same-site'},
    {origin, forwarded: 'for=127.0.0.1'}, {origin, 'x-forwarded-for': '127.0.0.1'},
    {origin, 'x-real-ip': '127.0.0.1'}, {origin, via: 'loopback-proxy'},
    {host: 'localhost:5174', origin: 'http://localhost:5174'},
  ]) assert.equal((await post(headers)).status, 403, JSON.stringify(headers));
  assert.equal((await post({origin}, {socket: {localAddress: '192.0.2.1'}})).status, 403);
  assert.equal((await post({origin}, {socket: {remoteAddress: '192.0.2.1'}})).status, 403);
  assert.equal((await post({origin}, {duplicateHeaders: {origin: [origin, origin]}})).status, 403);
  assert.equal((await post({origin}, {duplicateHeaders: {host: ['localhost:5173', 'localhost:5173']}})).status, 403);
  assert.equal((await post({origin})).status, 201);
  assert.equal((await request(camera + '/status')).status, 200);
  assert.equal((await request(camera + '/frame')).status, 403);
  assert.equal((await request(camera + '/capture', {method: 'POST', headers: {'x-roadwatch-capture': '1'}})).status, 403);
});

test('session mock rejects missing and cross-origin writes and expires issued cookies', async () => {
  let time = Date.UTC(2026, 1, 1);
  const mock = createMock({requireSession: true, now: () => time, sessionSeconds: 2});
  const get = (url, options) => dispatch(mock, url, options);
  const post = (url, data, headers) => dispatch(mock, url, {method: 'POST', data, headers});
  assert.deepEqual(await get('/index.html'), {next: true});
  assert.equal((await get('/api/unrecognized')).status, 404);
  assert.equal((await get('/api/runtime/capabilities')).json().authentication.mode, 'session');
  assert.equal((await get(swarm)).status, 403);
  assert.equal((await get('/auth/login?next=missions')).status, 200);
  const form = 'password=roadwatch-mock-only';
  assert.equal((await get('/auth/login', {method: 'POST', form})).status, 403);
  const request = (loginOrigin, url = '/auth/login?next=missions') => get(url, {
    method: 'POST', form, headers: {origin: loginOrigin},
  });
  assert.equal((await request('http://external.example')).status, 403);
  const login = await request(origin);
  assert.equal(login.status, 303);
  assert.equal(login.headers.Location, '/index.html#tunnel');
  assert.match(login.headers['Set-Cookie'], /^rw_session=.+; Max-Age=2; HttpOnly; SameSite=Strict; Path=\/$/);
  const cookie = login.headers['Set-Cookie'].split(';')[0];
  assert.equal((await get(swarm, {headers: {cookie}})).status, 200);
  assert.equal((await post(swarm, {incident_id: seedEventId}, {cookie})).status, 403);
  assert.equal((await post(swarm, {incident_id: seedEventId}, {cookie, origin: 'http://external.example'})).status, 403);
  assert.equal((await post(swarm, {incident_id: seedEventId}, {cookie, origin})).status, 201);
  assert.equal((await get(camera + '/frame', {headers: {cookie}})).status, 200);
  assert.equal((await dispatch(createMock({requireSession: true, now: () => time}), swarm, {headers: {cookie}})).status, 403);
  time += 2000;
  assert.equal((await get(swarm, {headers: {cookie}})).status, 403);
  assert.equal((await post(swarm, {incident_id: seedEventId}, {cookie, origin})).status, 403);
  assert.equal((await get(camera + '/stream', {headers: {cookie}})).status, 403);
});

test('camera frames, original images, idempotent reports, feeds, and chart revisions', async () => {
  const {get, post, patch} = client();
  assert.equal((await get('/api/robots')).json().robots[0].source, 'mock');
  const frame = await get(camera + '/frame');
  const stream = await get(camera + '/stream', {streaming: true});
  assert.equal(stream.headers['Content-Type'], 'application/octet-stream');
  assert.equal(stream.bytes[0], 1);
  assert.equal(stream.bytes.readUInt32BE(1), frame.bytes.length);
  assert.deepEqual(stream.bytes.subarray(5), frame.bytes);
  stream.close();
  assert.equal((await post(camera + '/capture')).status, 403);
  assert.equal((await post(camera + '/capture', {}, {'x-roadwatch-capture': '1'})).status, 400);
  const capture = await post(camera + '/capture', undefined, {'x-roadwatch-capture': '1'});
  assert.equal(capture.status, 201);
  const {evidence_id, image_url, sha256} = capture.json();
  assert.equal(sha256, createHash('sha256').update((await get(image_url)).bytes).digest('hex'));
  const annotation = {inspection_point_id: 'P04', category: 'lighting', description: '合成原图', risk_level: 'low'};
  assert.equal((await patch('/api/evidence/' + evidence_id, annotation)).status, 200);
  const report = {...annotation, evidence_id};
  assert.equal((await post('/api/events', report)).status, 201);
  assert.equal((await post('/api/events', report)).status, 200);
  assert.equal((await patch('/api/evidence/' + evidence_id, {description: 'locked'})).status, 409);
  const first = (await get('/api/events?after=0&limit=1')).json();
  assert.equal(first.has_more, true);
  assert.equal(first.events[0].id, seedEventId);
  const second = (await get('/api/events?after=' + first.next_cursor + '&limit=1')).json();
  assert.equal(second.has_more, false);
  assert.equal(second.events[0].evidence_id, evidence_id);
  assert.equal((await get('/api/events?after=-1')).status, 400);
  assert.equal((await post('/api/charts', {action: 'reset', revision: 0})).json().revision, 1);
  assert.equal((await post('/api/charts', {action: 'reset', revision: 0})).status, 409);
  assert.equal((await get('/api/charts')).json().revision, 1);
  assert.equal((await client().get('/api/charts')).json().revision, 0);
});

function action(s, name, refs = []) {
  const {interrupt_id, work_order_id, expected_version} = s.pending_action;
  return {action_id: name + '-1', action: name, note: '演练操作 · ' + name, evidence_refs: refs,
    interrupt_id, work_order_id, expected_version};
}

const frames = response => response.bytes.toString().split('\n\n').filter(block => block.startsWith('id: '))
  .map(block => JSON.parse(block.split('\n')[1].slice(6)));

test('Swarm cuts and resumes SSE, checks human gates and completes with synthetic citations', async () => {
  const {get, post, patch} = client();
  let session = (await post(swarm, {incident_id: seedEventId})).json();
  const url = swarm + '/' + session.session_id;
  const first = frames(await get(url + '/stream'));
  assert.deepEqual(first.map(event => event.sequence), [1, 2, 3, 4]);
  const next = await get(url + '/stream?after=99', {streaming: true, headers: {'last-event-id': '4'}});
  assert.equal(next.headers['Content-Type'], 'text/event-stream; charset=utf-8');
  const replayed = frames(next);
  next.close();
  assert.equal(replayed[0].sequence, 5);
  assert(replayed.some(event => event.type === 'tool.completed' && event.payload.tool === 'sensor.electricity'));
  assert.equal(session.status, 'waiting_evidence');
  assert.equal((await post(url + '/actions', {...action(session, 'supply_photo'), interrupt_id: 'stale'})).status, 409);

  async function newPhoto() {
    const {evidence_id} = (await post(camera + '/capture', undefined, {'x-roadwatch-capture': '1'})).json();
    assert.equal((await patch('/api/evidence/' + evidence_id, {mission_id: 'M-04', inspection_point_id: 'P04'})).status, 200);
    return evidence_id;
  }

  for (const name of ['supply_photo', 'approve', 'acknowledge', 'feedback', 'accept']) {
    const input = action(session, name, ['supply_photo', 'feedback'].includes(name) ? [await newPhoto()] : []);
    const response = await post(url + '/actions', input);
    assert.equal(response.status, 202, response.bytes.toString());
    session = response.json();
    assert.equal((await post(url + '/actions', input)).status, 202);
  }
  assert.equal(session.status, 'completed');
  const report = (await get(url + '/report')).json();
  assert.match(report.report_markdown, /SN-A1/);
  assert(report.citations.every(citation => citation.fixture));
  const lessons = (await get('/api/knowledge/lessons')).json().lessons;
  assert.equal(lessons[0].document_id, session.lesson_id);
  assert.equal((await post('/api/knowledge/lessons/' + session.lesson_id + '/review', {action: 'approve'})).status, 200);
  assert.equal((await get('/api/knowledge/lessons')).json().lessons.length, 0);
});

test('mission handoff, stale receipts, managed evidence scope, report, and follow-ups', async () => {
  const {get, post} = client();
  const catalog = (await get('/api/missions/catalog')).json();
  assert.deepEqual(catalog.categories, (await get('/api/evidence')).json().categories);
  assert.equal(Object.keys(catalog.categories).length, 13);
  assert.equal(Object.keys(catalog.categories).at(-1), 'other');
  assert(catalog.targets.some(target => target.target_id === 'P02-LIN'));
  const ids = ['P02-LIN', 'P03'];
  const plan = {mode: 'exercise', title: '模拟巡检', targets: ids.map(target_id => ({target_id, requirement: '记录观察'})),
    action_id: 'plan1', expected_revision: 0};
  const planned = (await post('/api/missions', plan)).json();
  assert.deepEqual((await post('/api/missions', plan)).json(), planned);
  assert.equal((await post('/api/missions', {...plan, title: 'another'})).status, 409);
  const mid = '/api/missions/' + planned.mission_id;
  let revision = 1;
  async function mutate(resource, data) {
    const response = await post(mid + '/' + resource, {action_id: resource + revision, expected_revision: revision, ...data},
      {'x-roadwatch-capture': '1'});
    assert(response.status < 300, response.bytes.toString());
    const result = response.json();
    revision = result.revision;
    return result;
  }
  await mutate('actions', {action: 'activate'});
  const original = await mutate('captures', {target_id: ids[0]});
  const observation = await mutate('observations', {target_id: ids[0], note: '合成裂缝观察',
    result: 'abnormal', category: 'lining_crack', observed_at: new Date().toISOString(), evidence_ids: [original.evidence_id]});
  assert.deepEqual(observation.coverage, {covered: 1, planned: 2, missed: 1});
  const incident = await mutate('incidents', {observation_id: observation.observation_id, evidence_id: original.evidence_id});
  assert(!(await get('/api/events')).json().events.some(event => event.id === incident.event_id));
  const session = (await post(swarm, {incident_id: incident.event_id})).json();
  assert.equal(session.mission_binding.mission_id, planned.mission_id);
  assert.equal(session.pending_action.actions[0], 'approve');
  const url = swarm + '/' + session.session_id;
  assert.deepEqual((await get(url + '/spatial')).json(), {available: false});
  assert.equal((await get(url + '/spatial/grid')).status, 404);
  const approved = (await post(url + '/actions', action(session, 'approve'))).json();
  const acknowledged = (await post(url + '/actions', action(approved, 'acknowledge'))).json();
  const supplementary = await mutate('captures', {target_id: ids[0], event_id: incident.event_id});
  assert.equal((await post(url + '/actions', action(acknowledged, 'feedback', [supplementary.evidence_id]))).status, 202);
  const history = (await get(mid + '/history?target_id=' + ids[0])).json();
  assert.equal(history.recurrence.occurrences, 1);
  const stream = await get(url + '/stream?after=4', {streaming: true});
  const historyEvent = frames(stream).find(e => e.type === 'tool.completed' && e.payload.tool === 'mission.history');
  stream.close();
  assert.deepEqual(historyEvent.payload.data.recurrence, history.recurrence);
  assert.deepEqual(historyEvent.payload.data.observations, []);
  assert.equal((await get(mid + '/report')).status, 404);
  await mutate('actions', {action: 'close', reason: '漏检目标待补查'});
  const report = (await get(mid + '/report')).json();
  assert.match(report.sha256, /^[a-f\d]{64}$/);
  assert.deepEqual(report.snapshot.missed_targets, [ids[1]]);
  assert((await get('/api/missions/follow-ups')).json().follow_ups.some(item => item.reason === 'missed'));
});

test('spatial binary, knowledge inspection and conflict, and scripted retry', async () => {
  const {get, post} = client(createMock({failFirstSession: true}));
  const replay = (await get('/api/spatial/replay')).json();
  const grid = await get('/api/spatial/replay/grid');
  assert.equal(grid.bytes.length, replay.grid.width * replay.grid.height);
  assert(grid.bytes.includes(255) && grid.bytes.includes(100) && grid.bytes.includes(0));
  assert.equal((await get('/api/spatial/replay?unknown=1')).status, 400);
  const found = (await post('/api/knowledge/search', {query: '机电柜'})).json();
  assert.equal(found.outcome, 'matched');
  const {document_id, version} = found.results[0];
  const key = document_id + '@' + version;
  const doc = (await get('/api/knowledge/documents/' + key)).json();
  assert(doc.chunks[0].text.includes('<b>'));
  assert.equal((await post('/api/knowledge/documents/' + key + '/review', {digest: 'stale', action: 'approve', reason: '模拟'})).status, 409);
  assert.equal((await post('/api/knowledge/documents/' + key + '/review', {digest: doc.digest, action: 'approve', reason: '模拟'})).status, 409);
  assert.equal((await post('/api/knowledge/documents/' + key + '/conflict', {digest: doc.digest,
    other: 'ENG-MOCK-DRAIN@1', reason: '模拟冲突'})).status, 200);
  assert.equal((await post('/api/knowledge/search', {query: '机电柜'})).json().outcome, 'conflict');
  const failed = (await post(swarm, {incident_id: seedEventId})).json();
  assert.equal(failed.status, 'failed');
  const retried = await post(swarm + '/' + failed.session_id + '/retry', {});
  assert.equal(retried.json().status, 'waiting_evidence');
  const path = swarm + '/' + failed.session_id + '/actions';
  const review = (await post(path, action(retried.json(), 'request_review'))).json();
  assert.deepEqual(review.pending_action.actions, ['reassess', 'record_review']);
  const reassessed = (await post(path, action(review, 'reassess'))).json();
  assert.equal(reassessed.status, 'needs_review');
  assert.equal(reassessed.work_order, null);
  const messages = (await get(swarm + '/' + failed.session_id + '/messages')).json();
  const result = messages.find(m => m.kind === 'knowledge_result').payload;
  assert.equal(result.outcome, 'conflict');
  assert.deepEqual(result.excerpts, []);
});

for (const gate of ['approve', 'accept']) {
  test('new conflicts block ' + gate + ' without consuming the decision', async () => {
    const {get, post, patch} = client();
    const base = '/api/knowledge/documents/';
    const pending = (await get('/api/knowledge/documents')).json().documents.filter(d => d.status === 'pending_review');
    for (const [i, doc] of pending.entries()) {
      assert.equal((await post(base + doc.revision + '/review', {digest: doc.digest,
        action: i ? 'reject' : 'approve', reason: '审核'})).status, 200);
    }
    const found = (await post('/api/knowledge/search', {query: '巡检'})).json();
    assert(found.results.length > 0);
    assert(found.results.every(hit => hit.release === 'released' &&
      !pending.some(d => d.document_id === hit.document_id)));
    let session = (await post(swarm, {incident_id: seedEventId})).json();
    const url = swarm + '/' + session.session_id + '/actions';
    for (const name of gate === 'approve' ? ['supply_photo'] : ['supply_photo', 'approve', 'acknowledge', 'feedback']) {
      const refs = [];
      if (['supply_photo', 'feedback'].includes(name)) {
        const {evidence_id} = (await post(camera + '/capture', undefined, {'x-roadwatch-capture': '1'})).json();
        await patch('/api/evidence/' + evidence_id, {mission_id: 'M-04', inspection_point_id: 'P04'});
        refs.push(evidence_id);
      }
      session = (await post(url, action(session, name, refs))).json();
    }
    assert.deepEqual(session.work_order.plan.knowledge_refs, found.results.map(hit => hit.id));
    const hit = found.results[0];
    assert.equal((await post(base + hit.document_id + '@' + hit.version + '/conflict',
      {digest: hit.revision_digest, other: pending[0].revision, reason: '冲突'})).status, 200);
    assert.equal((await post(url, action(session, gate))).status, 409);
    const referred = (await post(url, action(session, 'request_review'))).json();
    assert.equal(referred.work_order_version, session.work_order_version + 1);
    assert.equal(referred.work_order.status, 'needs_review');
  });
}

test('device approvals expire and uncertain indicators remain held independently', async () => {
  let now = Date.now();
  const {get,post} = client(createMock({now:()=>now}));
  const base = '/api/device-operations';
  const {incident_id} = (await get('/api/devices')).json();
  const propose = (device_id,action_id,expected_revision=1) => post(base,{action_id,expected_revision,
    incident_id,device_id,capability:'set_indicator',parameters:{indicator:'green'}});
  const timeout = (await propose('sim-timeout','new')).json();
  const pending = (await propose('sim-success','pending')).json();
  const path = base+'/'+timeout.operation_id;
  for (const [i,action] of ['submit','authorize','dispatch'].entries()) {
    const result = await post(path+'/actions',{action,expected_revision:i+1,action_id:action});
    assert.equal(result.status,200);
  }
  assert.equal((await get(path)).json().state,'acknowledged');
  assert.equal((await propose('sim-timeout','busy',2)).status,409);
  now+=30000;
  assert.equal((await get(path)).json().state,'timed_out');
  assert.equal((await propose('sim-timeout','held',3)).status,409);
  now+=270000;
  assert.equal((await get(base+'/'+pending.operation_id)).json().state,'expired');
  assert.equal((await propose('sim-success','available')).status,201);
});

test('device writes reject short bodies and canonicalize equivalent revisions', async () => {
  const mock = createMock();
  const {get,post} = client(mock);
  const path = '/api/device-operations';
  const {incident_id} = (await get('/api/devices')).json();
  const body = {action_id:'wire',incident_id,device_id:'sim-success',expected_revision:1,
    capability:'set_indicator',parameters:{indicator:'amber'}};
  const short = await post(path,body,{'content-length':'999'});
  assert.equal(short.status,400);
  assert.equal(short.json().code,'invalid_request');
  assert.deepEqual((await get(path)).json().operations,[]);
  const receipt = await post(path,body);
  assert.equal(receipt.status,201);
  const retry = await dispatch(mock,path,{method:'POST',headers:{origin,'content-type':'application/json'},
    form:JSON.stringify(body).replace('"expected_revision":1','"expected_revision":1e0')});
  assert.deepEqual(retry.json(),receipt.json());
});

test('device client closes on malformed events and reports Error objects', async t => {
  const {devices} = await import('../frontend/src/devices.js');
  const id = 'DOP-'+'a'.repeat(32);
  let source;
  const original = globalThis.EventSource;
  t.after(()=>{globalThis.EventSource=original;});
  globalThis.EventSource = class {
    constructor() { source=this; }
    close() { this.closed=true; }
  };
  for (const data of ['{','null',JSON.stringify({operation_id:id,sequence:1,
    event_id:id+'/1',provenance:'simulation',state:'bogus'}),undefined]) {
    const errors = [];
    devices.subscribe(id,()=>assert.fail('unexpected event'),0,error=>errors.push(error));
    if (data===undefined) source.onerror({});
    else source.onmessage({data,lastEventId:'1'});
    assert.equal(source.closed,true);
    assert.equal(errors.length,1);
    assert(errors[0] instanceof Error);
  }
});

for (const mode of ['success','early','conflict','no ack','ack only','bad reading','uncertain','throw','refused','mismatch',
    'duplicate','second','verification timeout','verifier error','verifier inconsistent','invalid state','invalid source',
    'invalid timestamp','invalid ack','correlation']) {
  test('controlled device delivery '+mode, async () => {
    let time = Date.now(), feedback, cmd, calls = 0;
    const {get,post} = client(createMock({now:()=>time, deviceVerify(value) {
      if (mode==='verification timeout') time+=30000;
      if (mode==='duplicate') feedback.readback(value.readback);
      if (mode==='second') feedback.readback({...value.readback,state:{indicator:'green'}});
      if (mode==='verifier error') throw Error('SECRET');
      return mode==='verifier inconsistent'?{}:value;
    }, deviceDispatch(command,f) {
      calls++;
      cmd = command;
      feedback = f;
      if (mode==='throw') throw Error('ambiguous');
    }}));
    const base = '/api/device-operations';
    const {incident_id} = (await get('/api/devices')).json();
    const {operation_id} = (await post(base,{action_id:'create',expected_revision:1,incident_id,
      device_id:'sim-success',capability:'set_indicator',parameters:{indicator:'amber'}})).json();
    const path = base+'/'+operation_id;
    const action = async (action,expected_revision) =>
      (await post(path+'/actions',{action,expected_revision,action_id:action})).json();
    const detail = async () => (await get(path)).json();
    await action('submit',1);
    await action('authorize',2);
    const receipt = await action('dispatch',3);
    assert.equal(receipt.state,'dispatched');
    assert.equal((await detail()).state,mode==='throw'?'unknown':'dispatched');
    const {command_id,device_id,dispatched_at:at} = cmd;
    const ack = {command_id,at,accepted:mode!=='refused'};
    const reading = {command_id,device_id,source:'simulation',quality:mode==='bad reading'?'bad':'good',
      observed_at:at,state:{indicator:mode==='mismatch'?'green':'amber'}};
    if (mode==='invalid state') reading.state.extra=1;
    if (mode==='invalid source') reading.source='SECRET';
    if (mode==='invalid timestamp') reading.observed_at='SECRET';
    if (mode==='invalid ack') ack.accepted=1;
    if (mode==='correlation') reading.incident_id='SECRET';
    if (mode==='early') feedback.readback(reading);
    if (mode!=='no ack') {
      feedback.acknowledge(ack);
      feedback.acknowledge(ack);
    }
    if (mode==='conflict') feedback.acknowledge({...ack,accepted:false});
    if (mode==='uncertain') feedback.uncertain();
    if (mode==='early') {
      feedback.readback(reading);
      assert.equal((await detail()).state,'acknowledged');
      reading.observed_at = new Date(++time).toISOString();
    }
    if (['no ack','ack only'].includes(mode)) time += 30000;
    feedback.readback(reading);
    const result = await detail();
    assert.equal(result.verification_summary.reason_code,({
      success:'match',early:'match',duplicate:'match',conflict:'conflicting_ack','no ack':'ack_timeout',
      'ack only':'readback_timeout','bad reading':'invalid_quality',uncertain:'reported_uncertain',
      throw:'outcome_unknown',refused:'device_refused',mismatch:'mismatch',second:'conflicting_readback',
      'verification timeout':'verification_timeout','verifier error':'verifier_error',
      'verifier inconsistent':'verifier_inconsistent','invalid state':'invalid_state','invalid source':'invalid_source',
      'invalid timestamp':'invalid_timestamp','invalid ack':'invalid_ack',correlation:'correlation_mismatch'})[mode]);
    assert(!JSON.stringify(result).includes('SECRET'));
    if (result.review_status==='pending') {
      const review = action_id=>post(path+'/reviews',{action_id,command_id,expected_revision:result.revision,
        note:'检查',opinion:'consistent'}).then(x=>x.json());
      const rows = await Promise.all(['same','same','other'].map(review));
      assert.deepEqual(rows[0],rows[1]);
      const refreshed = await detail();
      assert.deepEqual(refreshed.reviews.map(r=>r.sequence),[1,2]);
      Object.assign(result,{reviews:refreshed.reviews,review_status:'recorded'});
    }
    assert.equal(result.state,({duplicate:'verified','verification timeout':'timed_out',success:'verified',early:'verified','no ack':'timed_out','ack only':'timed_out',
      refused:'failed',mismatch:'verification_failed'})[mode] ?? 'unknown');
    feedback.readback(reading);
    feedback.uncertain();
    assert.deepEqual(await detail(),result);
    assert.deepEqual(await action('dispatch',3),receipt);
    assert.equal(calls,1);
  });
}

test('runtime probes use listener-scoped bearer and fault settings over HTTP', async t => {
  const {createServer} = await import('node:http');
  const {once} = await import('node:events');
  for (const readinessFault of ['LIVE_DISABLED','MODEL_POLICY_DENIED','CHECK_TIMEOUT','CHECK_FAILED',undefined]) {
    const server = createServer(createMock({operatorToken:'test-only', readinessFault}));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const get = (path, headers = {Authorization:'Bearer test-only'}) =>
      fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {headers});
    assert.equal((await get('ready?token=test-only', {})).status, 403);
    assert.equal((await get('ready?fault=x')).status, 400);
    assert.equal((await get('ready', {Authorization:'Bearer bad'})).status, 403);
    const ready = await get('ready');
    assert.equal(ready.status, readinessFault ? 503 : 200);
    assert.equal(ready.headers.get('x-roadwatch-mock'), 'true');
    assert.equal(ready.headers.get('cache-control'), 'no-store');
    const result = await ready.json();
    assert.equal(result.reason_code, readinessFault ?? 'OK');
    const status = await get('runtime/status');
    if (readinessFault === 'CHECK_FAILED') assert.equal(status.status, 503);
    else {
      const snapshot = await status.json();
      assert.deepEqual(snapshot.readiness, result);
      const capabilities = await (await get('runtime/capabilities')).json();
      assert.equal(capabilities.swarm.live_enabled, readinessFault !== 'LIVE_DISABLED');
      if (readinessFault === 'LIVE_DISABLED') assert.equal(snapshot.components.model.configured, null);
    }
  }
});

test('team queries require authorization even with Live disabled', async () => {
  const mock = createMock({readinessFault:'LIVE_DISABLED'});
  const {get} = client(mock);
  const path = swarm+'/SWARM-'+'0'.repeat(32);
  for (const url of ['/api/agents','/api/agents/status',path+'/overview',path+'/timeline']) {
    assert.equal((await dispatch(mock,url+'?secret=1')).status,403);
    assert.equal((await get(url)).status,url==='/api/agents'?200:503);
  }
});

test('team projections follow synthetic retry, pending and closure without rounding the cursor', async () => {
  const {get,post} = client(createMock({failFirstSession:true}));
  const status = async () => (await get('/api/agents/status')).json();
  assert.equal((await status()).total_sessions,0);
  const session = (await post(swarm,{incident_id:seedEventId})).json();
  const path = swarm+'/'+session.session_id;
  const overview = async () => (await get(path+'/overview')).json();
  assert.equal((await overview()).status,'failed');
  assert.equal((await status()).session_counts.failed,1);
  await post(path+'/retry',{});
  assert.equal((await status()).human_pending_count,1);
  assert.equal((await overview()).active_agent,null);
  for (const action of ['request_review','record_review']) {
    const {interrupt_id} = (await overview()).pending_action;
    assert.equal((await post(path+'/actions',{action,action_id:action,note:'sentinel',interrupt_id})).status,202);
  }
  assert.equal((await overview()).current_step,'review_closed');
  assert.equal((await overview()).report_available,false);
  assert.equal((await status()).human_pending_count,0);
  const page = await get(path+'/timeline');
  assert.equal(page.headers['Cache-Control'],'no-store');
  assert(!page.bytes.includes('sentinel'));
  assert.equal(page.json().items.at(-1).type,'session.completed');
  assert.match((await get(path+'/timeline?after=9223372036854775807')).bytes.toString(),
    /"next_after":9223372036854775807/);
  for (const bad of ['after=9223372036854775808','after=1&after=1','limit=1&','after=','limit=0','extra=1']) {
    assert.equal((await get(path+'/timeline?'+bad)).status,400);
  }
});

test('a rejected 17 KB review drains before closing the response so clients receive 413', async () => {
  const {createServer} = await import('node:http');
  const {once} = await import('node:events');
  const mock = createMock({operatorToken:'test-only'});
  let drained;
  const server = createServer((req,res) => {
    res.once('finish', () => { drained = req.readableEnded; });
    mock(req,res);
  });
  server.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const path = '/api/device-operations/DOP-'+'8'.repeat(32)+'/reviews';
    const reply = await fetch('http://127.0.0.1:'+server.address().port+path, {
      method:'POST',headers:{authorization:'Bearer test-only','content-type':'application/json'},
      body:JSON.stringify({note:'x'.repeat(17000)}),
    });
    assert.equal(reply.status,413);
    assert.equal((await reply.json()).code,'body_size');
    assert.equal(drained,true);
  } finally {
    server.close();
  }
});

const manualOrder = (action_id, fields) => ({action_id,title:'交接核查',requirements:'填写说明',owner_role:'日班',...fields});

test('Live-off Mock keeps office receipts and atomic read marks only in its own listener', async () => {
  const {get,post} = client(createMock({readinessFault:'LIVE_DISABLED', log:()=>{}}));
  const draft = manualOrder('one');
  const created = (await post('/api/work-orders',draft)).json();
  const {order_id,notification_id} = created;
  assert.match(order_id,/^WO-MAN-[a-f0-9]{32}$/);
  const ids = [notification_id,'N-P-'+'a'.repeat(32)];
  assert.equal((await post('/api/notifications/read',{action_id:'batch',notification_ids:ids})).status,404);
  assert.equal((await get('/api/notifications?unread=true')).json().total,1);
  const marked = await post('/api/notifications/read',{action_id:'batch',notification_ids:[notification_id]});
  assert.equal(marked.status,200);
  const list = (await get('/api/notifications')).json();
  assert.deepEqual([list.unread_count,list.pending_count],[0,1]);
  const actions = '/api/work-orders/'+order_id+'/actions';
  for (const [i,action] of ['approve','acknowledge','feedback','return_for_followup','feedback','accept'].entries()) {
    const body = {action_id:'step'+i,action,expected_version:i+1,note:'核对记录'};
    const receipt = (await post(actions,body)).json();
    assert.equal(receipt.version,i+2);
    assert.deepEqual((await post(actions,body)).json(),receipt);
    assert.deepEqual((await post('/api/dispatch/receipts/lookup',
      {scope:'order_action',order_id,action_id:body.action_id})).json(),receipt);
  }
  assert.deepEqual((await post('/api/work-orders',draft)).json(),created);
  assert.equal((await get('/api/notifications?pending=true')).json().total,0);
  assert.equal((await get('/api/notifications?unread=true')).json().total,6);
  const empty = client(createMock({log:()=>{}}));
  assert.equal((await empty.get('/api/work-orders')).json().total,0);
  assert.equal((await empty.get('/api/notifications/'+notification_id)).status,404);
});

test('Mock rejects ambiguous relations, invalid local dates and cross-origin office writes', async () => {
  const trace = [];
  const {post,get} = client(createMock({log:line=>trace.push(JSON.parse(line))}));
  const parent = (await post('/api/work-orders',manualOrder('parent'))).json();
  for (const patch of [
    {owner_role:' '}, {requirements:'<script>'}, {due_at:'2026-02-29T12:00:00Z'},
    {due_at:'2026-12-01T09:00:00+01:60'}, {due_at:'0001-01-01T00:00:00+01:00'},
    {mission_id:'MIS-'+'c'.repeat(32)}, {related_order_id:parent.order_id},
    {relation:'supplement',reason:'协作',related_order_id:parent.order_id,related_incident_id:null},
  ]) assert.equal((await post('/api/work-orders',manualOrder('invalid',patch))).status,400);
  const url = '/api/work-orders/'+parent.order_id;
  assert.equal((await post(url+'/actions',{}, {origin:'https://example.invalid'})).status,403);
  const detail = await get(url);
  const id = detail.headers['X-Request-ID'];
  assert.equal(trace.find(row=>row.request_id===id).route,'/api/work-orders/{order_id}');
  assert(!JSON.stringify(trace).includes(parent.order_id));
  assert.equal((await get('/api/work-orders')).json().total,1);
});

test('Mock cursors keep the first snapshot across changes, expire and bind filters', async () => {
  let now = Date.parse('2026-12-01T12:00:00Z');
  const {get,post} = client(createMock({now:()=>now,log:()=>{}}));
  const items = [];
  for (const key of ['one','two','three']) items.push((await post('/api/work-orders',manualOrder(key))).json());
  const path = '/api/work-orders?limit=1&status=draft';
  const first = (await get(path)).json();
  await post('/api/work-orders/'+items[1].order_id+'/actions',
    {action_id:'ok',action:'approve',note:'同意',expected_version:1});
  await post('/api/work-orders',manualOrder('four'));
  const next = path+'&cursor='+first.next_cursor;
  const page = (await get(next)).json();
  assert.equal(page.total,3);
  assert.equal(page.items[0].order_id,items[1].order_id);
  assert.equal(page.items[0].version,1);
  assert.deepEqual(page.watermarks,first.watermarks);
  assert.equal((await get(next.replace('draft','approved'))).status,400);
  assert.deepEqual((await get(next)).json(),page);
  now += 300001;
  assert.equal((await get(next)).headers['X-RoadWatch-Error-Code'],'INVALID_CURSOR');
});
