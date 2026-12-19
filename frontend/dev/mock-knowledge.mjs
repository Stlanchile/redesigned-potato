import {check, digest, fields, query, queryNumber, readJson, send, text} from './mock-http.mjs';

const revisionPattern = /^ENG-[A-Za-z0-9_-]{1,80}@[1-9][0-9]{0,9}$/;
const lessonPattern = /^EXP-[a-f0-9]{32}$/;
const operator = '部署授权操作席';
const start = '2026-01-01T00:00:00.000Z';
const pending = [
  ['ENG-UI', 1, '演练 · 图像核对', 'inspection', '核对原图和记录时刻。'],
  ['ENG-UI', 2, '演练 · 图像复核', 'inspection', '核对演练原图和关联点位。'],
];
const released = [
  ['ENG-MOCK-CAMERA', 2, '演练 · 相机、机电和隧道巡检', 'inspection', '在安全位置拍摄机电柜、照明和告警标识；对照观察时间登记。原文 <b>不可执行</b>。'],
  ['ENG-MOCK-DRAIN', 1, '演练 · 排水观察指引', 'maintenance', '巡检排水沟和盖板，登记积水、阻塞与渗水情况。'],
];

function document([document_id, version, title, category, body], status) {
  const revision = document_id + '@' + version;
  const source_sha256 = digest(body);
  const scope = {all: true};
  return {
    document_id, version, title, category, revision, source_sha256, scope,
    digest: digest(revision + body), source: 'RoadWatch 合成资料', identifier: revision, authority: '演练',
    publisher: 'RoadWatch', edition: '合成版 ' + version, effective_from: null, effective_until: null,
    fixture: true, role: 'guidance', status, conflict: false,
    extraction: {method: 'text', format: 'text', incomplete_pages: []},
    chunk: {id: revision + '#1', revision, position: 0, page: null, section: '演练要求',
      start_offset: 0, end_offset: body.length, text: body, sha256: source_sha256},
  };
}

export function makeKnowledge(makeId, stamp) {
  const docs = [...pending.map(row => document(row, 'pending_review')),
    ...released.map(row => document(row, 'released'))];
  const history = docs.flatMap(doc => (doc.status === 'released' ?
    ['submit', 'approve', 'verify', 'release'] : ['submit']).map(action => ({
    revision: doc.revision, digest: doc.digest, action, actor: operator, at: start, reason: '合成审核资料'})));
  const conflicts = [];
  const lessons = new Map();

  function citations(phrase = '巡检') {
    const matching = docs.filter(doc => doc.status === 'released' && (
      doc.document_id === 'ENG-MOCK-CAMERA' ? /(配电|机电|相机|照明|指示|柜|灯|camera|lighting|electr|隧道|巡检|演练)/u :
        /(排水|盖板|积水|水沟|渗|drain|water|隧道|巡检|演练)/u
    ).test(phrase));
    if (matching.some(doc => doc.conflict)) return {outcome: 'conflict', excerpts: [], matches: []};
    const excerpts = matching.map(doc => {
      const {document_id, version, title, category, source, identifier, authority, publisher, edition,
        scope, digest: revision_digest, fixture, role, chunk, effective_from, effective_until} = doc;
      return {document_id, version: String(version), title, category, source, identifier, authority, publisher, edition,
        scope, revision_digest, fixture, role, effective_from, effective_until, id: chunk.id, text: chunk.text,
        section: chunk.section, page: chunk.page, start_offset: chunk.start_offset, end_offset: chunk.end_offset,
        sha256: chunk.sha256, source_sha256: doc.source_sha256, review: 'demonstration', release: 'released'};
    });
    return {outcome: excerpts.length ? 'matched' : 'no_match', excerpts, matches: excerpts.map(({id}, i) => ({id, rank: i + 1, method: 'fts5', applicability: '演练匹配'}))};
  }

  function addLesson({incident_id, work_order_id, title, body, evidence_refs, knowledge_refs}) {
    const existing = [...lessons.values()].find(item => item.incident_id === incident_id && item.work_order_id === work_order_id);
    if (existing) return existing.document_id;
    const document_id = makeId('EXP');
    lessons.set(document_id, {document_id, incident_id, work_order_id, title, body, evidence_refs, knowledge_refs,
      fixture: true, status: 'pending_review'});
    return document_id;
  }

  function documentInfo({chunk, ...doc}) {
    return doc;
  }

  async function handle(req, res, url) {
    const match = /^\/api\/knowledge\/(search|lessons|documents)(?:\/([^/]+)(?:\/(review|conflict))?)?$/.exec(url.pathname);
    check(match, '未知知识接口', 404, 'NOT_FOUND');
    const [, resource, key, operation] = match;
    const pattern = resource === 'lessons' ? lessonPattern : revisionPattern;
    check(!key || pattern.test(key), '请检查知识请求、编号或审核意见');
    if (req.method === 'GET' && !operation && ['lessons', 'documents'].includes(resource)) {
      const {after, offset} = query(url, key ? ['offset'] : ['after']);
      check(!after || pattern.test(after), '无效游标', 400, 'INVALID_CURSOR');
      if (resource === 'lessons') {
        check(!key, '经验编号无效');
        return send(res, 200, {lessons: [...lessons.values()].filter(item => item.status === 'pending_review' &&
          item.document_id > (after ?? '')).map(({status, ...item}) => item), next_cursor: null, review_authorization: 'operator'});
      }
      if (!key) return send(res, 200, {documents: docs.filter(doc => doc.revision > (after ?? '')).map(documentInfo), next_cursor: null});
      const doc = docs.find(item => item.revision === key);
      check(doc, '维护知识服务不可用', 503, 'NOT_FOUND', 'knowledge_unavailable');
      const start = queryNumber(offset ?? null, 0, 0, 10000, '分页参数无效');
      return send(res, 200, {...documentInfo(doc), intact: true, chunks: start ? [] : [doc.chunk],
        next_offset: null, history: history.filter(event => event.revision.split('@')[0] === doc.document_id).toReversed(),
        conflicts: conflicts.filter(pair => pair.revision === key || pair.other === key)});
    }

    check(req.method === 'POST' && !url.search, '方法无效', 405);
    const body = await readJson(req, 4096);
    if (resource === 'search' && !key) {
      fields(body, ['query']);
      const phrase = text(body.query, 600).toLowerCase();
      const {excerpts: results, matches, outcome} = citations(phrase);
      return send(res, 200, {results, matches, outcome});
    }
    res.writeStarted = true;
    const stale = '版本、审核状态或完整性已变化，请刷新';
    if (resource === 'lessons' && operation === 'review') {
      fields(body, ['action', 'reviewer']);
      check(['approve', 'reject'].includes(body.action));
      const item = lessons.get(key);
      check(item?.status === 'pending_review', stale, 409, 'REVIEW_CONFLICT', 'review_conflict');
      item.status = body.action === 'approve' ? 'approved' : 'rejected';
      return send(res, 200, {document_id: key, status: item.status});
    }
    check(resource === 'documents' && operation);
    const action = operation === 'conflict' ? 'conflict' : body.action;
    fields(body, ['digest', 'reason', operation === 'conflict' ? 'other' : 'action']);
    check(['approve', 'reject', 'conflict'].includes(action) && (operation === 'conflict' || action !== 'conflict'));
    const reason = text(body.reason, 500);
    const doc = docs.find(item => item.revision === key);
    check(doc && body.digest === doc.digest, stale, 409, 'REVIEW_CONFLICT', 'review_conflict');
    if (action === 'conflict') {
      check(typeof body.other === 'string' && revisionPattern.test(body.other) && body.other !== key);
      const other = docs.find(item => item.revision === body.other);
      check(other && !conflicts.some(pair => [pair.revision, pair.other].includes(key) &&
        [pair.revision, pair.other].includes(body.other)), stale, 409, 'REVIEW_CONFLICT', 'review_conflict');
      conflicts.push({revision: key, other: body.other});
      doc.conflict = other.conflict = true;
    } else {
      check(doc.status === 'pending_review', stale, 409, 'REVIEW_CONFLICT', 'review_conflict');
      doc.status = action === 'approve' ? 'approved' : 'rejected';
    }
    history.push({revision: key, digest: doc.digest, action, actor: operator, at: stamp(), reason});
    return send(res, 200, documentInfo(doc));
  }

  return {handle, citations, addLesson, approved:id=>{
    const lesson=lessons.get(id);
    return lesson?.status==='approved' ? lesson : null;
  }};
}
