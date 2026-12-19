import {readFileSync} from 'node:fs';
import {check, digest, fields, integer, interval, queryNumber, readJson, send, text} from './mock-http.mjs';

export const robotId = 'TRON1-01';
export const seedEvidenceId = 'EV-00000000000000000000000000000001';
export const seedEventId = 'EVT-API-000000000001';
export const evidenceId = /^EV-[0-9A-F]{32}$/;
export const categories = {
  lining_crack: '衬砌裂缝', water_leak: '渗漏水', lining_damage: '衬砌破损',
  road_obstacle: '路面障碍物', fire_facility: '消防设施异常', lighting: '照明设施异常',
  evacuation_passage: '疏散通道异常',
  environment_anomaly: '环境异常',
  equipment_overtemperature: '设备温度异常',
  electrical_anomaly: '电气异常',
  meter_reading_anomaly: '仪表读数异常',
  indicator_anomaly: '机柜指示灯异常',
  other: '其他异常',
};
export const risks = {unassessed: '未评估', low: '低', medium: '中', high: '高'};
const annotationSizes = {mission_id: 100, inspection_point_id: 100, category: 32,
  description: 800, risk_level: 16, reported_by: 64};
const image = readFileSync(new URL('../../roadwatch_evaluation/fixtures/grate.jpg', import.meta.url));
const imageDigest = digest(image);
const imageMime = 'image/jpeg';
const photoTime = '2026-01-01T00:00:12.000Z';
const topic = '/mock/camera';
const frameHeader = Buffer.alloc(5);
frameHeader[0] = 1;
frameHeader.writeUInt32BE(image.length, 1);
const frame = Buffer.concat([frameHeader, image]);
const heartbeat = Buffer.alloc(5);

function category(value, choices) {
  return typeof value === 'string' && Object.hasOwn(choices, value);
}

function annotate(body, report = false) {
  fields(body, Object.keys(annotationSizes));
  const values = {};
  for (const [key, value] of Object.entries(body)) {
    check(value === null || typeof value === 'string' && value.length <= annotationSizes[key]);
    values[key] = value === null ? null : value.trim() || (key === 'description' ? '' : null);
  }
  check(values.category == null || category(values.category, categories), '请选择有效的异常类别');
  check(values.risk_level == null || category(values.risk_level, risks), '请选择有效的初步风险等级');
  if (report) check(['inspection_point_id', 'category', 'description', 'risk_level'].every(key => values[key]),
    '上报前需填写巡检点位、异常类别、异常描述和初步风险等级');
  return values;
}

function upload(value) {
  const match = typeof value === 'string' && /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(value);
  check(match, 'invalid image data URL');
  const [, kind, encoded] = match;
  const data = Buffer.from(encoded, 'base64');
  check(data.length && data.length <= 3_200_000 && data.toString('base64') === encoded, 'invalid base64');
  const valid = {
    jpeg: data.subarray(0, 3).equals(Buffer.from([255, 216, 255])),
    png: data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    webp: data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP',
  };
  check(valid[kind], 'image header does not match MIME type');
  return value;
}

function chartUpdate(body) {
  fields(body, ['action', 'charts', 'revision', 'force']);
  const {action = 'update', charts = {}, revision, force = false} = body;
  check(['update', 'reset'].includes(action), 'action must be update or reset');
  check(typeof force === 'boolean' && (revision === undefined || integer(revision)),
    'force must be a boolean and revision a nonnegative integer');
  fields(charts, ['day', 'week', 'radar']);
  check(action === 'reset' || Object.keys(charts).length, 'update requires at least one chart');
  for (const [key, chart] of Object.entries(charts)) {
    const radar = key === 'radar';
    const series = radar ? ['current', 'previous'] : ['inspections', 'anomalies'];
    const count = radar ? 6 : 7;
    fields(chart, ['labels', ...series]);
    check(Array.isArray(chart.labels) && chart.labels.length === count, 'invalid chart labels');
    chart.labels = chart.labels.map(label => text(label, 20));
    for (const name of series) {
      check(Array.isArray(chart[name]) && chart[name].length === count &&
        chart[name].every(value => integer(value, 0, radar ? 100 : 1_000_000)), 'invalid chart series');
    }
  }
  return {action, charts, revision, force};
}

export function makeEvidence(makeId, stamp) {
  const records = new Map();
  const eventPage = [];
  const eventsById = new Map();
  const legacyEvents = [];
  const locked = new Set();
  let charts = {};
  let revision = 0;

  function capture(values = {}) {
    const evidence_id = makeId('EV', 32, true);
    const time = stamp();
    const record = {
      evidence_id, robot_id: robotId, source_type: 'mock_robot', source_topic: topic,
      capture_requested_at: time, received_at: time, source_capture_time: photoTime,
      mime_type: imageMime, file_size: image.length, sha256: imageDigest,
      file_path: 'mock/' + evidence_id + '.jpg', mission_id: null, inspection_point_id: null,
      location_source: null, category: null, description: '', risk_level: null, reported_by: null,
      event_id: null, reported_at: null, status: 'captured', image_url: '/api/evidence/' + evidence_id + '/image',
      ...values,
    };
    if (record.inspection_point_id) record.location_source = 'manual';
    records.set(evidence_id, record);
    return record;
  }

  function report(record, values) {
    Object.assign(record, values, {location_source: 'manual',
      event_id: makeId('EVT-API', 12, true), reported_at: stamp(), status: 'reported'});
    const {event_id: id, evidence_id, robot_id: source, source_type, inspection_point_id: location,
      reported_at: time, image_url, received_at, description, mission_id, category, risk_level,
      reported_by, location_source} = record;
    const event = {id, evidence_id, source, source_type, location, title: categories[category] + ' · 人工上报',
      time, image_url, received_at, description, mission_id, category, category_label: categories[category],
      risk_level, risk_label: risks[risk_level], reported_by, location_source, status: 'pending_review'};
    eventPage.push({event, managed: !!record.managed, sequence: eventPage.length + 1});
    eventsById.set(id, event);
    return event;
  }

  report(capture(), {mission_id: 'M-04', inspection_point_id: 'P04', category: 'lighting',
    description: '合成演练 · 机电柜指示灯异常，等待人工核对。', risk_level: 'medium', reported_by: '模拟操作席'});

  async function handle(req, res, url, authorized) {
    const path = url.pathname;
    const get = req.method === 'GET';
    if (path === '/api/charts') {
      if (get) return send(res, 200, {revision, charts});
      check(req.method === 'POST', '方法无效', 405);
      const change = chartUpdate(await readJson(req, 4_500_000));
      if (change.revision !== undefined && change.revision !== revision && !change.force) {
        res.errorCode = 'REVISION_CONFLICT';
        return send(res, 409, {revision, charts, error: 'chart revision changed'});
      }
      res.writeStarted = true;
      charts = {...(change.action === 'reset' ? {} : charts), ...change.charts};
      return send(res, 200, {revision: ++revision, charts});
    }
    if (path === '/api/events') {
      if (get) {
        const {searchParams} = url;
        const incremental = searchParams.has('after');
        const cursorError = '事件游标或每页数量无效';
        const after = incremental ? queryNumber(searchParams.get('after'), 0, 0, Number.MAX_SAFE_INTEGER, cursorError) : 0;
        const limit = incremental ? queryNumber(searchParams.get('limit'), 100, 1, 100, cursorError) : eventPage.length;
        const legacyAfter = incremental ? searchParams.get('legacy_after') : null;
        check(legacyAfter === null || /^EVT-API-[0-9A-F]{12}$/.test(legacyAfter), cursorError, 400, 'INVALID_CURSOR');
        const legacyStart = legacyEvents.findIndex(event => event.id === legacyAfter) + 1;
        const remaining = eventPage.filter(entry => !entry.managed && entry.sequence > after);
        const page = remaining.slice(0, limit);
        const events = [...legacyEvents.slice(legacyStart), ...page.map(entry => entry.event)];
        events.sort((left, right) => (left.time_utc ?? left.time).localeCompare(right.time_utc ?? right.time));
        return send(res, 200, {mode: page.length || after ? 'mixed' : 'demo', events, ...(incremental && {
          next_cursor: remaining.length > limit ? page.at(-1).sequence : Math.max(after, eventPage.length),
          legacy_cursor: legacyEvents.at(-1)?.id ?? null, has_more: remaining.length > limit,
        })});
      }
      check(req.method === 'POST', '方法无效', 405);
      const {evidence_id, ...body} = await readJson(req, 4_500_000);
      if (evidence_id !== undefined) {
        check(typeof evidence_id === 'string' && evidenceId.test(evidence_id), '证据编号无效', 400, 'INVALID_EVIDENCE');
        const values = annotate(body, true);
        const record = records.get(evidence_id);
        check(record, '证据不存在', 404, 'NOT_FOUND');
        check(!record.managed && !locked.has(evidence_id), '证据已锁定', 409, 'EVIDENCE_CONFLICT');
        const prior = record.event_id;
        if (prior) check(Object.entries(values).every(([key, value]) => record[key] === value),
          '该证据已用其他登记内容上报', 409, 'EVIDENCE_CONFLICT');
        res.writeStarted = true;
        const event = prior ? eventsById.get(prior) : report(record, values);
        return send(res, prior ? 200 : 201, {id: event.id, status: 'accepted', event, mode: 'mock'});
      }
      const id = makeId('EVT-API', 12, true);
      const time_utc = stamp();
      res.writeStarted = true;
      legacyEvents.push({id, time_utc, time: time_utc.slice(0, 19).replace('T', ' '),
        source: text(body.source ?? robotId, 64), location: text(body.location ?? 'ST-01 · 待确认点位', 100),
        title: text(body.title ?? '新上报图片 · 待分析', 120), image: upload(body.image)});
      if (legacyEvents.length > 20) legacyEvents.shift();
      return send(res, 201, {id, status: 'accepted', mode: 'demo'});
    }
    if (path === '/api/evidence' && get) {
      const message = 'limit 或 offset 无效';
      const limit = queryNumber(url.searchParams.get('limit'), 50, 1, 100, message);
      const offset = queryNumber(url.searchParams.get('offset'), 0, 0, 2 ** 31 - 1, message);
      const evidence = [...records.values()].reverse().filter(record => !record.managed);
      return send(res, 200, {evidence: evidence.slice(offset, offset + limit), categories, risk_levels: risks});
    }
    const match = /^\/api\/evidence\/(EV-[0-9A-F]{32})(\/image)?$/.exec(path);
    check(match, 'evidence not found', 404, 'NOT_FOUND');
    const [, id, original] = match;
    const record = records.get(id);
    check(record && (authorized() || !record.managed), '证据不存在', 404, 'NOT_FOUND');
    if (get) return original ? send(res, 200, image, imageMime) : send(res, 200, record);
    check(!original && req.method === 'PATCH', 'not found', 404, 'NOT_FOUND');
    const values = annotate(await readJson(req, 8192));
    check(!record.event_id && !record.managed && !locked.has(id), '证据已锁定', 409, 'EVIDENCE_CONFLICT');
    res.writeStarted = true;
    Object.assign(record, values, {location_source: (values.inspection_point_id === undefined ?
      record.inspection_point_id : values.inspection_point_id) ? 'manual' : null});
    return send(res, 200, record);
  }

  function serveRobot(req, res, url, authorized) {
    const {pathname: path} = url;
    const status = {
      id: robotId, name: 'TRON1', enabled: true, source: 'mock', state: 'live',
      http_reachable: true, status_checked_at: photoTime, camera_fresh: true, gateway_frame_fresh: true,
      max_frame_age_s: 3, stream_state: 'streaming', fps: 2, codec: 'jpeg', frames: 1, rejected: 0,
      frame_bytes: image.length, received_at: photoTime, age_s: 0, topic, ros_version: null,
      source_status: {topic, fresh: true}, reconnects: 0, retry_in_s: null, status_error: '', stream_error: '',
    };
    const get = req.method === 'GET';
    if (path === '/api/robots' && get) return send(res, 200, {robots: [status]});
    const endpoint = new RegExp('^/api/robots/' + robotId + '/(status|frame|stream|capture)$').exec(path)?.[1];
    if (endpoint === 'status' && get) return send(res, 200, status);
    check(endpoint && (get ? endpoint !== 'capture' : endpoint === 'capture' && req.method === 'POST'),
      'robot or endpoint not found', 404, 'NOT_FOUND');
    check(authorized(), '现场相机需要操作员授权', 403, res.denial);
    if (endpoint === 'capture') {
      check(req.headers['x-roadwatch-capture'] === '1', '缺少抓拍请求头', 403, 'CAPTURE_HEADER_REQUIRED', 'capture_origin');
      check(['0', undefined].includes(req.headers['content-length']) && !req.headers['transfer-encoding'],
        '抓拍接口需要空请求体');
      res.writeStarted = true;
      return send(res, 201, capture());
    }
    if (endpoint === 'frame') return send(res, 200, image, imageMime,
      {'X-Frame-Sequence': '1', 'X-Frame-Received-At': photoTime});
    res.writeHead(200, {'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store, no-transform',
      'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no'});
    res.write(frame);
    interval(res, () => {
      if (!authorized()) return res.end();
      if (!res.writableNeedDrain) res.write(Buffer.concat([heartbeat, frame]));
    }, 500);
  }

  return {intact: record => record.sha256 === digest(image), records, eventsById, locked, capture, report, handle, serveRobot};
}
