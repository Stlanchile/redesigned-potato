import {createHash, randomBytes} from 'node:crypto';
import inventory from '../../contracts/coverage.json' with {type:'json'};

export const recovery = Object.freeze({
  INVALID_REQUEST: 'FIX_INPUT',
  INVALID_JSON: 'FIX_INPUT',
  INVALID_CURSOR: 'FIX_INPUT',
  BODY_SIZE_INVALID: 'FIX_INPUT',
  UNSUPPORTED_MEDIA_TYPE: 'FIX_INPUT',
  CAPTURE_HEADER_REQUIRED: 'FIX_INPUT',
  INVALID_EVIDENCE: 'FIX_INPUT',
  AUTH_REQUIRED: 'REAUTHENTICATE',
  STALE_ACTION_CONTEXT: 'REFRESH_STATE',
  REVISION_CONFLICT: 'REFRESH_STATE',
  REVIEW_CONFLICT: 'REFRESH_STATE',
  STATE_CONFLICT: 'REFRESH_STATE',
  ORIGIN_REJECTED: 'MANUAL_REVIEW',
  ACTION_ID_CONFLICT: 'MANUAL_REVIEW',
  EVIDENCE_CONFLICT: 'MANUAL_REVIEW',
  AUTHORIZATION_INVALID: 'MANUAL_REVIEW',
  DEVICE_CONFLICT: 'MANUAL_REVIEW',
  ASSESSMENT_BLOCKED: 'MANUAL_REVIEW',
  LIVE_DISABLED: 'MANUAL_REVIEW',
  MODEL_CONFIG_INVALID: 'MANUAL_REVIEW',
  MODEL_POLICY_DENIED: 'MANUAL_REVIEW',
  SERVICE_UNAVAILABLE: 'MANUAL_REVIEW',
  STORAGE_UNAVAILABLE: 'MANUAL_REVIEW',
  CAMERA_UNAVAILABLE: 'MANUAL_REVIEW',
  STORAGE_BUSY: 'RETRY_LATER',
  CHECK_TIMEOUT: 'RETRY_LATER',
  WRITE_RESULT_UNKNOWN: 'CHECK_RESULT',
  NOT_FOUND: 'NONE',
  UNCLASSIFIED_ERROR: 'NONE',
});

const templates = inventory.map(({method, path}) => ({method, path, parts:path.split('/')}))
  .sort((a,b) => a.path.includes('{') - b.path.includes('{'));

export function routeLabel(method, path) {
  const parts = path.split('/');
  return templates.find(row => row.method === method && row.parts.length === parts.length &&
    row.parts.every((part,i) => part.startsWith('{') ? !!parts[i] : part === parts[i]))?.path ?? 'unknown';
}

// Scope metadata to this response, including direct 303, camera and SSE writeHead calls.
export function trace(req, res, path, log) {
  const started = performance.now();
  const request_id = randomBytes(16).toString('hex');
  const method = ['GET','POST','PATCH','HEAD','OPTIONS','PUT','DELETE'].includes(req.method) ? req.method : 'OTHER';
  const route = routeLabel(method, path);
  let status = null, error_code = null, handshake, complete = false;
  function record(phase, interrupted = false) {
    const now = performance.now();
    const duration_ms = +(now - started).toFixed(3);
    const row = {request_id, phase, method, route, status, error_code, duration_ms};
    if (phase === 'stream_closed') row.lifetime_ms = +(now - handshake).toFixed(3);
    if (interrupted) row.interrupted = true;
    try { log(JSON.stringify(row)); } catch { /* A log sink must not change a receipt. */ }
  }
  const writeHead = res.writeHead.bind(res);
  res.writeHead = (value, headers) => {
    const extra = {'X-Request-ID':request_id};
    status = value;
    if (status >= 400) {
      error_code = Object.hasOwn(recovery, res.errorCode) ? res.errorCode : 'UNCLASSIFIED_ERROR';
      extra['X-RoadWatch-Error-Code'] = error_code;
      extra['X-RoadWatch-Recovery'] = recovery[error_code];
    }
    const result = writeHead(value, {...headers, ...extra});
    if (status === 200 && route.endsWith('/stream')) {
      handshake = performance.now();
      record('handshake');
    }
    return result;
  };
  function finish() {
    if (complete) return;
    complete = true;
    record(handshake === undefined ? 'complete' : 'stream_closed', !res.writableEnded);
  }
  res.once('finish', finish);
  res.once('close', finish);
}

// A close with unread TCP bytes can reset a rejection before it arrives.
// Start the bounded drain without delaying the rejection. If bytes remain at
// the cap, leave the socket open for the peer to read the response, up to 100 ms.
export function drainRejected(req, res) {
  if (!['POST','PATCH'].includes(req.method) || req.readableEnded || req.destroyed) return;
  res.shouldKeepAlive = false;
  return new Promise(resolve => {
    let remaining = 65536;
    const timer = setTimeout(finish, 100);
    function finish() {
      clearTimeout(timer);
      req.off('readable', drain);
      req.off('end', finish);
      req.off('close', finish);
      resolve();
    }
    function drain() {
      while (remaining > 0) {
        const chunk = req.read(Math.min(remaining, req.readableLength || 1));
        if (!chunk) return;
        remaining -= chunk.length;
      }
      req.off('readable', drain);
      if (req.complete) finish();
    }
    req.once('end', finish);
    req.once('close', finish);
    req.on('readable', drain);
    drain();
  });
}

export class RequestError extends Error {
  constructor(status, message, reason, code) {
    super(message);
    this.status = status;
    this.reason = reason;
    this.code = code;
  }
}

export function check(condition, message = '请求字段无效', status = 400, reason = 'INVALID_REQUEST', code) {
  if (!condition) throw new RequestError(status, message, reason, code);
}

export const digest = value => createHash('sha256').update(value).digest('hex');
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const integer = (value, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(value) && value >= min && value <= max;

export function text(value, max = 100) {
  check(typeof value === 'string' && value.trim() && value.length <= max, '必填文本长度无效');
  return value.trim();
}

export function fields(value, allowed) {
  check(object(value) && Object.keys(value).every(key => allowed.includes(key)));
}

export function queryNumber(value, defaultValue, min, max, message) {
  if (value === null) return defaultValue;
  const result = /^[-+]?\d+$/.test(value.trim()) ? Number(value) : NaN;
  check(integer(result, min, max), message, 400, 'INVALID_CURSOR');
  return result;
}

export function query(url, allowed, duplicate = 'INVALID_REQUEST') {
  const result = {};
  for (const [key, value] of url.searchParams) {
    check(allowed.includes(key), '查询参数无效');
    check(!Object.hasOwn(result, key), '查询参数无效', 400, duplicate);
    result[key] = value;
  }
  return result;
}

export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (object(value)) return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function startResponse(res, status, value, mime, headers = {}) {
  const body = mime ? value : JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': mime ?? 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  return body;
}

export function send(res, status, value, mime, headers) {
  res.end(startResponse(res, status, value, mime, headers));
}

export function reject(req, res, status, value, reason) {
  res.errorCode = reason;
  const drain = drainRejected(req, res);
  const body = startResponse(res, status, value);
  if (!drain) return res.end(body);
  // A complete Content-Length lets the peer finish reading before end() would
  // make Node destroy the socket with rejected input still queued.
  res.write(body);
  return drain.then(() => { if (!res.destroyed) res.end(); });
}

export async function readBody(req, limit, {status=413, malformed='INVALID_JSON'} = {}) {
  const size = Number(req.headers['content-length']);
  check(integer(size, 1, limit), 'request body too large or empty', status, 'BODY_SIZE_INVALID');
  const chunks = [];
  let received = 0;
  for await (const chunk of req) {
    received += chunk.length;
    check(received <= limit, 'request body too large', status, 'BODY_SIZE_INVALID');
    chunks.push(chunk);
  }
  check(received === size, 'incomplete request body', 400, malformed);
  try {
    return new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(Buffer.concat(chunks));
  } catch {
    throw new RequestError(400, 'invalid request encoding', malformed);
  }
}

export async function readJson(req, limit) {
  check(req.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/json',
    'Content-Type must be application/json', 415, 'UNSUPPORTED_MEDIA_TYPE');
  const body = await readBody(req, limit);
  let value;
  try {
    value = JSON.parse(body);
  } catch {
    throw new RequestError(400, 'invalid JSON request', 'INVALID_JSON');
  }
  check(object(value), 'request must be a JSON object');
  return value;
}

export function sameOrigin(req) {
  const {origin, host, 'sec-fetch-site': site} = req.headers;
  if (site !== undefined && site !== 'same-origin') return false;
  if (origin === undefined) return true;
  return /^http:\/\/[^/\s?#@]+$/i.test(origin) && URL.canParse(origin) &&
    origin.slice(7).toLowerCase() === host?.toLowerCase();
}

export function validOrigin(req) {
  const {host, origin} = req.headersDistinct;
  return host?.length === 1 && origin?.length === 1 && sameOrigin(req);
}

export function directLoopback(req) {
  const {localAddress, remoteAddress, localPort} = req.socket;
  const {host, referer} = req.headers;
  if (localAddress !== '127.0.0.1' || remoteAddress !== '127.0.0.1' ||
      req.headersDistinct.host?.length !== 1 ||
      !['localhost', '127.0.0.1'].some(name => host === name + ':' + localPort || (localPort === 80 && host === name)) ||
      Object.keys(req.headers).some(name => /^(forwarded|x-forwarded|x-real-ip|via)/.test(name))) return false;
  if (validOrigin(req)) return true;
  // Same-origin browser GETs usually identify the initiating page via Referer.
  return req.method === 'GET' && URL.canParse(referer) &&
    /^http:\/\/([^/?#]+)(?:[/?#]|$)/i.exec(referer)?.[1] === host;
}

export function interval(res, step, delay) {
  const timer = setInterval(() => {
    if (res.destroyed || res.writableEnded) clearInterval(timer);
    else {
      try { step(); }
      catch {
        clearInterval(timer);
        res.destroy();
      }
    }
  }, delay);
  res.once('close', () => clearInterval(timer));
  res.once('finish', () => clearInterval(timer));
}
