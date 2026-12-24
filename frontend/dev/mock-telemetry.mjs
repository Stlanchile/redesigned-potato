// Instance-local synthetic time series. No network, device, Swarm or dispatch calls.
import {randomBytes} from 'node:crypto';
import {canonical, check, fields, integer, query, readJson, send} from './mock-http.mjs';
import {robotId} from './mock-evidence.mjs';
import {catalog} from './mock-spatial.mjs';

const units = {ch4:'%LEL', o2:'%VOL', co:'ppm', h2s:'ppm', thermal:'°C'};
const keys = [...Object.keys(units), 'rgb1', 'rgb2'];
const alertID = /^TEL-[a-f0-9]{32}$/;
const review = /^\/api\/telemetry\/alerts\/(TEL-[a-f0-9]{32})\/reviews$/;
const iso = ms => new Date(ms).toISOString();
const valid = (s, re) => typeof s === 'string' && re.test(s);
const found = value => check(value, '未找到对应记录', 404, 'NOT_FOUND');
const cursor = ok => check(ok, '分页无效或已过期', 400, 'INVALID_CURSOR');
const verify = ok => check(ok, '任务证据不一致', 409, 'EVIDENCE_CONFLICT');

function instant(s) {
  check(valid(s, /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/)
    && Number.isFinite(Date.parse(s)) && !s.startsWith('0000') &&
    new Date(s.slice(0,10)).toISOString().startsWith(s.slice(0,10)));
  return Date.parse(s);
}

function sample(channel, ms) {
  const rgb = channel.startsWith('rgb'), gas = !rgb && channel !== 'thermal';
  const ttl_seconds = rgb ? 2 : gas ? 15 : 5;
  const value = {ch4:0, o2:20.9, co:31, h2s:.25, thermal:48 + (Math.floor(ms/1000) % 15) / 10}[channel] ?? null;
  const at = iso(ms), unit = units[channel] ?? null;
  return {channel, sampled_at:at, original_time:at, received_at:at, lag_seconds:0, ttl_seconds, value,
    unit, fps:rgb ? 10 : null, module_status:gas ? 'normal' : null, hint:channel === 'co',
    reported_unit:gas ? unit : null, quality:'ok'};
}

function current(key, now) {
  const step = key.startsWith('rgb') ? 100 : key === 'thermal' ? 1000 : 5000;
  const at = Math.floor(now / step) * step;
  return {...sample(key, at), available:true, age_seconds:(now-at)/1000, freshness:'fresh'};
}

function validate(data) {
  const {action, action_id, note, association:a} = data;
  check(valid(action_id, /^[A-Za-z0-9_.:-]{1,100}$/));
  const allowed = ['action', 'action_id'];
  if (action !== 'lookup') {
    check(['note','read','review','link'].includes(action) && integer(data.expected_version, 1));
    allowed.push('expected_version');
    if (action !== 'read') {
      check(typeof note === 'string' && note.trim() && note.isWellFormed() && [...note].length <= 500);
      allowed.push('note');
    }
    if (action === 'link') {
      allowed.push('association');
      fields(a, ['mission_id','incident_id','target_id','mode','observation_id','evidence_id','observed_at']);
      check(valid(a.mission_id, /^MIS-[a-f0-9]{32}$/) && valid(a.incident_id, /^EVT-API-[A-F0-9]{12}$/)
        && valid(a.observation_id, /^OBS-[a-f0-9]{32}$/) && valid(a.evidence_id, /^EV-[A-F0-9]{32}$/)
        && valid(a.target_id, /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/) && ['exercise','field'].includes(a.mode));
      instant(a.observed_at);
    }
  }
  fields(data, allowed);
}

function association(item, a, missions, evidence) {
  const bound = missions.binding(a.incident_id, true);
  const mission = missions.lookup(a.mission_id);
  const photo = evidence.records.get(a.evidence_id);
  verify(bound && mission && photo && item.source.mission_id === a.mission_id &&
    item.source.target_id === a.target_id && a.mode === 'exercise' && bound.catalog_version === catalog.version &&
    ['mission_id','target_id','mode','observation_id','evidence_id','observed_at'].every(k => a[k] === bound[k]) &&
    mission.targets.some(t => t.target_id === a.target_id && t.sequence !== null) &&
    mission.observations.some(o => o.observation_id === a.observation_id && o.result === 'abnormal') &&
    mission.photos.some(p => p.evidence_id === a.evidence_id && p.observation_id === a.observation_id &&
      p.target_id === a.target_id && p.purpose === 'observation' && p.sha256 === photo.sha256) &&
    photo.managed && photo.source_type === 'mock_robot' && photo.robot_id === item.source.robot_id &&
    photo.mission_id === a.mission_id && photo.event_id === a.incident_id && photo.inspection_point_id === a.target_id &&
    evidence.eventsById.get(a.incident_id)?.evidence_id === a.evidence_id && evidence.intact(photo));
  const times = [item.first_seen, a.observed_at, photo.received_at, item.basis?.sampled_at].filter(Boolean).map(Date.parse);
  verify(Math.min(...times) >= Date.parse(mission.activated_at) && Math.max(...times)-Math.min(...times) <= 300000 &&
    (!mission.ended_at || Math.max(...times) <= Date.parse(mission.ended_at)));
  return {...a, robot_id:photo.robot_id, sha256:photo.sha256, catalog_version:catalog.version,
    photo_at:photo.received_at, photo_clock:'received_at'};
}

export function makeTelemetry({now, missions, evidence, missionId}) {
  const source = {source_id:'mock-station', generation:null, origin:'synthetic', purpose:'exercise',
    robot_id:robotId, mission_id:missionId ?? null, target_id:missionId ? 'P04-SENSOR' : null};
  const publicSource = {...source,mission_id:null,target_id:null};
  const pending = new Map(), receipts = new Map(), pages = new Map();
  const alarms = ['co','smoke','thermal'];
  const first = now();
  for (const channel of alarms) {
    // A pending browser receipt must not name another episode after a restart.
    const alert_id = 'TEL-'+randomBytes(16).toString('hex');
    const basis = channel === 'smoke' ? null : current(channel, first);
    const quality = basis ? 'fresh' : 'status_only';
    const state = 'reported', signals = ['linkage'];
    pending.set(alert_id, {alert_id, source, channel, state, signals, quality, basis, version:1, recording:true, buzzer:false,
      first_seen:iso(first), last_seen:iso(first), reviewed_at:null, read_at:null, association:null,
      changes:[{version:1, at:iso(first), action:'upstream', action_id:null, operator:null, note:null,
        state, signals, quality, recording:true, buzzer:false}]});
  }

  function latest() {
    const ms = now(), at = iso(ms);
    return {as_of:at, enabled:true, provider:'mock', source:publicSource, link:'connected', last_poll:at, last_success:at,
      recording:true, controls:{alarms, alarms_complete:true, buzzer:false, gimbal:false, pending:false, centering:false},
      channels:Object.fromEntries(keys.map(key => [key, current(key, ms)]))};
  }

  function history(params) {
    const key = params.channel;
    check(Object.hasOwn(units, key));
    const end = params.end === undefined ? now() : instant(params.end);
    const start = params.start === undefined ? end-86400000 : instant(params.start);
    check(start < end && end-start <= 86400000);
    const items = [], step = key === 'thermal' ? 1000 : 5000;
    const head = Math.floor(now() / step) * step;
    const gap = (Math.floor(first / step)-12)*step;
    for (let i=0; i<60; i++) {
      const ms = head - i*step;
      if (ms > end || (ms===gap ? ms+step : ms) < start) continue;
      const at = iso(ms);
      if (ms === gap) items.push({kind:'gap', at, ended_at:iso(ms+step), reason:'offline', sampled_at:null});
      else items.push({kind:'sample', at, sample:sample(key, ms)});
    }
    return {channel:key, start:iso(start), end:iso(end), source:publicSource, items};
  }

  function alerts(params) {
    check([undefined,'true','false'].includes(params.pending));
    const observed = iso(now());
    const all = [...pending.values()].reverse().map(a=>({...a,last_seen:observed}));
    const pending_count = all.filter(a => !a.reviewed_at).length;
    if (params.alert_id !== undefined) {
      check(alertID.test(params.alert_id) && params.pending === undefined);
      const item = all.find(a=>a.alert_id===params.alert_id);
      found(item);
      return {source:publicSource, pending_count, items:[structuredClone(item)]};
    }
    const items = all.filter(a => params.pending === undefined || String(!a.reviewed_at) === params.pending)
      .map(a => ({...a, changes:a.changes.slice(0,5)}));
    return {source:publicSource, pending_count, items};
  }

  function listing(url, series) {
    const {cursor:token, limit:size = series?'100':'20', ...params} = query(url,
      ['cursor','limit', ...series ? ['channel','start','end'] : ['pending','alert_id']]);
    const limit = Number(size);
    cursor(/^[1-9][0-9]{0,2}$/.test(size) && limit <= (series ? 500 : 50));
    const binding = canonical([series, params, limit]);
    let page;
    if (token !== undefined) {
      const saved = pages.get(token);
      cursor(saved && saved.binding === binding && saved.expiry > now());
      page = structuredClone(saved.remaining);
    } else {
      page = series ? history(params) : alerts(params);
    }
    const list = params.alert_id ? page.items[0].changes : page.items;
    let next_cursor = null;
    if (list.length > limit) {
      next_cursor = randomBytes(24).toString('base64url');
      const rest = list.splice(limit);
      const remaining = params.alert_id ? {...page, items:[{...page.items[0], changes:rest}]} : {...page, items:rest};
      pages.set(next_cursor, {binding, expiry:now()+300000, remaining:structuredClone(remaining)});
      if (pages.size > 512) pages.delete(pages.keys().next().value);
    }
    return {...page, next_cursor};
  }

  function apply(id, data, res) {
    validate(data);
    const {action, action_id} = data;
    const old = receipts.get(action_id);
    if (action === 'lookup') {
      found(old && old.value.alert_id === id);
      return old.value;
    }
    const raw = canonical([id, data]);
    if (old) {
      check(old.raw === raw, '操作编号已用于其他请求', 409, 'ACTION_ID_CONFLICT');
      return old.value;
    }
    const item = pending.get(id);
    found(item);
    check(item.version === data.expected_version, '复核记录已变化', 409, 'REVISION_CONFLICT');
    check(!(action === 'read' && item.read_at || action === 'review' && item.reviewed_at ||
      action === 'link' && item.association), '操作已完成', 409, 'STATE_CONFLICT');
    const link = action === 'link' ? association(item, data.association, missions, evidence) : null;
    res.writeStarted = true;
    const at = iso(now());
    if (action === 'read') item.read_at = at;
    if (['review','link'].includes(action)) item.reviewed_at ??= at;
    if (link) item.association = link;
    const change = {action, at, action_id, version:++item.version, note:data.note ?? null, operator:'部署授权操作席',
      state:item.state, signals:item.signals, quality:item.quality, recording:item.recording, buzzer:item.buzzer};
    item.changes.unshift(change);
    const value = {alert_id:id, change, association:item.association};
    receipts.set(action_id, {raw, value});
    return value;
  }

  return async function telemetry(req, res, url) {
    let value;
    const path = url.pathname, match = review.exec(path);
    if (req.method === 'GET' && path === '/api/telemetry/latest') {
      check(!url.search);
      value = latest();
    } else if (req.method === 'GET' && ['/api/telemetry/history','/api/telemetry/alerts'].includes(path)) {
      value = listing(url, path.endsWith('/history'));
    } else if (req.method === 'POST' && match) {
      check(!url.search && !req.headers['transfer-encoding']);
      value = apply(match[1], await readJson(req, 8192), res);
    } else found(false);
    return send(res, 200, value, undefined, {'X-RoadWatch-Mock':'true'});
  };
}
