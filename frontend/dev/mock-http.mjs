import {createHash} from 'node:crypto';

export class RequestError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function check(condition, message = '请求字段无效', status = 400, code) {
  if (!condition) throw new RequestError(status, message, code);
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
  check(integer(result, min, max), message);
  return result;
}

export function query(url, allowed) {
  const result = {};
  for (const [key, value] of url.searchParams) {
    check(allowed.includes(key) && !Object.hasOwn(result, key), '查询参数无效');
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

export function send(res, status, value, mime, headers = {}) {
  const body = mime ? value : JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': mime ?? 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(body);
}

export async function readBody(req, limit, status = 413) {
  const size = Number(req.headers['content-length']);
  check(integer(size, 1, limit), 'request body too large or empty', status);
  const chunks = [];
  let received = 0;
  for await (const chunk of req) {
    received += chunk.length;
    check(received <= limit, 'request body too large', status);
    chunks.push(chunk);
  }
  check(received === size, 'incomplete request body');
  return Buffer.concat(chunks).toString('utf8');
}

export async function readJson(req, limit) {
  check(req.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/json',
    'Content-Type must be application/json', 415);
  const body = await readBody(req, limit);
  let value;
  try {
    value = JSON.parse(body);
  } catch {
    throw new RequestError(400, 'invalid JSON request');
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
    else step();
  }, delay);
  res.once('close', () => clearInterval(timer));
  res.once('finish', () => clearInterval(timer));
}
