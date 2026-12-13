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

function dispatch(mock, url, {method = 'GET', data, form, headers = {}, streaming = false} = {}) {
  const body = form ?? (data === undefined ? '' : JSON.stringify(data));
  const req = Readable.from(body ? [Buffer.from(body)] : []);
  Object.assign(req, {url, method, headers: {host: 'localhost:5173', ...(body && {
    'content-type': form === undefined ? 'application/json' : 'application/x-www-form-urlencoded',
    'content-length': String(Buffer.byteLength(body)),
  }), ...headers}});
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
  const get = (url, opts) => dispatch(mock, url, opts);
  const post = (url, data, headers) => dispatch(mock, url, {method: 'POST', data, headers});
  const patch = (url, data) => dispatch(mock, url, {method: 'PATCH', data});
  return {get, post, patch};
}

test('authentication rejects cross-origin and expired requests, and mock never falls through API paths', async () => {
  let time = Date.UTC(2026, 1, 1);
  const {get, post} = client(createMock({requireSession: true, now: () => time, sessionSeconds: 2}));
  assert.deepEqual(await get('/index.html'), {next: true});
  assert.equal((await get('/api/unrecognized')).status, 404);
  assert.equal((await get(swarm)).status, 403);
  assert.equal((await get('/auth/login?next=missions')).status, 200);
  const form = 'password=roadwatch-mock-only';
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
  time += 2000;
  assert.equal((await get(swarm, {headers: {cookie}})).status, 403);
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
  assert.equal((await post('/api/knowledge/documents/' + key + '/review', {digest: doc.digest, action: 'approve', reason: '模拟'})).status, 200);
  assert.equal((await post('/api/knowledge/documents/' + key + '/conflict', {digest: doc.digest,
    other: 'ENG-MOCK-DRAIN@1', reason: '模拟冲突'})).status, 200);
  assert.equal((await post('/api/knowledge/search', {query: '机电柜'})).json().outcome, 'conflict');
  const failed = (await post(swarm, {incident_id: seedEventId})).json();
  assert.equal(failed.status, 'failed');
  const retried = await post(swarm + '/' + failed.session_id + '/retry', {});
  assert.equal(retried.json().status, 'waiting_evidence');
});
