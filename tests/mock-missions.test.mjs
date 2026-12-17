import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {test} from 'node:test';
import {makeEvidence} from '../frontend/dev/mock-evidence.mjs';
import {canonical, digest} from '../frontend/dev/mock-http.mjs';
import {makeMissions} from '../frontend/dev/mock-missions.mjs';

const target_id = 'P02-LIN';
const base = '/api/missions';
const timestamp = date => date + 'T00:00:00.000Z';

function fixture(knowledge) {
  let time = Date.parse(timestamp('2024-01-01'));
  const stamp = () => new Date(time++).toISOString();
  let sequence = 0;
  const makeId = (prefix, width = 32) => prefix + '-' + String(++sequence).padStart(width, '0');
  const missions = makeMissions(makeEvidence(makeId, stamp), makeId, stamp, knowledge);
  const sessions = new Map();
  missions.setSessionLookup(id => sessions.get(id));

  async function request(path, data) {
    const body = data === undefined ? '' : JSON.stringify(data);
    const req = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
      method: body ? 'POST' : 'GET',
      headers: body ? {'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
        'x-roadwatch-capture': '1'} : {},
    });
    let result;
    await missions.handle(req, {
      writeHead() {},
      end(bytes) { result = JSON.parse(bytes); },
    }, new URL(path, 'http://localhost'));
    return result;
  }

  async function start({mode = 'exercise', follow_up_ids = []} = {}) {
    const {mission_id} = await request(base, {title: '模拟巡检', mode, follow_up_ids,
      targets: [{target_id, requirement: '记录观察'}], expected_revision: 0, action_id: makeId('action')});
    const path = base + '/' + mission_id;
    let revision = 1;
    const mutate = async (resource, data) => {
      const result = await request(resource === 'follow-ups' ? base + '/follow-ups' : path + '/' + resource,
        {...data, expected_revision: revision, action_id: makeId('action')});
      revision = result.revision;
      return result;
    };
    await mutate('actions', {action: 'activate'});
    const observe = (date, details = {}) => mutate('observations', {
      target_id, observed_at: timestamp(date), note: '模拟观察', result: 'abnormal', category: 'lining_crack',
      ...details,
    });
    const correct = (date, supersedes) => observe(date, {result: 'normal', category: null, supersedes});
    const capture = (event_id = undefined) => mutate('captures', {target_id, event_id});
    const history = params => request(path + '/history?' + new URLSearchParams({target_id, ...params}));
    return {mission_id, mutate, observe, correct, capture, history,
      detail: () => request(path), report: () => request(path + '/report')};
  }

  const setDate = date => { time = Date.parse(timestamp(date)); };
  return {start, setDate, sessions, missions};
}

test('closed missions retain unresolved maintenance after correction and preserve their snapshot', async () => {
  const {start, setDate, sessions} = fixture();
  const mission = await start();
  const original = await mission.capture();
  const {observation_id} = await mission.observe('2024-01-01', {evidence_ids: [original.evidence_id]});
  const {event_id} = await mission.mutate('incidents', {observation_id, evidence_id: original.evidence_id});
  const session = {session_id: 'SWARM-fixture', status: 'waiting_human', work_order_version: 1,
    work_order: {order_id: 'WO-fixture', status: 'draft'}};
  sessions.set(event_id, session);

  setDate('2024-01-02');
  const correction = await mission.correct('2024-01-02', observation_id);
  const receipt = await mission.mutate('actions', {action: 'close'});
  const closed = await mission.report();
  assert.equal(closed.sha256, receipt.report_sha256);
  assert.equal(closed.sha256, digest(canonical(closed.snapshot)));
  assert.equal(closed.snapshot.revision, receipt.revision);
  assert.deepEqual(closed.snapshot.follow_ups.map(item => ({
    reason: item.reason, observation_id: item.observation_id, event_id: item.event_id, order_id: item.order_id,
  })), [{reason: 'maintenance', observation_id, event_id, order_id: session.work_order.order_id}]);
  assert.equal(closed.snapshot.observations[0].superseded_by, correction.observation_id);
  assert.equal(closed.snapshot.evidence[0].observation_id, observation_id);
  assert.equal(closed.snapshot.evidence[0].sha256, original.sha256);

  const {follow_up_id} = closed.snapshot.follow_ups[0];
  setDate('2024-01-03');
  await mission.capture(event_id);
  session.work_order.status = 'resolved';
  const next = await start({follow_up_ids: [follow_up_id]});
  const review = await next.observe('2024-01-03', {result: 'normal', category: null});
  await next.mutate('follow-ups', {mission_id: next.mission_id, action: 'review', follow_up_id,
    observation_id: review.observation_id, outcome: '已登记复核结果'});
  const detail = await mission.detail();
  assert.equal(detail.incidents[0].order.accepted, true);
  assert.equal(detail.evidence.length, 2);
  assert.equal(detail.follow_ups[0].reviewed_observation_id, review.observation_id);
  assert.deepEqual(await mission.report(), closed);
});

test('mission history uses the observation cutoff for records, corrections and original photos', async () => {
  const {start, setDate} = fixture();
  const older = await start();
  const old = await older.observe('2024-01-01');
  setDate('2024-01-31');
  const prior = await start();
  const previousPhoto = await prior.capture();
  const original = await prior.observe('2024-01-31', {evidence_ids: [previousPhoto.evidence_id]});
  const preCutoff = await prior.observe('2024-01-30');
  setDate('2024-02-01');
  const knownCorrection = await prior.correct('2024-01-30', preCutoff.observation_id);
  await (await start({mode: 'field'})).observe('2024-02-01');

  setDate('2024-02-04');
  const lateEntry = await prior.observe('2024-02-02', {result: 'normal', category: null});
  const current = await start();
  const currentPhoto = await current.capture();
  const reference = await current.observe('2024-02-03', {evidence_ids: [currentPhoto.evidence_id]});
  const params = {current_evidence_id: currentPhoto.evidence_id, previous_evidence_id: previousPhoto.evidence_id};
  const initial = await current.history(params);
  assert.equal(initial.reference_time, timestamp('2024-02-03'));
  assert.equal(initial.observation_id, reference.observation_id);
  assert.deepEqual(initial.observations.map(o => o.observation_id),
    [original.observation_id, knownCorrection.observation_id, old.observation_id]);
  assert.deepEqual(initial.recurrence, {recurring: true, category: 'lining_crack', occurrences: 2,
    distinct_missions: 2, dates: ['2024-01-31', '2024-02-03'], days: 30});
  assert.equal(initial.comparison.previous.observation_id, original.observation_id);
  assert.equal(initial.comparison.previous.sha256, previousPhoto.sha256);
  assert.equal(initial.comparison.previous.integrity, 'verified');
  assert.equal(initial.comparison.current.observation_id, reference.observation_id);

  // The correction and late entry use earlier observation times than their recording times.
  setDate('2024-02-05');
  const correction = await prior.correct('2024-02-02', original.observation_id);
  await current.observe('2024-02-01');
  assert.deepEqual(await current.history(params), initial);

  setDate('2024-02-06');
  const later = await current.observe('2024-02-06');
  const history = await current.history();
  assert.equal(history.observation_id, later.observation_id);
  assert.equal(history.recurrence.recurring, false);
  assert.deepEqual(history.observations.map(o => o.observation_id),
    [correction.observation_id, lateEntry.observation_id, knownCorrection.observation_id, old.observation_id]);
  assert.equal(history.observations[0].evidence.length, 0);
  assert.equal((await prior.detail()).evidence[0].observation_id, original.observation_id);
  await assert.rejects(current.history(params), {status: 400});
  assert.deepEqual(await current.history({...params, observation_id: reference.observation_id}), initial);
});

test('agent projection and operator pages count the same exact category across the inclusive UTC window', async () => {
  const {start, setDate, missions} = fixture();
  const category = 'indicator_anomaly';
  setDate('2024-01-02');
  const prior = await start();
  await prior.observe('2024-01-01', {category, observed_at: '2024-01-01T23:59:59.999Z'});
  await prior.observe('2024-01-02', {category});
  await prior.observe('2024-01-02', {category});
  setDate('2024-01-03');
  for (let i = 0; i < 50; ++i) await prior.observe('2024-01-03', {category: 'lighting'});
  await prior.mutate('actions', {action: 'close'});
  setDate('2024-02-01');
  const current = await start();
  await current.observe('2024-02-01', {category});
  const {evidence_id} = await current.capture();
  const {observation_id} = await current.observe('2024-02-01', {category, evidence_ids: [evidence_id]});
  const {event_id} = await current.mutate('incidents', {observation_id, evidence_id});
  const page = await current.history({observation_id});
  assert.equal(page.observations.length, 50);
  assert.equal(page.has_more, true);
  assert.equal((await current.history({observation_id, offset: 50})).observations.length, 3);
  assert.deepEqual(page.recurrence, {category, recurring: true, occurrences: 3, distinct_missions: 2,
    days: 30, dates: ['2024-01-02', '2024-02-01']});
  const summary = missions.agentHistory(missions.binding(event_id));
  assert.deepEqual(summary, {historical: true, truncated: true, recurrence: page.recurrence,
    outstanding_follow_up: true, outstanding_work: false, hazard_verification: 'unverified',
    observations: Array(12).fill({date: '2024-01-03', category: 'lighting', result: 'abnormal'})});
});

test('only an approved, resolved precedent can be adopted for the same category',async()=>{
  let approved;
  const {start,setDate,sessions}=fixture({approved:()=>approved});
  const source=await start();
  const photo=await source.capture();
  const {observation_id}=await source.observe('2024-01-01',{evidence_ids:[photo.evidence_id]});
  const {event_id}=await source.mutate('incidents',{observation_id,evidence_id:photo.evidence_id});
  sessions.set(event_id,{session_id:'SWARM-fixture',lesson_id:'EXP-fixture',status:'completed',
    work_order:{order_id:'WO-fixture',status:'resolved',receipts:[]}});
  await source.mutate('actions',{action:'close'});
  setDate('2024-01-02');
  const next=await start();
  const current=await next.observe('2024-01-02');
  assert.deepEqual((await next.history()).precedents,[]);
  approved={document_id:'EXP-fixture',body:'补拍',incident_id:event_id,work_order_id:'WO-fixture'};
  assert.equal((await next.history()).precedents[0].body,'补拍');
  await next.mutate('actions',{action:'choose_lesson',document_id:'EXP-fixture',version:1,
    observation_id:current.observation_id,adopt:false});
  assert.equal((await next.detail()).lesson_choices[0].adopt,false);
});
