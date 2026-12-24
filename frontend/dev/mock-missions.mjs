import {canonical, check, digest, fields, integer, query, queryNumber, readJson, send, text} from './mock-http.mjs';
import {categories, risks} from './mock-evidence.mjs';
import {catalog} from './mock-spatial.mjs';

const operator = '部署授权操作席';
const missionPattern = /^MIS-[a-f0-9]{32}$/;
const route = /^\/api\/missions(?:\/(catalog|follow-ups)|\/(MIS-[a-f0-9]{32})(?:\/(actions|observations|captures|incidents|history|report))?)?$/;
const {version: catalog_version, sections, assets} = catalog;
const targets = [...sections.map(section => ({target_id: section.point_id, name: section.name,
  kind: 'point', provenance: 'existing', point_id: section.point_id})), ...assets.map(asset => ({
  target_id: asset.id, name: asset.name, kind: 'asset', provenance: asset.provenance,
  point_id: sections.find(section => section.id === asset.section_id).point_id,
}))];
const knownCategories = new Set(Object.keys(categories));
const knownRisks = new Set(Object.keys(risks));
const methods = ['actions', 'captures', 'observations', 'incidents'];

function getTarget(mode, id) {
  const result = targets.find(target => target.target_id === id && (mode === 'exercise' || target.provenance !== 'demo'));
  check(result, '目标不在此类巡检的目录中');
  return result;
}

function coverage(mission) {
  const planned = mission.targets.filter(target => target.sequence !== null);
  const covered = planned.filter(t => mission.observations.some(o => o.target_id === t.target_id)).length;
  return {covered, planned: planned.length, missed: planned.length - covered};
}

function list(value = []) {
  check(Array.isArray(value) && value.length <= 100 && new Set(value).size === value.length &&
    value.every(item => typeof item === 'string'), '关联编号列表无效或重复');
  return value;
}

function newestObservation(a, b) {
  return b.observed_at.localeCompare(a.observed_at) || b.recorded_at.localeCompare(a.recorded_at);
}

export function makeMissions(evidence, makeId, stamp, knowledge) {
  const missions = new Map();
  const followUps = new Map();
  const receipts = new Map();
  let getSession = () => null;

  function get(mid) {
    const mission = missions.get(mid);
    check(mission, '巡检任务不存在', 404, 'NOT_FOUND');
    return mission;
  }

  function photoInfo(photo) {
    const record = evidence.records.get(photo.evidence_id);
    const {source_capture_time, received_at, capture_requested_at, file_size, source_type, robot_id,
      event_id, reported_at, image_url} = record;
    return {...photo, source_capture_time, received_at, capture_requested_at, file_size, source_type, robot_id,
      event_id, reported_at, image_url, attached_to: evidence.locked.has(photo.evidence_id) ? photo.feedback_for : null};
  }

  function binding(eventId, currentOnly = false) {
    for (const mission of missions.values()) {
      const record = mission.incidents.find(item => item.event_id === eventId);
      if (!record) continue;
      const observation = mission.observations.find(o => o.observation_id === record.observation_id);
      if (currentOnly && observation.superseded_by) return null;
      return {mission_id: mission.mission_id, mode: mission.mode, catalog_version: mission.catalog_version,
        target_id: observation.target_id, observation_id: observation.observation_id,
        observed_at: observation.observed_at, category: observation.category, evidence_id: record.evidence_id};
    }
    return null;
  }

  function feedbackMatch(mid, ref, eventId) {
    return get(mid).photos.some(photo => photo.evidence_id === ref && photo.feedback_for === eventId);
  }

  function publicMission(mission) {
    const {mission_id, title, mode, catalog_version, status, created_at, activated_at, ended_at, revision} = mission;
    return {mission_id, title, mode, catalog_version, status, created_at, activated_at, ended_at, revision,
      operator, coverage: coverage(mission)};
  }

  function allFollowUps(mid) {
    return [...followUps.values()].filter(item => !mid || item.mission_id === mid ||
      item.links.some(link => link.mission_id === mid));
  }

  function detail(mission) {
    const observations = structuredClone(mission.observations);
    return {...publicMission(mission), targets: mission.targets.map(target => ({...target,
      planned: target.sequence !== null, covered: observations.some(o => o.target_id === target.target_id)})),
    observations, lesson_choices:mission.choices || [], evidence: mission.photos.map(photoInfo),
    incidents: mission.incidents.map(record => {
      const session = getSession(record.event_id);
      return {...record, sensor: null, spatial: null, hazard_verification: 'unverified', session_id: session?.session_id ?? null,
        session_status: session?.status ?? 'not_started',
        order: session?.work_order ? {order_id: session.work_order.order_id, version: session.work_order_version,
          status: session.work_order.status, accepted: session.work_order.status === 'resolved'} : null,
        report: session?.report_id ? {report_id: session.report_id} : null};
    }), follow_ups: allFollowUps(mission.mission_id), hazard_verification: 'unverified'};
  }

  function plan(mission, body, explicitFollowUps) {
    check(Array.isArray(body.targets) && body.targets.length, '请选取至少一个不重复的目录目标');
    const planned = body.targets.map((item, index) => {
      fields(item, ['target_id', 'requirement']);
      const {target_id, name} = getTarget(mission.mode, item.target_id);
      return {target_id, name, sequence: index + 1, requirement: text(item.requirement, 300)};
    });
    const ids = new Set(planned.map(item => item.target_id));
    check(ids.size === planned.length, '巡检目标重复');
    const existing = allFollowUps(mission.mission_id).filter(item =>
      item.links.some(link => link.mission_id === mission.mission_id));
    const requested = list(body.follow_up_ids ?? existing.map(item => item.follow_up_id));
    const associations = requested.map(fid => {
      const item = followUps.get(fid);
      check(item && !item.reviewed_at && item.mode === mission.mode && item.mission_id !== mission.mission_id &&
        ids.has(item.target_id), '请在新计划中选入原目标', 409, 'STATE_CONFLICT');
      return item;
    });
    for (const item of existing) {
      if (explicitFollowUps || !requested.includes(item.follow_up_id)) {
        item.links = item.links.filter(link => link.mission_id !== mission.mission_id);
      }
    }
    for (const item of associations) associate(item, mission, stamp());
    mission.targets = planned;
  }

  function associate(item, mission, at) {
    if (!item.links.some(link => link.mission_id === mission.mission_id)) {
      item.links.push({mission_id: mission.mission_id, linked_at: at});
    }
  }

  function ensureTarget(mission, key, name) {
    if (!mission.targets.some(target => target.target_id === key)) {
      mission.targets.push({target_id: key, name, requirement: null, sequence: null});
    }
  }

  function addFollowUp(mission, target_id, reason, at, observation_id = null, event_id = null, order_id = null) {
    const follow_up_id = makeId('FU');
    followUps.set(follow_up_id, {follow_up_id, mission_id: mission.mission_id, target_id, reason,
      created_at: at, observation_id, event_id, order_id, mode: mission.mode, catalog_version: mission.catalog_version, links: [],
      reviewed_at: null, reviewed_observation_id: null, outcome: null, reviewer: null});
  }

  function close(mission, body, at) {
    fields(body, ['action', 'reason']);
    const before = detail(mission);
    const missed_targets = before.targets.filter(t => t.planned && !t.covered).map(t => t.target_id);
    check(!missed_targets.length || body.reason?.trim?.(), '存在未巡检目标，请填写结束原因', 409, 'STATE_CONFLICT');
    const reason = body.reason ? text(body.reason, 800) : '';
    mission.status = 'closed';
    mission.ended_at = at;
    for (const target of missed_targets) addFollowUp(mission, target, 'missed', at);
    for (const observation of mission.observations) {
      if (observation.result !== 'abnormal' || observation.superseded_by) continue;
      const incident = before.incidents.find(i => i.observation_id === observation.observation_id);
      addFollowUp(mission, observation.target_id, 'abnormal', at, observation.observation_id, incident?.event_id);
    }
    for (const {target_id, observation_id, event_id, order} of before.incidents) {
      if (order && !order.accepted) addFollowUp(mission, target_id, 'maintenance', at, observation_id, event_id, order.order_id);
    }
    const snapshot = structuredClone({...detail(mission), revision: mission.revision + 1, missed_targets,
      reason, generated_at: at, follow_ups: allFollowUps(mission.mission_id).filter(item => !item.reviewed_at)});
    const sha256 = digest(canonical(snapshot));
    mission.report = {snapshot, sha256};
    return {report_sha256: sha256};
  }

  function historyScope(mission, target_id, current) {
    const reference_time = current?.observed_at ?? new Date().toISOString();
    const sameScope = item => item.mission_id !== mission.mission_id && item.mode === mission.mode &&
      item.catalog_version === mission.catalog_version;
    const prior = [...missions.values()].filter(sameScope)
      .flatMap(item => {
        const corrected = new Set(item.observations.filter(o => o.supersedes && o.recorded_at <= reference_time)
          .map(o => o.supersedes));
        return item.observations.filter(o => o.target_id === target_id && o.provenance === mission.mode &&
          o.observed_at <= reference_time && o.recorded_at <= reference_time && !corrected.has(o.observation_id))
          .map(o => ({...o, title: item.title, superseded_by: null}));
      }).sort(newestObservation);
    const recent = prior.filter(item => Date.parse(reference_time) - Date.parse(item.observed_at) <= 30 * 86400_000);
    const sameCategory = recent.filter(item => item.result === 'abnormal' && item.category === current?.category);
    const recurrence = current?.category && current.category !== 'other' ? {
      recurring: sameCategory.length > 0, category: current.category, occurrences: sameCategory.length + 1,
      distinct_missions: new Set(sameCategory.map(o => o.mission_id)).size + 1, days: 30,
      dates: [...new Set([...sameCategory.map(o => o.observed_at.slice(0, 10)), reference_time.slice(0, 10)])].sort(),
    } : null;
    return {reference_time, prior, recent, recurrence, sameScope};
  }

  function agentHistory(record) {
    const {mission_id, target_id, observed_at} = record;
    const {recent, recurrence, sameScope} = historyScope(get(mission_id), target_id, record);
    const ids = new Set(recent.map(o => o.observation_id));
    const events = [...missions.values()].flatMap(m => m.incidents)
      .filter(i => ids.has(i.observation_id) && i.reported_at <= observed_at)
      .sort((a,b) => b.reported_at.localeCompare(a.reported_at));
    const pending = events.slice(0, 30).some(i => {
      const order = getSession(i.event_id, observed_at)?.work_order;
      return order && order.status !== 'resolved';
    });
    return {historical: true, recurrence, truncated: recent.length > 12,
      observations: recent.slice(0, 12).map(({observed_at, result, category}) =>
        ({date: observed_at.slice(0, 10), result, category})),
      outstanding_work: pending ? true : events.length > 30 ? null : false,
      outstanding_follow_up: [...followUps.values()].some(f => sameScope(f) && f.target_id === target_id &&
        f.created_at <= observed_at && (!f.reviewed_at || f.reviewed_at > observed_at)),
      hazard_verification: 'unverified'};
  }

  function readHistory(mission, params) {
    const {target_id, observation_id, offset, current_evidence_id, previous_evidence_id} = params;
    getTarget(mission.mode, target_id);
    const size = 50;
    const start = queryNumber(offset ?? null, 0, 0, 2 ** 31 - 1, '分页参数无效');
    const current = mission.observations.filter(o => o.target_id === target_id && !o.superseded_by &&
      (observation_id === undefined || o.observation_id === observation_id)).sort(newestObservation)[0];
    check(observation_id === undefined || current, '观察不属于此目标或已更正');
    const {reference_time, prior, recurrence} = historyScope(mission, target_id, current);
    const observations = prior.slice(start, start + size).map(o => ({
      ...o, evidence: missions.get(o.mission_id).photos.filter(photo => photo.observation_id === o.observation_id &&
        photo.purpose === 'observation').map(photoInfo),
    }));
    const precedents = [];
    if (mission.mode==='exercise' && current?.result==='abnormal' && current.category!=='other') {
      for (const o of prior.slice(0,50)) {
        const source=get(o.mission_id);
        if (source.status!=='closed' || o.category!==current.category ||
            source.observations.some(item=>item.supersedes===o.observation_id)) continue;
        for (const event of source.incidents.filter(i=>i.observation_id===o.observation_id)) {
          const session=getSession(event.event_id), order=session?.work_order;
          const item=knowledge?.approved(session?.lesson_id);
          if (!item || item.incident_id!==event.event_id || order?.status!=='resolved' ||
              item.work_order_id!==order.order_id) continue;
          precedents.push({document_id:item.document_id,version:1,body:item.body,event_id:event.event_id,
            mission_id:o.mission_id,order_id:order.order_id,
            feedback:order.receipts.filter(r=>r.action==='feedback').flatMap(r=>r.evidence_refs),
            returns:order.receipts.filter(r=>r.action==='return_for_followup').map(r=>r.note)});
        }
      }
    }
    const result = {precedents, target_id, observation_id: current?.observation_id ?? null, reference_time, observations,
      recurrence, has_more: prior.length > start + size, historical: true};
    if (current_evidence_id !== undefined || previous_evidence_id !== undefined) {
      const left = current && mission.photos.find(photo => photo.evidence_id === current_evidence_id &&
        photo.observation_id === current.observation_id && photo.purpose === 'observation');
      const right = observations.flatMap(o => o.evidence).find(photo => photo.evidence_id === previous_evidence_id);
      check(left && right, '请选择同一巡检目标的本次原图和历史原图');
      result.comparison = {current: {...photoInfo(left), integrity: 'verified'},
        previous: {...right, integrity: 'verified'}, identical: left.sha256 === right.sha256, measurements: []};
    }
    return result;
  }

  function change(resource, mid, body, at) {
    if (resource === 'create') {
      fields(body, ['title', 'mode', 'targets', 'follow_up_ids']);
      const {mode} = body;
      check(['exercise', 'field'].includes(mode), '请选择巡检模式');
      const mission = {mission_id: makeId('MIS'), title: text(body.title), mode, catalog_version, status: 'planned',
        created_at: at, activated_at: null, ended_at: null, revision: 0,
        targets: [], observations: [], photos: [], incidents: [], report: null};
      plan(mission, body, true);
      missions.set(mission.mission_id, mission);
      return [mission, {}];
    }
    const mission = get(mid);
    if (resource === 'actions') {
      const {action} = body;
      if (action === 'choose_lesson' && mission.status==='active') {
        fields(body,['action','document_id','version','observation_id','adopt']);
        const {observation_id,adopt}=body;
        check(typeof adopt==='boolean' && Number.isInteger(body.version));
        const o=mission.observations.find(o=>o.observation_id===observation_id && !o.superseded_by);
        const item=o && readHistory(mission,{target_id:o.target_id,observation_id}).precedents
          .find(p=>p.document_id===body.document_id && p.version===body.version);
        check(item,'经验不再适用，请刷新历史',409,'STATE_CONFLICT');
        (mission.choices ??= []).push({...item,observation_id,adopt,at});
        return [mission,{}];
      }
      if (action === 'close' && mission.status === 'active') return [mission, close(mission, body, at)];
      check(mission.status === 'planned' && ['activate', 'cancel', 'edit'].includes(action),
        '当前任务状态不允许此操作', 409, 'STATE_CONFLICT');
      fields(body, action === 'edit' ? ['action', 'title', 'targets', 'follow_up_ids'] : ['action']);
      if (action === 'edit') {
        const title = text(body.title ?? mission.title);
        plan(mission, body, Object.hasOwn(body, 'follow_up_ids'));
        mission.title = title;
      } else Object.assign(mission, action === 'activate' ? {status: 'active', activated_at: at} :
        {status: 'cancelled', ended_at: at});
      return [mission, {}];
    }
    if (resource === 'follow-ups') {
      const {action, follow_up_id, observation_id, outcome} = body;
      fields(body, action === 'review' ? ['action', 'follow_up_id', 'observation_id', 'outcome'] : ['action', 'follow_up_id']);
      const item = followUps.get(follow_up_id);
      check(item && !item.reviewed_at && item.mission_id !== mid && item.mode === mission.mode,
        '复检要求不存在或已复核', 409, 'STATE_CONFLICT');
      if (action === 'review') {
        check(mission.observations.some(o => o.observation_id === observation_id && o.target_id === item.target_id &&
          !o.superseded_by && o.observed_at > item.created_at), '请关联复检要求产生后同一目标的有效观察');
        Object.assign(item, {outcome: text(outcome, 800), reviewed_at: at, reviewer: operator,
          reviewed_observation_id: observation_id});
      } else check(action === 'associate' && mission.status === 'planned' &&
        mission.targets.some(target => target.target_id === item.target_id), '请在新计划中选入原目标', 409, 'STATE_CONFLICT');
      associate(item, mission, at);
      return [mission, {follow_up_id}];
    }
    if (resource === 'captures') {
      fields(body, ['target_id', 'event_id']);
      const {target_id, name} = getTarget(mission.mode, body.target_id);
      const event = body.event_id == null ? null : mission.incidents.find(item => item.event_id === body.event_id &&
        item.target_id === target_id);
      check(body.event_id == null || event, '补拍事件与巡检目标不符', 400, 'INVALID_EVIDENCE');
      check(mission.status === 'active' || mission.status === 'closed' && event, '任务结束后仅允许关联事件补拍', 409, 'STATE_CONFLICT');
      check(mission.mode === 'exercise', '相机来源与巡检模式不符', 409, 'INVALID_EVIDENCE');
      const {evidence_id, sha256, image_url} = evidence.capture({managed: true, mission_id: mid, inspection_point_id: target_id});
      ensureTarget(mission, target_id, name);
      mission.photos.push({evidence_id, sha256, mission_id: mid, target_id, observation_id: event?.observation_id ?? null,
        purpose: event ? 'feedback' : 'observation', feedback_for: event?.event_id ?? null});
      return [mission, {evidence_id, sha256, image_url}];
    }
    check(mission.status === 'active', '仅执行中的任务可登记观察和事件', 409, 'STATE_CONFLICT');
    if (resource === 'observations') {
      fields(body, ['target_id', 'observed_at', 'note', 'result', 'category', 'supersedes', 'evidence_ids']);
      const {target_id, name} = getTarget(mission.mode, body.target_id);
      const {result, category = null, supersedes = null} = body;
      const epoch = Date.parse(body.observed_at);
      check(typeof body.observed_at === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(body.observed_at) &&
        Number.isFinite(epoch) && epoch <= Date.now() &&
        (result === 'abnormal' ? knownCategories.has(category) : result === 'normal' && category === null),
      '观察时间、结果或异常类别无效');
      const prior = mission.observations.find(o => o.observation_id === supersedes && o.target_id === target_id && !o.superseded_by);
      check(supersedes === null || prior, '原观察不匹配或已更正', 409, 'STATE_CONFLICT');
      const photos = list(body.evidence_ids).map(id => mission.photos.find(photo => photo.evidence_id === id &&
        photo.target_id === target_id && !photo.observation_id && photo.purpose === 'observation'));
      check(photos.every(Boolean), '照片已登记或不属于此目标', 409, 'EVIDENCE_CONFLICT');
      const note = text(body.note, 800);
      const observation_id = makeId('OBS');
      ensureTarget(mission, target_id, name);
      mission.observations.push({observation_id, mission_id: mid, target_id,
        observed_at: new Date(epoch).toISOString(), recorded_at: at, result, category,
        note, operator, provenance: mission.mode, supersedes, superseded_by: null});
      if (prior) prior.superseded_by = observation_id;
      for (const photo of photos) photo.observation_id = observation_id;
      return [mission, {observation_id}];
    }
    fields(body, ['observation_id', 'evidence_id', 'risk_level']);
    const {observation_id, evidence_id, risk_level = 'unassessed'} = body;
    check(knownRisks.has(risk_level), '风险等级无效');
    const observation = mission.observations.find(o => o.observation_id === observation_id && !o.superseded_by && o.result === 'abnormal');
    const photo = mission.photos.find(photo => photo.observation_id === observation_id && photo.evidence_id === evidence_id &&
      photo.purpose === 'observation');
    const record = evidence.records.get(evidence_id);
    check(observation && photo && record && !record.event_id, '须选择本次异常观察中尚未上报的原图', 409, 'EVIDENCE_CONFLICT');
    const event = evidence.report(record, {description: observation.note, category: observation.category,
      risk_level, reported_by: operator});
    mission.incidents.push({event_id: event.id, evidence_id, observation_id,
      target_id: observation.target_id, reported_at: event.time});
    return [mission, {event_id: event.id, observation_id, evidence_id}];
  }

  async function handle(req, res, url) {
    const match = route.exec(url.pathname);
    check(match, '未知巡检接口', 404, 'NOT_FOUND');
    const [, group, pathMid, suffix] = match;
    const resource = suffix ?? group ?? (pathMid ? 'detail' : 'create');
    if (req.method === 'GET') {
      if (resource === 'catalog') {
        const {mode = 'exercise'} = query(url, ['mode']);
        check(['exercise', 'field'].includes(mode), '请选择演练或现场巡检');
        return send(res, 200, {version: catalog_version, targets: targets.filter(target =>
          mode === 'exercise' || target.provenance !== 'demo'), categories, risks});
      }
      if (resource === 'history') return send(res, 200, readHistory(get(pathMid), query(url,
        ['target_id', 'observation_id', 'current_evidence_id', 'previous_evidence_id', 'offset'])));
      query(url, []);
      if (resource === 'create') return send(res, 200, {missions: [...missions.values()].reverse().map(publicMission)});
      if (resource === 'follow-ups') return send(res, 200, {follow_ups: allFollowUps().filter(item => !item.reviewed_at)});
      if (resource === 'detail') return send(res, 200, detail(get(pathMid)));
      if (resource === 'report') {
        const report = get(pathMid).report;
        check(report, '尚无任务报告', 404, 'NOT_FOUND');
        return send(res, 200, report);
      }
    }
    check(req.method === 'POST' && ['create', 'follow-ups', ...methods].includes(resource), '方法无效', 405);
    check(!url.search && !req.headers['transfer-encoding'], '请求格式无效');
    if (resource === 'captures') check(req.headers['x-roadwatch-capture'] === '1', '缺少抓拍请求头', 403, 'CAPTURE_HEADER_REQUIRED');
    const {action_id, expected_revision, ...body} = await readJson(req, 65536);
    const id = text(action_id);
    check(integer(expected_revision), '请提供有效的任务版本');
    const request = canonical([resource, pathMid ?? null, expected_revision, body]);
    const prior = receipts.get(id);
    if (prior) check(prior.request === request, '操作编号已用于其他请求', 409, 'ACTION_ID_CONFLICT');
    const status = ['actions', 'follow-ups'].includes(resource) ? 200 : 201;
    if (prior) return send(res, status, prior.result);
    let mid = pathMid;
    if (resource === 'follow-ups') {
      mid = body.mission_id;
      check(typeof mid === 'string' && missionPattern.test(mid), '巡检任务不存在', 404, 'NOT_FOUND');
      delete body.mission_id;
    }
    check(expected_revision === (mid ? get(mid).revision : 0), '任务版本已变化，请刷新', 409, 'REVISION_CONFLICT');
    res.writeStarted = true;
    const [mission, receipt] = change(resource, mid, body, stamp());
    const result = {...receipt, mission_id: mission.mission_id, revision: ++mission.revision,
      status: mission.status, coverage: coverage(mission)};
    receipts.set(id, {request, result});
    return send(res, status, result);
  }

  // An opt-in, pre-existing managed incident for the isolated contract host.
  function exerciseIncident(now) {
    const target_id = 'P04-SENSOR', at = new Date(now-10000).toISOString();
    const run = (resource, body, id) => {
      const [mission, result] = change(resource, id, body, at);
      mission.revision++;
      return {...result, mission_id:mission.mission_id};
    };
    const {mission_id:id} = run('create', {title:'传感复核演练', mode:'exercise',
      targets:[{target_id, requirement:'演练核对'}]});
    run('actions', {action:'activate'}, id);
    const {evidence_id} = run('captures', {target_id}, id);
    const {observation_id} = run('observations', {target_id, observed_at:at, result:'abnormal',
      category:'environment_anomaly', note:'合成演练', evidence_ids:[evidence_id]}, id);
    run('incidents', {observation_id, evidence_id}, id);
    return id;
  }

  return {handle, binding, exerciseIncident, agentHistory, feedbackMatch, lookup:mid => missions.get(mid),
    setSessionLookup(fn) { getSession = fn; }};
}
