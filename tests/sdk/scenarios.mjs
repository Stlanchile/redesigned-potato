import assert from 'node:assert/strict';
import {setTimeout as pause} from 'node:timers/promises';
import {diagnose} from '../../docs/sdk-examples/doctor-core.mjs';
import {interruptStream, truncate} from './cut.mjs';
import {fixtures, withholdReceipt} from './fixtures.mjs';
import {host} from './hosts.mjs';
import {unusedURL} from './manual.mjs';

export const readPaths = ['/api/health', '/api/runtime/capabilities', '/api/ready',
  '/api/runtime/status', '/api/agents', '/api/agents/status'];
export const roles = ['sense', 'analysis', 'handle', 'summarize'];
const review = {action:'request_review', note:'演练操作席确认'};
const approve = {action:'approve', note:'演练操作席确认批准'};

async function wait(read) {
  const until = performance.now() + 10000;
  do {
    const result = await read();
    if (result) return result;
    await pause(20);
  } while (performance.now() < until);
  throw Error('场景状态未按时到达');
}

async function probe(create, baseURL, auth, rejectOrigin = false) {
  const calls = [];
  const report = await diagnose({options:() => ({baseURL, ...auth}), load:() => ({
    createRoadWatch(settings) {
      return create({...settings, fetch(url, init) {
        assert.equal(new URL(url).origin, baseURL);
        assert.equal(init.redirect, 'error');
        assert.equal(init.method, 'GET');
        assert(init.signal && !init.signal.aborted);
        calls.push(new URL(url).pathname);
        if (rejectOrigin) init.headers.set('Origin', 'http://127.0.0.1:1');
        return settings.fetch(url, init);
      }});
    },
  })});
  assert.deepEqual(calls, readPaths.slice(0, calls.length));
  assert.equal(calls.length, report.requests.length);
  return {code:report.exitCode, statuses:report.requests.map(r => r.status),
    reason:report.checks[5].reason ?? null, last:report.requests.at(-1)?.code ?? null,
    team:report.team, roles:report.roles, model:report.components?.model.state ?? null,
    hardware:report.hardware, replay:report.deployment?.replay ?? null};
}

async function decision(client, sid, action) {
  return wait(async () => {
    const value = await client.actions.inspect(sid);
    return value?.pending_action.actions.includes(action) && value;
  });
}

async function session(create, options, setup) {
  const rw = create(options);
  try {
    const seed = await setup.seed();
    const start = await rw.swarm.start({incidentId:seed.incident});
    const initial = await decision(rw, start.session_id, 'request_review');
    assert.equal(initial.incident_id, seed.incident);
    return {seed, sid:start.session_id};
  } finally { rw.close(); }
}

async function timeline(rw, sid) {
  let after = 0n;
  const items = [];
  for (let i = 0; i < 100; i++) {
    const page = await rw.swarm.timeline(sid, {after, limit:2});
    items.push(...page.items);
    if (!page.has_more) return items;
    after = page.next_after;
  }
  throw Error('时间线未收敛');
}

// Observe the real stream bytes delivered to the SDK, independently of
// snapshots. The first connection is cut after exactly one complete frame.
async function streamCase(create, options, sid) {
  const connects = [], sequences = [], states = [], errors = [], updates = [];
  const rw = create({...options, async fetch(url, init) {
    let response = await fetch(url, init);
    if (!url.includes('/stream?after=')) return response;
    const after = new URL(url).searchParams.get('after');
    connects.push(after);
    if (connects.length === 1) response = interruptStream(response, after);
    const decoder = new TextDecoder();
    let rest = '';
    const body = response.body.pipeThrough(new TransformStream({
      transform(bytes, controller) {
        const lines = (rest + decoder.decode(bytes, {stream:true})).split('\n');
        rest = lines.pop();
        for (const line of lines) if (/^id: \d+$/.test(line)) sequences.push(line.slice(4));
        controller.enqueue(bytes);
      },
    }));
    return new Response(body, {headers:response.headers});
  }});
  const sub = rw.swarm.subscribe(sid, {onState:s => states.push(s), onError:e => errors.push(e.kind),
    onUpdate:v => updates.push(v)});
  try {
    const first = await sub.ready;
    await wait(() => sub.state === 'open');
    const page = await rw.swarm.timeline(sid, {limit:1});
    assert(page.has_more && page.next_after < first.last_sequence);
    const sent = await rw.actions.submit(await decision(rw, sid, review.action), review);
    assert.equal(sent.state, 'registered');
    const last = await wait(() => updates.findLast(v => v.status === 'needs_review'));
    await wait(() => states.includes('recovered') && sequences.at(-1) === String(last.last_sequence));
    assert.deepEqual(errors, ['network']);
    assert(states.indexOf('interrupted') > 0 && states.indexOf('recovered') > states.indexOf('interrupted'));
    assert.deepEqual(connects, [String(first.last_sequence), String(first.last_sequence + 1n)]);
    assert.equal(first.last_sequence + BigInt(sequences.length), last.last_sequence);
    sequences.forEach((seq, i) => assert.equal(BigInt(seq), first.last_sequence + BigInt(i + 1)));
    const items = await timeline(rw, sid);
    assert.equal(new Set(items.map(i => i.sequence)).size, items.length);
    const receipts = items.filter(i => i.type === 'approval.received').map(i => i.action);
    assert.deepEqual(receipts, [review.action]);
    return {states, connects, sequences, pageAfter:String(page.next_after), last:String(last.last_sequence), receipts};
  } finally { sub.close(); rw.close(); }
}

async function raceCase(create, options, sid, setup, seed) {
  const a = create(options);
  let winner, posts = 0;
  const b = create({...options, async fetch(url, init) {
    if (init.method === 'POST') {
      posts++;
      assert(url.endsWith('/actions') && winner);
      // B already re-read its basis. Commit A before releasing B's actual POST.
      const result = await a.actions.submit(winner, approve);
      assert.equal(result.state, 'registered');
    }
    return fetch(url, init);
  }});
  try {
    const photo = await setup.photo(seed);
    const supplied = await a.actions.submit(await decision(a, sid, 'supply_photo'),
      {action:'supply_photo', note:'演练补拍', evidence_refs:[photo]});
    assert.equal(supplied.state, 'registered');
    winner = await decision(a, sid, 'approve');
    const old = await decision(b, sid, 'approve');
    const racing = await decision(b, sid, 'approve');
    const conflict = await b.actions.submit(racing, approve);
    assert.equal(conflict.state, 'rejected');
    assert.equal(conflict.error.status, 409);
    assert.equal(conflict.error.code, 'STALE_ACTION_CONTEXT');
    assert.equal(posts, 1);
    const racePosts = posts;
    const stale = await b.actions.submit(old, approve);
    assert.equal(stale.state, 'stale');
    assert.equal(posts - racePosts, 0);
    const receipts = (await timeline(a, sid)).filter(i => i.type === 'approval.received' && i.action === 'approve');
    assert.equal(receipts.length, 1);
    return {stale:stale.state, stalePosts:posts - racePosts, racePosts, status:conflict.error.status,
      code:conflict.error.code, approvals:receipts.length};
  } finally { a.close(); b.close(); }
}

// Simulate a busy store once on the first receipt check after a lost 202.
// Serve the retry and any later requests normally, including the replay refresh.
function busyAfterSubmit() {
  let submitted = false, served = false;
  return {intercept(req, res, route) {
    if (req.method === 'POST' && req.url.endsWith('/actions')) submitted = true;
    if (submitted && !served && req.method === 'GET' && req.url.endsWith('/overview')) {
      served = true;
      return res.writeHead(503, {'Content-Type':'application/json',
        'X-Request-ID':crypto.randomUUID().replaceAll('-', ''),
        'X-RoadWatch-Error-Code':'STORAGE_BUSY', 'X-RoadWatch-Recovery':'RETRY_LATER'})
        .end(JSON.stringify({error:'Storage busy'}));
    }
    return route();
  }};
}

function verifyReceiptReads(reads, attempts, responses, busy, postId) {
  // Only a trusted, transient overview error can precede the three successful GETs.
  const retries = attempts.length - 3;
  assert(retries >= 0 && retries <= 2);
  if (busy) {
    assert.equal(retries, 1);
    assert.equal(attempts[0].code, 'STORAGE_BUSY');
  }
  assert.deepEqual(reads, [...Array(retries).fill('overview'), 'overview', 'session', 'stream']);
  assert.deepEqual(attempts.map(t => [t.status, t.requestId, t.code, t.recovery]), responses);
  const ids = new Set([postId]);
  const operations = {overview:'getSwarmOverview', session:'getSwarmSession', stream:'getSwarmStream'};
  for (const [i, trace] of attempts.entries()) {
    const {requestId, code} = trace;
    assert.match(requestId, /^[a-f0-9]{32}$/);
    assert(!ids.has(requestId));
    ids.add(requestId);
    const retry = i < retries;
    if (retry) assert(['STORAGE_BUSY', 'CHECK_TIMEOUT'].includes(code));
    assert.deepEqual(trace, {operationId:operations[reads[i]], attempt:i <= retries ? i + 1 : 1,
      requestId, status:retry ? 503 : 200, kind:retry ? 'http' : null,
      code:retry ? code : null, recovery:retry ? 'RETRY_LATER' : null});
  }
}

async function lostCase(create, options, sid, pending, busy) {
  const posts = [], reads = [], attempts = [], responses = [], accepted = [];
  const base = options.baseURL + '/api/swarm/sessions/' + sid;
  let checking;
  const rw = create({...options, async fetch(url, init) {
    if (checking) {
      assert.equal(init.method, 'GET');
      const operation = checking.get(url);
      reads.push(operation);
      assert(operation, 'Unexpected receipt check URL');
      const response = await fetch(url, init);
      const {headers} = response;
      responses.push([response.status, headers.get('X-Request-ID'),
        headers.get('X-RoadWatch-Error-Code'), headers.get('X-RoadWatch-Recovery')]);
      return pending && operation === 'stream' ? withholdReceipt(response) : response;
    }
    if (init.method === 'POST') {
      assert.equal(url, base + '/actions');
      posts.push(init.body);
      if (posts.length === 1) return truncate(url, init, accepted);
    }
    return fetch(url, init);
  }});
  const reopened = create(options);
  try {
    const result = await rw.actions.submit(await decision(rw, sid, review.action), review);
    assert.equal(result.state, 'check_result');
    assert.equal(result.error.status, 202);
    assert.deepEqual(accepted, [result.error.requestId]);
    const {submission} = result;
    assert.equal(JSON.parse(posts[0]).action_id, submission.id);
    await assert.rejects(reopened.actions.check(submission), {kind:'input'});
    await assert.rejects(reopened.actions.replay({...submission}, {confirmed:true}), {kind:'input'});
    checking = new Map([[base + '/overview', 'overview'], [base, 'session'],
      [base + '/stream?after=' + submission.after, 'stream']]);
    const checked = await rw.actions.check(submission, {onTrace:t => attempts.push(t)});
    checking = undefined;
    assert.equal(checked.state, pending ? 'check_result' : 'registered');
    if (pending) assert.equal(checked.error.kind, 'network');
    verifyReceiptReads(reads, attempts, responses, busy, result.error.requestId);
    assert.equal(posts.length, 1);
    if (pending) {
      await assert.rejects(rw.actions.replay(submission, {confirmed:false}), {kind:'input'});
      const replay = rw.actions.replay(submission, {confirmed:true});
      await assert.rejects(rw.actions.replay(submission, {confirmed:true}), {kind:'input'});
      assert.equal((await replay).state, 'registered');
      assert.equal(posts.length, 2);
      assert(posts[0] === posts[1], '重放字节变化');
    }
    await assert.rejects(rw.actions.replay(submission, {confirmed:true}), {kind:'input'});
    const receipts = (await timeline(reopened, sid)).filter(i => i.type === 'approval.received');
    assert.deepEqual(receipts.map(i => i.action), [review.action]);
    return {lost:result.error.status, requestId:result.error.requestId, checked:checked.state,
      originalPosts:1, reads, attempts, replayPosts:posts.length - 1, sameBytes:pending ? posts[0] === posts[1] : null,
      receipts:receipts.length};
  } finally { rw.close(); reopened.close(); }
}

export async function verifyScenarios(create, provider, signal) {
  const rows = {};
  const local = {auth:'local_trusted'};
  for (const [id, mode] of Object.entries({S01:'empty', S02:'disabled', S03:'outage', S04:'token',
    S05:'token', S06:'token', proof:'token', pending:'token'})) {
    signal?.throwIfAborted();
    const busy = provider === 'mock' && id === 'pending';
    const service = await host(provider, mode, busy ? busyAfterSubmit() : {});
    const {url, token} = service;
    try {
      signal?.throwIfAborted();
      if (mode !== 'token') {
        const data = rows[id] = await probe(create, url, local);
        assert.deepEqual(data.roles, roles);
        assert.equal(data.hardware, 'untested');
        assert.equal(data.statuses.length, 6);
        if (id === 'S01') {
          assert.equal(data.code, 0);
          assert.deepEqual(data.team, {sessions:0, pending:0});
          assert.equal(data.model, 'unknown');
        } else if (id === 'S02') {
          assert.equal(data.code, 2);
          assert.equal(data.reason, 'LIVE_DISABLED');
          assert(data.replay && data.team === null);
        } else {
          assert.equal(data.code, 1);
          assert.equal(data.reason, 'CHECK_FAILED');
          assert.equal(data.statuses[2], 503);
          assert.equal(data.statuses[3], 503);
          const offline = await probe(create, await unusedURL(), local);
          assert.equal(offline.code, 1);
          assert.deepEqual(offline.statuses, [null]);
          assert.equal(offline.team, null);
          data.offline = offline.statuses;
        }
      } else if (id === 'S04') {
        const denied = await probe(create, url, {auth:'token', token:'invalid'});
        const origin = await probe(create, url, {auth:'token', token}, true);
        for (const row of [denied, origin]) {
          assert.equal(row.code, 3);
          assert.deepEqual(row.statuses, [200, 200, 403]);
        }
        assert.equal(denied.last, 'AUTH_REQUIRED');
        assert.equal(origin.last, 'ORIGIN_REJECTED');
        rows.S04 = {denied, origin};
      } else {
        const options = {auth:'token', baseURL:url, token, signal};
        const setup = fixtures(url, {Authorization:'Bearer ' + token});
        const {seed, sid} = await session(create, options, setup);
        if (id === 'S05') rows.S05 = await streamCase(create, options, sid);
        else if (id === 'S06') rows.S06 = await raceCase(create, options, sid, setup, seed);
        else (rows.S07 ??= {})[id] = await lostCase(create, options, sid, id === 'pending', busy);
      }
    } finally { await service.close(); }
    // A fresh listener must be able to bind the exact address after shutdown.
    assert.equal(await unusedURL(Number(new URL(url).port)), url);
  }
  return rows;
}
