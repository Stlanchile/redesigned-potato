import {serveTeam, teamRoute} from './mock-overview.mjs';
import {canonical, check, fields, interval, readJson, send, text} from './mock-http.mjs';
import {robotId} from './mock-evidence.mjs';
import {catalog, sensorData, serveSpatial, spatial} from './mock-spatial.mjs';

const route = /^\/api\/swarm\/sessions(?:\/(SWARM-[a-f0-9]{32})(?:\/(messages|stream|report|actions|cancel|retry|spatial(?:\/grid)?))?)?$/;
const operator = '部署授权操作席';

export function makeSwarm(evidence, missions, knowledge, makeId, stamp, {interruptStreams, failFirstSession, now, readinessFault}) {
  const sessions = new Map();

  function snapshot(s) {
    const {session_id, incident_id, mission_binding, status, pending_action, error, work_order, work_order_version,
      report_id, lesson_id} = s;
    return {session_id, incident_id, mission_binding, status, pending_action, error, work_order, work_order_version,
      report_id, lesson_id};
  }

  function emit(s, type, payload) {
    const sequence = s.events.length + 1;
    s.events.push({schema_version: 1, sequence, event_id: s.session_id + '/' + sequence,
      session_id: s.session_id, incident_id: s.incident_id, timestamp: stamp(), type,
      provenance: {execution: 'mock_model', evidence: 'mock_robot'}, payload: structuredClone(payload)});
  }

  function message(s, sender, recipient, kind, text, payload) {
    const msg = {incident_id: s.incident_id, id: makeId('MSG'), reply_to: s.messages.at(-1)?.id ?? null, sender, recipient, kind, text, payload};
    s.messages.push(structuredClone(msg));
    emit(s, 'agent.message', msg);
    return msg;
  }

  function tool(s, tool, agent, outcome, summary, data = {}, args = {}) {
    const common = {tool, agent, call_id: makeId('CALL'), arguments: args, source: 'mock_robot', location: s.point};
    emit(s, 'tool.started', common);
    emit(s, outcome === 'unavailable' ? 'tool.unavailable' : 'tool.completed', {...common, outcome, summary, data});
  }

  function waitFor(s, status, actions, reason, order = false) {
    s.status = status;
    s.pending_action = {interrupt_id: makeId('INT'), actions, reason,
      ...(order && {work_order_id: s.work_order.order_id, expected_version: s.work_order_version})};
    emit(s, 'approval.required', s.pending_action);
    s.interruptAt = s.events.at(-1).timestamp;
  }

  function photo(s, record) {
    const observation = {id: record.evidence_id, source: 'photo', source_ref: record.evidence_id, status: 'available', location: s.point, fixture: true,
      observed_at: record.source_capture_time ?? record.received_at, text: record.description || '合成抓拍',
      metadata: {sha256: record.sha256, mission_id: record.mission_id, robot_id: robotId}};
    message(s, 'sense', 'analysis', 'evidence_bundle', '合成原图已登记。', {evidence_id: record.evidence_id, observations: [observation], gaps: []});
    emit(s, 'evidence.loaded', observation);
  }

  function prepare(s) {
    s.status = 'running';
    emit(s, 'session.started', {});
    emit(s, 'agent.started', {agent: 'sense'});
    tool(s, 'evidence.load', 'sense', 'success', '已读取演练原图', {evidence_refs: [s.original.evidence_id]});
    photo(s, s.original);
    if (s.spatial) {
      const {assets, samples, path, available, freshness_s, ...summary} = s.spatial;
      tool(s, 'spatial.snapshot', 'sense', 'success', '已读取合成历史定位', summary);
      const sensors = sensorData(s.point, s.spatial.sha256);
      tool(s, 'sensor.electricity', 'sense', 'success', '合成电气观测', sensors,
        {start: sensors.observations[0].observed_at, end: sensors.reference_time});
      s.sensorRefs = ['SN-A1', 'SN-I1'];
      emit(s, 'evidence.loaded', sensors.observations[1]);
      message(s, 'sense', 'analysis', 'evidence_bundle', '合成告警已触发，需人工核对。', {
        evidence_id: s.original.evidence_id, observations: sensors.observations, gaps: [], sensor_refs: s.sensorRefs,
      });
    } else {
      const section = catalog.sections.find(item => item.point_id === s.point);
      tool(s, 'spatial.snapshot', 'sense', 'unavailable', '本点位没有模拟定位记录', {
        localization_status: 'unavailable', ...(section && {semantic: {point_id: s.point, section_id: section.id}}),
      });
      tool(s, 'sensor.electricity', 'sense', 'unavailable', '本点位没有模拟电气观测', {observations: []});
    }
    emit(s, 'agent.completed', {agent: 'sense'});
    if (s.mission_binding) tool(s, 'mission.history', 'analysis', 'success', '合成任务记录',
      missions.agentHistory(s.mission_binding));
    tool(s, 'incident.history', 'analysis', 'empty', '无匹配的历史事件', {count: 0});
    if (s.mission_binding) return draft(s);
    tool(s, 'photo.request', 'analysis', 'success', '需要人工补拍', {waiting_evidence: true});
    message(s, 'analysis', 'sense', 'evidence_request', '请补拍同一任务和点位。', {
      operation: 'photo.request', question: '请提供同点位新抓拍', source: 'photo', location: s.point,
    });
    waitFor(s, 'waiting_evidence', ['supply_photo', 'request_review'], '请提供同点位的新抓拍');
  }

  function updateOrder(s, status, receipt) {
    s.work_order = {...s.work_order, status,
      receipts: receipt ? [...s.work_order.receipts, receipt] : s.work_order.receipts};
    s.work_order_version = s.work_order.receipts.length + 1;
    message(s, 'handle', status === 'resolved' ? 'summarize' : 'operator', 'work_order', '合成工单 · ' + s.work_order.order_id, s.work_order);
    emit(s, s.work_order_version === 1 ? 'workorder.created' : 'workorder.updated', s.work_order);
  }

  function draft(s) {
    emit(s, 'agent.started', {agent: 'analysis'});
    const {excerpts, matches, outcome} = knowledge.citations();
    s.citations = excerpts;
    s.knowledgeRefs = excerpts.map(item => item.id);
    tool(s, 'knowledge.search', 'analysis', excerpts.length ? 'success' : 'unavailable', '已检索演练资料', {
      knowledge_refs: excerpts.map(({id, version, fixture}) => ({id, version, fixture})),
    });
    const knowledgeResult = {contract: '2', outcome, excerpts, matches};
    const detail = excerpts.length ? '已记录合成引用版本。' : '缺少有效依据或资料冲突，请人工复核。';
    message(s, 'rag', 'analysis', 'knowledge_result', detail, knowledgeResult);
    emit(s, excerpts.length ? 'knowledge.retrieved' : 'knowledge.unavailable', {...knowledgeResult, detail});
    if (!excerpts.length) {
      message(s, 'analysis', 'operator', 'needs_review', detail, {gaps: [outcome], evidence_refs: []});
      emit(s, 'agent.completed', {agent: 'analysis'});
      return waitFor(s, 'needs_review', ['reassess', 'record_review'], detail);
    }
    const plan = {
      gaps: [], findings: ['模拟异常需人工核对'], severity: 'medium',
      evidence_refs: [s.original.evidence_id, ...s.sensorRefs], knowledge_refs: s.knowledgeRefs,
      finding_support: [{kind: 'observation', evidence_refs: [s.original.evidence_id], knowledge_refs: []}],
      steps: [{id: 'step-1', owner_role: '巡检操作席', action: '核对合成原图和状态',
        completion_check: '人工登记演练处置回执', evidence_refs: [s.original.evidence_id], knowledge_refs: s.knowledgeRefs}],
    };
    const proposal = message(s, 'analysis', 'handle', 'plan', '建议对合成异常进行人工核对。', plan);
    emit(s, 'agent.completed', {agent: 'analysis'});
    s.work_order = {plan_message_id: proposal.id, order_id: 'WO-' + s.incident_id, incident_id: s.incident_id, fixture: true, plan, receipts: []};
    updateOrder(s, 'draft');
    waitFor(s, 'waiting_human', ['approve', 'reject', 'request_review'], '等待人工审批', true);
  }

  function finish(s, note) {
    const evidence_refs = [s.original.evidence_id, ...s.feedbackRefs];
    const notes = s.work_order?.receipts.map(item => item.note) ?? [note];
    const report_markdown = ['# 模拟验收报告', s.incident_id, '原图 ' + evidence_refs.join('、'),
      '传感观测 ' + s.sensorRefs.join('、'), ...notes, '隐患消除未核实。'].join('\n\n');
    const candidate = s.work_order?.status === 'resolved' ? {title: '模拟巡检复盘', body: report_markdown,
      incident_id: s.incident_id, work_order_id: s.work_order.order_id, evidence_refs, knowledge_refs: s.knowledgeRefs,
      fixture: true, status: 'pending_review'} : null;
    s.report_id = 'RPT-' + s.session_id;
    s.report = {report_markdown, lesson_candidate: candidate, sensor_refs: s.sensorRefs,
      citations: s.citations, evidence_refs, knowledge_refs: s.knowledgeRefs};
    const msg = message(s, 'summarize', 'operator', 'incident_report', '已生成模拟报告。', s.report);
    emit(s, 'report.created', {message_id: msg.id});
    if (candidate) {
      s.lesson_id = knowledge.addLesson(candidate);
      emit(s, 'lesson.pending_review', {lesson_id: s.lesson_id});
    }
    s.status = 'completed';
    emit(s, 'session.completed', {report_id: s.report_id});
  }

  function act(s, body) {
    fields(body, ['action_id', 'session_id', 'work_order_id', 'expected_version', 'interrupt_id', 'action', 'note', 'evidence_refs']);
    check(body.session_id === undefined || body.session_id === s.session_id, '人工操作字段无效');
    const actionId = body.action_id;
    check(typeof actionId === 'string' && actionId.length && [...actionId].length <= 100, '需要 action_id');
    const receipt = canonical(body);
    if (s.actions.has(actionId)) {
      check(s.actions.get(actionId) === receipt, '操作编号冲突', 409, 'ACTION_ID_CONFLICT');
      return;
    }
    const pending = s.pending_action;
    check(pending && ['interrupt_id', 'work_order_id', 'expected_version'].every(
      key => pending[key] === body[key]), '中断或工单版本已变化', 409, 'STALE_ACTION_CONTEXT');
    const {action, evidence_refs = []} = body;
    const note = body.note;
    check(typeof note === 'string' && note.trim() && [...note].length <= 2000, '必填文本长度无效');
    check(pending.actions.includes(action), '操作、说明或证据编号无效');
    check(Array.isArray(evidence_refs) &&
      evidence_refs.every(ref => typeof ref === 'string') && new Set(evidence_refs).size === evidence_refs.length &&
      evidence_refs.length <= 8 && !!evidence_refs.length === ['feedback', 'supply_photo'].includes(action),
    '操作、说明或证据编号无效', 400, 'INVALID_EVIDENCE');
    if (action === 'approve' || action === 'accept') {
      const {excerpts} = knowledge.citations();
      check(s.citations.every(ref => excerpts.some(current =>
        current.id === ref.id && current.revision_digest === ref.revision_digest)),
      '引用依据已失效或存在冲突，请转人工复核', 409, 'AUTHORIZATION_INVALID');
    }
    const photos = evidence_refs.map(ref => evidence.records.get(ref));
    check(photos.every(record => record && !record.event_id && !evidence.locked.has(record.evidence_id) &&
      !!record.managed === !!s.mission_binding && record.mission_id === s.original.mission_id &&
      record.inspection_point_id === s.point && record.capture_requested_at >= s.interruptAt &&
      (!record.managed || missions.feedbackMatch(record.mission_id, record.evidence_id, s.incident_id))),
    '回传证据须为本次操作后同机器人、任务和点位的新抓拍', 400, 'INVALID_EVIDENCE');
    for (const ref of evidence_refs) {
      evidence.locked.add(ref);
      emit(s, 'evidence.created', {id: ref, location: s.point});
    }
    const update = {order_id: s.work_order?.order_id ?? null, action, actor: operator, note,
      evidence_refs, at: stamp(), fixture: true};
    s.actions.set(actionId, receipt);
    emit(s, 'approval.received', {action_id: makeId('ACT'), action, note, update, client_action_id: actionId, interrupt_id: pending.interrupt_id});
    s.pending_action = null;
    s.status = 'running';
    if (action === 'supply_photo') {
      for (const record of photos) photo(s, record);
      return draft(s);
    }
    if (action === 'reassess') return draft(s);
    if (action === 'record_review') {
      message(s, 'operator', 'operator', 'review_record', note, {});
      s.status = 'completed';
      return emit(s, 'session.completed', {});
    }
    if (!s.work_order) {
      message(s, 'operator', 'operator', 'needs_review', note, {});
      return waitFor(s, 'needs_review', ['reassess', 'record_review'], note);
    }
    message(s, 'operator', 'handle', 'work_update', note, update);
    if (action === 'request_review' || action === 'reject') {
      updateOrder(s, action === 'reject' ? 'rejected' : 'needs_review', update);
      return waitFor(s, 'needs_review', ['record_review'], '登记人工复核结论并结束本次会话');
    }
    if (action === 'approve') {
      updateOrder(s, 'approved', update);
      return waitFor(s, 'waiting_human', ['acknowledge', 'request_review'], '等待人工签收', true);
    }
    if (action === 'acknowledge' || action === 'return_for_followup') {
      updateOrder(s, 'acknowledged', update);
      return waitFor(s, 'waiting_human', ['feedback', 'request_review'], '等待现场回执和新抓拍', true);
    }
    if (action === 'feedback') {
      s.feedbackRefs.push(...evidence_refs);
      updateOrder(s, 'awaiting_acceptance', update);
      return waitFor(s, 'waiting_human', ['accept', 'return_for_followup', 'request_review'], '等待验收', true);
    }
    updateOrder(s, 'resolved', update);
    return finish(s, note);
  }

  function create(body) {
    fields(body, ['incident_id', 'evidence_id', 'mode']);
    check((body.mode ?? 'live') === 'live' && ('incident_id' in body) !== ('evidence_id' in body),
      '需要一个已上报的事件或证据编号');
    const incident_id = Object.hasOwn(body, 'evidence_id') ?
      evidence.records.get(text(body.evidence_id))?.event_id : text(body.incident_id);
    const event = evidence.eventsById.get(incident_id);
    check(event, Object.hasOwn(body, 'evidence_id') ? '证据尚未上报' : '事件不存在或没有原图', 404, 'NOT_FOUND');
    const existing = getSession(incident_id);
    if (existing) return sessions.get(existing.session_id);
    const original = evidence.records.get(event.evidence_id);
    const session_id = makeId('SWARM');
    const point = original.inspection_point_id;
    const s = {session_id, incident_id, point, original, mission_binding: missions.binding(incident_id),
      status: 'queued', pending_action: null, error: null, work_order: null, work_order_version: null,
      report_id: null, lesson_id: null, spatial: point?.startsWith('P04') ? spatial(original) : null,
      events: [], messages: [], actions: new Map(), connections: 0, feedbackRefs: [], sensorRefs: [], citations: [],
      knowledgeRefs: []};
    sessions.set(session_id, s);
    emit(s, 'session.created', {execution: 'mock_model', source_type: 'mock_robot', robot_id: robotId,
      mission_id: original.mission_id, inspection_point_id: point, evidence_id: original.evidence_id});
    message(s, 'operator', 'sense', 'incident', '开始处理合成演练事件。', {incident_id, evidence_id: original.evidence_id});
    if (failFirstSession && sessions.size === 1) {
      s.status = 'failed';
      s.error = '模拟执行失败，可重试';
      emit(s, 'session.failed', {reason: s.error});
    } else prepare(s);
    return s;
  }

  function stream(req, res, url, s, authorized) {
    const raw = req.headers['last-event-id'] || url.searchParams.get('after') || '0';
    check(typeof raw === 'string' && /^\d+$/.test(raw) && BigInt(raw) < 2n ** 63n, '事件游标无效', 400, 'INVALID_CURSOR');
    let cursor = BigInt(raw);
    const cutoff = interruptStreams && ++s.connections === 1 && cursor === 0n ? 4n : null;
    res.writeHead(200, {'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no'});
    const flush = () => {
      if (!authorized()) return res.end();
      for (const event of s.events) {
        if (event.sequence <= cursor) continue;
        if (res.writableNeedDrain) return;
        cursor = BigInt(event.sequence);
        res.write('id: ' + cursor + '\ndata: ' + JSON.stringify(event) + '\n\n');
        if (cursor === cutoff) return res.end(': heartbeat\n\n');
      }
      if (!res.writableNeedDrain) res.write(': heartbeat\n\n');
    };
    flush();
    if (!res.writableEnded) interval(res, flush, 250);
  }

  function getSession(incidentId, cutoff) {
    const result = [...sessions.values()].findLast(item => item.incident_id === incidentId);
    if (cutoff) {
      const order = result?.events.findLast(e => e.type.startsWith('workorder.') && e.timestamp <= cutoff);
      return order ? {work_order: order.payload} : null;
    }
    return result ? snapshot(result) : null;
  }

  function submit(sid, body) {
    check(readinessFault!=='LIVE_DISABLED', 'Live Swarm 未启用', 503, 'LIVE_DISABLED');
    const s = sessions.get(sid);
    check(s, '会话不存在', 404, 'NOT_FOUND');
    act(s, body);
    return snapshot(s);
  }

  async function handle(req, res, url, authorized) {
    if (req.method === 'GET' && teamRoute.test(url.pathname)) {
      return serveTeam(res, url, sessions, now, readinessFault);
    }
    check(readinessFault!=='LIVE_DISABLED', 'Live Swarm 未启用', 503, 'LIVE_DISABLED');
    const match = route.exec(url.pathname);
    check(match, '未知 Swarm 接口', 404, 'NOT_FOUND');
    const [, sid, resource] = match;
    const s = sessions.get(sid);
    if (sid) check(s, '会话不存在', 404, 'NOT_FOUND');
    if (req.method === 'GET') {
      if (!sid) return send(res, 200, [...sessions.values()].reverse().map(({session_id, incident_id, status}) =>
        ({session_id, incident_id, status})));
      if (!resource) return send(res, 200, snapshot(s));
      if (resource === 'messages') return send(res, 200, s.messages);
      if (resource === 'report') {
        check(s.report, '报告尚未生成', 404, 'NOT_FOUND');
        return send(res, 200, s.report);
      }
      if (resource === 'stream') return stream(req, res, url, s, authorized);
      if (resource.startsWith('spatial')) return serveSpatial(res, url, s.spatial);
    }
    check(req.method === 'POST' && (!sid || ['actions', 'cancel', 'retry'].includes(resource)), '方法无效', 405);
    const body = await readJson(req, 16384);
    res.writeStarted = true;
    if (!sid) return send(res, 201, snapshot(create(body)));
    if (resource === 'actions') return send(res, 202, submit(sid, body));
    else {
      fields(body, []);
      if (resource === 'cancel') {
        check(!['completed', 'cancelled'].includes(s.status), '会话已结束', 409, 'STATE_CONFLICT');
        s.status = 'cancelled';
        s.pending_action = null;
        emit(s, 'session.cancelled', {});
      } else {
        check(s.status === 'failed', '仅失败会话可重试', 409, 'STATE_CONFLICT');
        s.error = null;
        prepare(s);
      }
    }
    return send(res, 202, snapshot(s));
  }

  return {handle, getSession, submit, records:() => sessions.values()};
}
