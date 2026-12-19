import {recovery, type Responses} from './contract.js';
import {known, protocol, requireInput, RoadWatchError} from './errors.js';
import {parseJSON} from './precision.js';
import type {ClientSettings, ErrorCode, OperationId, RequestOptions, RequestTrace} from './types.js';
import {is} from './validation.js';

const expired = Symbol();
export const closed = Symbol();

export function stopReason(signal: AbortSignal) {
  return new RoadWatchError(signal.reason === expired ? 'timeout' :
    signal.reason === closed ? 'closed' : 'cancelled');
}

export function active(signal: AbortSignal) {
  if (signal.aborted) throw stopReason(signal);
}

function milliseconds(value: number) {
  requireInput(Number.isInteger(value) && value > 0 && value <= 2147483647);
  return value;
}

export function deadline(signal: AbortSignal, ms: number) {
  const timer = new AbortController();
  const id = setTimeout(() => timer.abort(expired), milliseconds(ms));
  return {signal: AbortSignal.any([signal, timer.signal]), clear: () => clearTimeout(id)};
}

export function delay(ms: number, signal: AbortSignal) {
  active(signal);
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    function stop() {
      clearTimeout(timer);
      reject(stopReason(signal));
    }
    signal.addEventListener('abort', stop, {once: true});
  });
}

// Abort promptly even when an injected fetch or ReadableStream ignores the signal.
export function abortable<T>(promise: Promise<T>, signal: AbortSignal, late?: (result: T) => void) {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(stopReason(signal));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, {once: true});
    promise.then(value => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) late?.(value);
      else resolve(value);
    }, () => {
      signal.removeEventListener('abort', stop);
      reject(new RoadWatchError('network'));
    });
  });
}

function discard(response: Response) {
  if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {});
}

async function readBody(response: Response, signal: AbortSignal) {
  protocol(response.body && !response.body.locked);
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let text = '';
  try {
    for (;;) {
      active(signal);
      const {done, value} = await abortable(reader.read(), signal);
      try { text += decoder.decode(value, {stream: !done}); }
      catch { throw new RoadWatchError('protocol'); }
      if (done) return parseJSON(text);
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function trustedError(response: Response, id: string | null): ErrorCode | null {
  const code = response.headers.get('X-RoadWatch-Error-Code');
  return id && known(code) && response.headers.get('X-RoadWatch-Recovery') === recovery[code]
    ? code : null;
}

function notReady(body: unknown, code: ErrorCode | null) {
  if (!is('LiveNotReady', body)) return false;
  const reason = body.reason_code;
  return code === (known(reason) ? reason : 'SERVICE_UNAVAILABLE');
}

type Reply = keyof Responses | 'stream';
type Result<K extends Reply> = K extends keyof Responses ? Responses[K] : Response;
interface Request<K extends Reply> {
  operation: OperationId;
  path: string;
  schema: K;
  body?: string;
  verify?: (result: Result<K>) => boolean;
}

export interface Target {
  base: string;
  credentials: RequestCredentials;
  headers: Readonly<Record<string, string>>;
}

export function transport(target: Target, settings: ClientSettings) {
  const fetcher = settings.fetch ?? globalThis.fetch;
  requireInput(typeof fetcher === 'function');
  const timeout = milliseconds(settings.timeoutMs ?? 5000);
  const connectTimeout = milliseconds(settings.connectTimeoutMs ?? 10000);
  const idleTimeout = milliseconds(settings.idleTimeoutMs ?? 90000);
  const controller = new AbortController();
  const clientTrace = settings.onTrace;
  function combine(signal: AbortSignal | undefined, parent: AbortSignal) {
    if (signal === undefined) return parent;
    try { return AbortSignal.any([signal, parent]); }
    catch { throw new RoadWatchError('input'); }
  }
  const lifetime = combine(settings.signal, controller.signal);
  const signalFor = (signal?: AbortSignal) => combine(signal, lifetime);

  async function attempt<K extends Reply>(request: Request<K>, signal: AbortSignal,
      number: number, trace: RequestOptions['onTrace']): Promise<Result<K>> {
    const {operation, path, schema, body} = request;
    const write = body !== undefined;
    let status = 0;
    let requestId: string | null = null;
    let code: ErrorCode | null = null;
    let error: RoadWatchError | undefined;
    let response: Response | undefined;
    let keep = false;
    active(signal);
    try {
      const headers = new Headers(target.headers);
      if (write) headers.set('Content-Type', 'application/json');
      if (schema === 'stream') headers.set('Accept', 'text/event-stream');
      response = await abortable(fetcher(target.base + path, {
        headers, signal, method: write ? 'POST' : 'GET', ...(write && {body}),
        redirect: 'error', credentials: target.credentials, cache: 'no-store',
      }), signal, discard);
      status = response.status;
      const id = response.headers.get('X-Request-ID');
      requestId = id && /^[a-f0-9]{32}$/.test(id) ? id : null;
      protocol(!response.redirected && requestId);
      const media = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
      if (status < 400) {
        protocol(status === (write ? operation === 'postSwarmAction' ? 202 : 201 : 200));
        protocol(!response.headers.has('X-RoadWatch-Error-Code') && !response.headers.has('X-RoadWatch-Recovery'));
        if (schema === 'stream') {
          protocol(media === 'text/event-stream' && response.body);
          keep = true;
          return response as Result<K>;
        }
      }
      protocol(media === 'application/json');
      const value = await readBody(response, signal);
      if (status >= 400) {
        code = trustedError(response, requestId);
        if (operation !== 'getReadiness' || status !== 503 || !notReady(value, code)) {
          if (!is('Error', value) || !code) throw new RoadWatchError('protocol');
          throw new RoadWatchError('http', status, requestId, code);
        }
      } else if (operation === 'getReadiness') {
        protocol(is('LiveReady', value));
      }
      protocol(schema !== 'stream' && is(schema, value));
      const result = value as Result<K>;
      protocol(!request.verify || request.verify(result));
      return result;
    } catch (cause) {
      // Never surface an exception, body, location or arbitrary header from the wire.
      const kind = signal.aborted ? stopReason(signal).kind :
        cause instanceof RoadWatchError ? cause.kind : 'network';
      code = kind === 'http' ? code : null;
      if (write && (status < 400 || status >= 500 && (!code || code === 'UNCLASSIFIED_ERROR' ||
          recovery[code] === 'RETRY_LATER'))) code = 'WRITE_RESULT_UNKNOWN';
      error = new RoadWatchError(kind, status, requestId, code ?? 'UNCLASSIFIED_ERROR');
      throw error;
    } finally {
      if (response && !keep) discard(response);
      const info: RequestTrace = Object.freeze({operationId: operation, attempt: number, requestId, status,
        code: error?.code ?? code, recovery: error?.recovery ?? (code ? recovery[code] : null),
        kind: error?.kind ?? null});
      for (const callback of new Set([clientTrace, trace])) {
        try { if (callback) void Promise.resolve(callback(info)).catch(() => {}); }
        catch { /* Observability cannot change a write result. */ }
      }
    }
  }

  async function request<K extends Reply>(req: Request<K>, options: RequestOptions = {}): Promise<Result<K>> {
    const signal = signalFor(options.signal);
    active(signal);
    const scope = deadline(signal, req.schema === 'stream' ? connectTimeout : options.timeoutMs ?? timeout);
    try {
      for (let i = 0; ; i++) {
        try {
          return await attempt(req, scope.signal, i + 1, options.onTrace);
        } catch (e) {
          if (req.operation !== 'getSwarmOverview' || i >= 2 || !(e instanceof RoadWatchError) ||
              e.kind !== 'http' || e.status !== 503 || !e.requestId || e.recovery !== 'RETRY_LATER') throw e;
          await delay(i ? 500 : 250, scope.signal);
        }
      }
    } finally {
      scope.clear();
    }
  }
  return {request, signalFor, lifetime, timeout, idleTimeout, close: () => controller.abort(closed)};
}
export type Transport = ReturnType<typeof transport>;
