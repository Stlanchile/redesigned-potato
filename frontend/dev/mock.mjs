import {randomUUID} from 'node:crypto';
import {check, directLoopback, integer, readBody, reject, RequestError, sameOrigin, send, trace, validOrigin} from './mock-http.mjs';
import {makeDevices} from './mock-devices.mjs';
import {makeDispatch} from './mock-dispatch.mjs';
import {makeEvidence} from './mock-evidence.mjs';
import {makeKnowledge} from './mock-knowledge.mjs';
import {makeMissions} from './mock-missions.mjs';
import {serveSpatial, spatial} from './mock-spatial.mjs';
import {teamRoute} from './mock-overview.mjs';
import {makeSwarm} from './mock-swarm.mjs';
import {makeTelemetry} from './mock-telemetry.mjs';

const password = 'roadwatch-mock-only';
const cookieName = 'rw_session';
const loginPage = action => `<!doctype html><html lang="zh"><meta charset="utf-8">
<title>RoadWatch 模拟操作席</title><form method="post" action="${action}">
<label>模拟操作席密码 <input name="password" type="password" required autocomplete="current-password"></label>
<button>登录</button><p>开发模拟密码为 roadwatch-mock-only。</p></form></html>`;

export function createMock({log = console.error, operatorToken, readinessFault, deviceDispatch, deviceVerify, requireSession = false, now = Date.now, sessionSeconds = 3600, interruptStreams = true, failFirstSession = false, telemetryExercise = false} = {}) {
  if (!integer(sessionSeconds, 1)) throw new TypeError('sessionSeconds must be a positive integer');
  const faults = {
    LIVE_DISABLED: ['runtime', 'disabled', '使用 Replay，按需启用 Live。'],
    MODEL_CONFIG_INVALID: ['model', 'unknown', '核对推理服务配置。'],
    MODEL_POLICY_DENIED: ['model', 'unknown', '核对推理端点授权。'],
    STORAGE_UNAVAILABLE: ['storage', 'unavailable', '检查本地存储。'],
    CHECK_TIMEOUT: ['storage', 'unknown', '检查锁竞争并重试。'],
    CHECK_FAILED: null,
  };
  if (readinessFault !== undefined && !Object.hasOwn(faults, readinessFault)) throw new TypeError('Invalid fault');
  if (operatorToken !== undefined && (requireSession || typeof operatorToken !== 'string')) throw new TypeError('Invalid token mode');
  const counters = new Map();
  const makeId = (prefix, width = 32, upper = false) => {
    const count = (counters.get(prefix) ?? 0) + 1;
    counters.set(prefix, count);
    const hex = count.toString(16).padStart(width, '0');
    return prefix + '-' + (upper ? hex.toUpperCase() : hex);
  };
  let last = now() - 1;
  const stamp = () => {
    last = Math.max(now(), last + 1);
    return new Date(last).toISOString();
  };
  const tokens = new Map();
  const evidence = makeEvidence(makeId, stamp);
  const knowledge = makeKnowledge(makeId, stamp);
  const missions = makeMissions(evidence, makeId, stamp, knowledge);
  const devices = makeDevices(evidence, missions, makeId, now, deviceDispatch, deviceVerify);
  const swarm = makeSwarm(evidence, missions, knowledge, makeId, stamp, {interruptStreams, failFirstSession, now, readinessFault});
  const replay = spatial();
  missions.setSessionLookup(swarm.getSession);
  const dispatch = makeDispatch({swarm, missions, evidence, makeId, stamp, now, readinessFault});
  const telemetry = makeTelemetry({now, missions, evidence,
    missionId:telemetryExercise ? missions.exerciseIncident(now()) : null});

  const denial = req => {
    if (!sameOrigin(req)) return 'ORIGIN_REJECTED';
    if (operatorToken !== undefined) {
      return operatorToken && req.headers.authorization === 'Bearer ' + operatorToken ? null : 'AUTH_REQUIRED';
    }
    if (!requireSession) return directLoopback(req) ? null : 'ORIGIN_REJECTED';
    if (req.method !== 'GET' && !validOrigin(req)) return 'ORIGIN_REJECTED';
    const key = req.headers.cookie?.split(';').map(cookie => cookie.trim()).find(cookie => cookie.startsWith(cookieName + '='));
    return (tokens.get(key?.slice(cookieName.length + 1)) ?? 0) > now() ? null : 'AUTH_REQUIRED';
  };

  async function route(req, res, url) {
    const path = url.pathname;
    const get = req.method === 'GET';
    const hasAuthorization = () => {
      res.denial = denial(req);
      return !res.denial;
    };
    if (get && ['/api/health', '/api/ready', '/api/runtime/status'].includes(path)) {
      const reply = (code, body, reason) => {
        res.errorCode = reason;
        return send(res, code, body, undefined, {'X-RoadWatch-Mock':'true'});
      };
      if (path !== '/api/health' && !hasAuthorization()) return reply(403, {error:'当前操作需要认证'}, res.denial);
      if (url.search) return reply(400, {error:'不支持查询参数'}, 'INVALID_REQUEST');
      if (path === '/api/health') return reply(200, {status:'ok'});
      const readiness = {scope:'live_intake', ready:!readinessFault, reason_code:readinessFault ?? 'OK'};
      if (path === '/api/ready') return reply(readiness.ready ? 200 : 503, readiness,
        readinessFault === 'CHECK_FAILED' ? 'SERVICE_UNAVAILABLE' : readinessFault);
      if (readinessFault === 'CHECK_FAILED') return reply(503, {error:'运行状态暂不可用', code:'CHECK_FAILED'}, 'SERVICE_UNAVAILABLE');
      const components = {
        runtime:{state:'ok', reason_code:'RUNTIME_ACTIVE'},
        storage:{state:'ok', reason_code:'LOCAL_READ_OK'},
        model:{state:'unknown', configured:true, reason_code:'MOCK_MODEL'},
        knowledge:{state:'ok', reason_code:'SCHEMA_READABLE'},
        robot:{state:'ok', reason_code:'MOCK_FRAME_FRESH'},
      };
      const next_steps = [];
      if (readinessFault) {
        const [key, state, step] = faults[readinessFault];
        Object.assign(components[key], {state, reason_code:readinessFault});
        if (readinessFault === 'MODEL_CONFIG_INVALID') components.model.configured = false;
        if (readinessFault === 'LIVE_DISABLED') {
          components.model = {state:'unknown', configured:null, reason_code:'NOT_CHECKED'};
          components.storage = {state:'unknown', reason_code:'NOT_CHECKED'};
        }
        next_steps.push(step);
      }
      return reply(200, {as_of:new Date(now()).toISOString(), readiness, components, next_steps});
    }
    if (path === '/auth/login') {
      const mission = url.search === '?next=missions';
      if (get && requireSession) return send(res, 200, loginPage(path + (mission ? '?next=missions' : '')), 'text/html; charset=utf-8');
      if (get) throw new RequestError(404, 'not found', 'NOT_FOUND');
      check(requireSession && req.method === 'POST' && validOrigin(req), '当前操作需要认证', 403,
        requireSession ? 'ORIGIN_REJECTED' : 'AUTH_REQUIRED');
      const body = await readBody(req, 4096, {status:400, malformed:'INVALID_REQUEST'});
      check(new URLSearchParams(body).get('password') === password, '登录失败', 403, 'AUTH_REQUIRED');
      for (const [key, expiry] of tokens) if (expiry <= now()) tokens.delete(key);
      const token = randomUUID();
      tokens.set(token, now() + sessionSeconds * 1000);
      res.writeHead(303, {'Cache-Control': 'no-store',
        'Set-Cookie': cookieName + '=' + token + '; Max-Age=' + sessionSeconds + '; HttpOnly; SameSite=Strict; Path=/',
        Location: mission ? '/index.html#tunnel' : '/swarm.html?mode=live'});
      return res.end();
    }
    if (path === '/api/runtime/capabilities' && get) return send(res, 200, {profile: 'development',
      swarm: {live_enabled: readinessFault !== 'LIVE_DISABLED', replay_enabled: true, default_mode: 'replay'}, model: {configured: true},
      rag: {configured: true}, robot: {enabled: true}, authentication: {mode: operatorToken !== undefined ? 'token' : requireSession ? 'session' : 'local_trusted'}});
    if (get && ['/api/spatial/replay', '/api/spatial/replay/grid'].includes(path)) return serveSpatial(res, url, replay);
    if (path.startsWith('/api/telemetry/')) {
      check(hasAuthorization(), '当前操作需要认证', 403, res.denial);
      return telemetry(req, res, url);
    }
    if (/^\/api\/(?:work-orders|notifications|dispatch)(?:\/|$)/.test(path)) {
      check(hasAuthorization(), '当前操作需要认证', 403, res.denial);
      return dispatch(req, res, url);
    }
    if (path.startsWith('/api/knowledge/')) {
      check(hasAuthorization(), '维护知识需要操作席认证', 403, res.denial);
      return knowledge.handle(req, res, url);
    }
    if (path === '/api/devices' || /^\/api\/device-operations(\/|$)/.test(path)) {
      check(hasAuthorization(), 'unauthorized', 403, res.denial, 'unauthorized');
      return devices(req, res, url, hasAuthorization);
    }
    if (path === '/api/missions' || path.startsWith('/api/missions/')) {
      check(hasAuthorization(), '当前操作需要认证', 403, res.denial);
      return missions.handle(req, res, url);
    }
    if (path.startsWith('/api/swarm/') || (get && teamRoute.test(path))) {
      check(hasAuthorization(), '当前操作需要认证', 403, res.denial);
      return swarm.handle(req, res, url, hasAuthorization);
    }
    if (path === '/api/robots' || path.startsWith('/api/robots/')) return evidence.serveRobot(req, res, url, hasAuthorization);
    if (['/api/events', '/api/charts', '/api/evidence'].includes(path) || path.startsWith('/api/evidence/')) {
      if (!get) check(hasAuthorization(), '当前操作需要认证', 403, res.denial);
      return evidence.handle(req, res, url, hasAuthorization);
    }
    throw new RequestError(404, 'not found', 'NOT_FOUND');
  }

  return function mock(req, res, next) {
    let url;
    try { url = new URL(req.url, 'http://localhost'); }
    catch {
      trace(req, res, '', log);
      return reject(req, res, 400, {error:'请求路径无效'}, 'INVALID_REQUEST');
    }
    if (!/^\/(api|auth)(?:\/|$)/.test(url.pathname)) return next();
    trace(req, res, url.pathname, log);
    return route(req, res, url).catch(error => {
      if (res.headersSent || res.destroyed) return res.destroy();
      const failure = error instanceof RequestError ? error : new RequestError(500, '请求处理异常',
        res.writeStarted ? 'WRITE_RESULT_UNKNOWN' : 'UNCLASSIFIED_ERROR');
      let {status, code, reason, message} = failure;
      if (url.pathname === '/api/devices' || url.pathname.startsWith('/api/device-operations')) {
        code ??= ({BODY_SIZE_INVALID:'body_size', UNSUPPORTED_MEDIA_TYPE:'media_type'})[reason] ?? 'invalid_request';
      }
      return reject(req, res, status, {error:message, ...(code && {code})}, reason);
    });
  };
}
