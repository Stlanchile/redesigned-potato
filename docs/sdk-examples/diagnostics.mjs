// Only these fields and values may leave the operator's console. Never serialize
// a response, a thrown object, a decision or a submission, even on local errors.
const operations = [
  'getHealth', 'getCapabilities', 'getReadiness', 'getRuntimeStatus', 'listAgents',
  'getAgentTeamStatus', 'listSwarmSessions', 'createSwarmSession', 'getSwarmSession',
  'getSwarmOverview', 'getSwarmTimeline', 'getSwarmStream', 'getSwarmReport', 'postSwarmAction',
];
const kinds = ['input', 'unsupported', 'closed', 'cancelled', 'timeout',
  'network', 'http', 'protocol', 'gap', 'callback'];
const codes = {
  FIX_INPUT: ['INVALID_REQUEST', 'INVALID_JSON', 'INVALID_CURSOR', 'BODY_SIZE_INVALID',
    'UNSUPPORTED_MEDIA_TYPE', 'CAPTURE_HEADER_REQUIRED', 'INVALID_EVIDENCE'],
  REAUTHENTICATE: ['AUTH_REQUIRED'],
  REFRESH_STATE: ['STALE_ACTION_CONTEXT', 'REVISION_CONFLICT', 'REVIEW_CONFLICT', 'STATE_CONFLICT'],
  MANUAL_REVIEW: ['ORIGIN_REJECTED', 'ACTION_ID_CONFLICT', 'EVIDENCE_CONFLICT', 'AUTHORIZATION_INVALID',
    'DEVICE_CONFLICT', 'ASSESSMENT_BLOCKED', 'LIVE_DISABLED', 'MODEL_CONFIG_INVALID',
    'MODEL_POLICY_DENIED', 'SERVICE_UNAVAILABLE', 'STORAGE_UNAVAILABLE', 'CAMERA_UNAVAILABLE'],
  RETRY_LATER: ['STORAGE_BUSY', 'CHECK_TIMEOUT'],
  CHECK_RESULT: ['WRITE_RESULT_UNKNOWN'],
  NONE: ['NOT_FOUND', 'UNCLASSIFIED_ERROR'],
};
const advice = {
  FIX_INPUT: '核对参数、说明和照片要求，再由操作席决定。',
  REAUTHENTICATE: '恢复原操作席身份，核对来源和会话有效期。',
  REFRESH_STATE: '请重新读取依据并再次决定，禁止自动替换版本。',
  MANUAL_REVIEW: '请操作席核对授权、业务记录和服务配置。',
  RETRY_LATER: '稍后重读。若涉及写入，请先核查原操作。',
  CHECK_RESULT: '结果未知，先核查，请勿重复提交。',
  network: '检查服务监听、网络和固定基址。',
  protocol: '请检查代理、响应格式与接口契约。',
  timeout: '检查服务响应或存储等待，写入需先核查。',
  cancelled: '检查已取消。',
  input: '请核对本地参数和身份配置。',
  unsupported: '请检查运行环境和 SDK 安装。',
};

export const allowed = (value, choices) => choices.includes(value) ? value : null;
const requestId = id => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id) ? id : null;

export function safeFields(value) {
  const status = value?.status;
  const recovery = Object.keys(codes).find(key =>
    key === value?.recovery && codes[key].includes(value?.code)) ?? null;
  return {
    status: Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
    requestId: requestId(value?.requestId),
    kind: allowed(value?.kind, kinds),
    code: recovery ? value.code : null, recovery,
  };
}

export function guidance(fields) {
  if (fields.status === 403) return advice.REAUTHENTICATE;
  if (fields.code === 'LIVE_DISABLED') return 'Live 已关闭，请核对回放入口。';
  if (fields.recovery === 'CHECK_RESULT') return advice.CHECK_RESULT;
  return advice[fields.recovery] ?? advice[fields.kind] ?? '请核对原始记录及服务状态。';
}

export function describe(row) {
  return [row.operationId, row.attempt && '第' + row.attempt + '次',
    row.durationMs != null && row.durationMs + 'ms', row.status && 'HTTP ' + row.status,
    row.kind, row.code, row.recovery, '请求编号 ' + (row.requestId ?? '未知')].filter(Boolean).join(' ');
}

// Associate timings by HTTP ID, even if a subscription overlaps an operator read.
// Keep a bounded history of sanitized attempts and retain the last failed one.
export function recorder(fetcher = globalThis.fetch) {
  const starts = new Map(), requests = [];
  let failure, original, confirmed;
  const settings = {
    async fetch(url, init) {
      const attempt = {id:null};
      starts.set(attempt, performance.now());
      if (starts.size > 32) starts.delete(starts.keys().next().value);
      const response = await fetcher(url, init);
      attempt.id = requestId(response.headers.get('X-Request-ID'));
      return response;
    },
    onTrace(trace) {
      const fields = safeFields(trace);
      // A missing or reused ID is ambiguous if multiple attempts overlap.
      const matches = [...starts.keys()].filter(item => item.id === fields.requestId);
      const start = matches.length === 1 ? starts.get(matches[0]) : null;
      if (matches.length) starts.delete(matches[0]);
      const row = {
        operationId: allowed(trace.operationId, operations),
        attempt: allowed(trace.attempt, [1, 2, 3]),
        durationMs: start == null ? null : Math.ceil(performance.now() - start),
        ...fields,
      };
      requests.push(row);
      if (requests.length > 32) requests.shift();
      if (row.kind || row.status >= 400) failure = row;
      if (row.operationId === 'postSwarmAction' && row.recovery === 'CHECK_RESULT') original ??= row;
    },
  };
  return {
    settings, requests,
    error(error) {
      const fields = safeFields(error);
      // An exception without an HTTP ID must not inherit the previous request.
      const match = fields.requestId && requests.findLast(row => row.kind && row.requestId === fields.requestId &&
        row.kind === fields.kind && row.status === fields.status && row.code === fields.code);
      failure = match || fields;
      return failure;
    },
    resolved(state) {
      if (state === 'registered' && failure?.recovery === 'CHECK_RESULT') confirmed = failure;
      original = undefined;
    },
    summary() {
      const exitCode = failure?.kind === 'cancelled' ? 130 : failure?.status === 403 ? 3 :
        failure?.code === 'LIVE_DISABLED' ? 2 : failure ? 1 : 0;
      const conclusion = !failure ? '没有记录到失败。' : confirmed === failure
        ? '原写入响应异常，现已证实登记，请勿重复提交。' : guidance(failure);
      return {exitCode, conclusion, failure:failure ?? null, original:original ?? null, requests:[...requests]};
    },
  };
}

export function formatSummary(report) {
  const lines = [report.conclusion + '（退出码 ' + report.exitCode + '）'];
  if (report.original) lines.push('待核查的原请求 ' + describe(report.original));
  if (report.failure) lines.push('故障 ' + describe(report.failure));
  for (const row of report.requests) lines.push(describe(row));
  return lines.join('\n');
}
