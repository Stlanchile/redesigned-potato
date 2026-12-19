import {protocol, requireInput, RoadWatchError, safeError} from './errors.js';
import {parseJSON} from './precision.js';
import {abortable, active, closed, deadline, delay, type Transport} from './transport.js';
import {is, sessionPath} from './validation.js';
import type {SseEvent} from './contract.js';
import type {
  ConnectionState, RequestOptions, RoadWatchClient, Subscription, SubscriptionHandlers,
} from './types.js';

const frameLimit = 1024 * 1024;
const reconnect = [250, 500, 1000, 2000, 4000];

// Split on wire bytes so a multibyte character or CRLF may straddle any two reads.
// A partial line and all complete fields of the current frame share one byte limit.
function parser(visit: (event: SseEvent) => boolean) {
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let size = 0, line = '', skipLF = false;
  let id: string | undefined;
  const data: string[] = [];

  function field(text: string) {
    if (!text) {
      size = 0;
      if (id === undefined && !data.length) return false;
      protocol(id !== undefined && /^[1-9]\d{0,18}$/.test(id) && data.length);
      const event = parseJSON(data.join('\n'));
      protocol(is('SseEvent', event) && String(event.sequence) === id &&
        event.event_id === event.session_id + '/' + id);
      id = undefined;
      data.length = 0;
      return visit(event);
    }
    if (text.startsWith(':')) return false;
    const split = text.indexOf(':');
    protocol(split > 0);
    const value = text.slice(split + 1).replace(/^ /, '');
    switch (text.slice(0, split)) {
      case 'id': protocol(id === undefined); id = value; break;
      case 'data': data.push(value); break;
      default: throw new RoadWatchError('protocol');
    }
    return false;
  }

  return (chunk: Uint8Array) => {
    let start = 0;
    for (let i = 0; i < chunk.length; i++) {
      const byte = chunk[i];
      if (skipLF) {
        skipLF = false;
        if (byte === 10) {
          if (size) protocol(++size <= frameLimit);
          start = i + 1;
          continue;
        }
      }
      protocol(++size <= frameLimit);
      if (byte !== 10 && byte !== 13) continue;
      skipLF = byte === 13;
      line += decoder.decode(chunk.subarray(start, i), {stream:true});
      // Flush pending UTF-8 at a delimiter, rejecting an incomplete character.
      line += decoder.decode();
      if (field(line)) return true;
      line = '';
      start = i + 1;
    }
    if (start < chunk.length) line += decoder.decode(chunk.subarray(start), {stream:true});
    return false;
  };
}

export async function consume(http: Transport, sid: string, incident: string, after: bigint,
    options: RequestOptions & {signal: AbortSignal}, onOpen: () => void,
    visit: (event: SseEvent) => boolean, resume?: {through?: bigint}) {
  const {signal} = options;
  const response = await http.request({
    operation:'getSwarmStream', path:sessionPath(sid) + '/stream?after=' + after, schema:'stream',
  }, options);
  protocol(response.body);
  const reader = response.body.getReader();
  // Heartbeats prove liveness but can never prove that a known gap is filled.
  const catchup = resume?.through === undefined ? undefined : deadline(signal, http.idleTimeout);
  let cursor = after;
  const parse = parser(event => {
    protocol(event.session_id === sid && event.incident_id === incident);
    if (resume && event.sequence <= cursor) return false;
    if (event.sequence !== cursor + 1n) {
      if (resume && (!resume.through || resume.through < event.sequence)) resume.through = event.sequence;
      throw new RoadWatchError('gap');
    }
    cursor = event.sequence;
    if (resume?.through === cursor) {
      catchup?.clear();
      delete resume.through;
    }
    return visit(event);
  });
  try {
    active(signal);
    onOpen();
    for (;;) {
      active(signal);
      const idle = deadline(catchup?.signal ?? signal, http.idleTimeout);
      const part = await abortable(reader.read(), idle.signal).finally(idle.clear);
      active(signal);
      if (part.done) throw new RoadWatchError('network');
      try {
        if (parse(part.value)) return;
      } catch (error) {
        if (error instanceof RoadWatchError) throw error;
        throw new RoadWatchError('protocol');
      }
    }
  } catch (error) {
    if (catchup?.signal.aborted && !signal.aborted) throw new RoadWatchError('gap');
    throw error;
  } finally {
    catchup?.clear();
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function subscribe(http: Transport, overview: RoadWatchClient['swarm']['overview'],
    sid: string, handlers: SubscriptionHandlers): Subscription {
  sessionPath(sid);
  requireInput(handlers && typeof handlers.onUpdate === 'function');
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, http.signalFor(handlers.signal)]);
  const options = {...handlers, signal};
  const {onUpdate, onState, onError} = handlers;
  let state: ConnectionState = 'loading';
  let incident: string, cursor: bigint;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let maxWait: ReturnType<typeof setTimeout> | undefined;
  let generation = 0, inFlight = 0, dirty = false;

  function notify(error: RoadWatchError) {
    if (signal.aborted) return;
    try { void Promise.resolve(onError?.(error)).catch(() => {}); }
    catch { /* An error handler must not restart a stream. */ }
  }
  function call(fn: () => void) {
    if (signal.aborted) return;
    const failure = () => notify(new RoadWatchError('callback'));
    try { void Promise.resolve(fn()).catch(failure); }
    catch { failure(); }
  }
  function transition(next: ConnectionState) {
    state = next;
    call(() => onState?.(next));
  }
  function unschedule() {
    clearTimeout(timer);
    clearTimeout(maxWait);
    maxWait = undefined;
  }
  function cleanup() {
    unschedule();
    if (state !== 'unauthorized' && state !== 'terminated') state = 'closed';
  }
  if (signal.aborted) cleanup();
  else signal.addEventListener('abort', cleanup, {once:true});

  function terminate(error: RoadWatchError) {
    if (signal.aborted) return;
    notify(error);
    if (signal.aborted) return;
    transition(error.status === 401 || error.status === 403 ? 'unauthorized' : 'terminated');
    stop.abort(closed);
  }
  function schedule() {
    if (signal.aborted) return;
    if (inFlight) { dirty = true; return; }
    const flush = () => { void refresh().catch(() => {}); }; // refresh reports failures to onError
    maxWait ??= setTimeout(flush, 250);
    clearTimeout(timer);
    timer = setTimeout(flush, 50);
  }
  async function refresh() {
    active(signal);
    unschedule();
    const request = ++generation;
    inFlight++;
    try {
      const result = await overview(sid, options);
      active(signal);
      protocol(result.incident_id === incident);
      // A retry can move failed to queued without advancing the raw cursor.
      if (generation === request) call(() => onUpdate(result));
      return result;
    } catch (cause) {
      const error = safeError(cause);
      if (generation === request && !signal.aborted) {
        if (error.status === 401 || error.status === 403 || error.kind === 'protocol') terminate(error);
        else notify(error);
      }
      throw error;
    } finally {
      inFlight--;
      if (!inFlight && dirty) { dirty = false; schedule(); }
    }
  }

  async function listen() {
    const resume: {through?: bigint} = {};
    let attempts = 0;
    while (!signal.aborted) {
      transition('connecting');
      try {
        await consume(http, sid, incident, cursor, options, () => {
          if (resume.through === undefined) transition(attempts ? 'recovered' : 'open');
          if (attempts) schedule();
        }, event => {
          cursor = event.sequence;
          if (state === 'connecting' && resume.through === undefined) transition('recovered');
          schedule();
          return false;
        }, resume);
      } catch (cause) {
        if (signal.aborted) return;
        const error = safeError(cause);
        const retryable = ['network','timeout','gap'].includes(error.kind) ||
          error.kind === 'http' && [502,503,504].includes(error.status);
        const wait = reconnect[attempts++];
        if (!retryable) throw error;
        if (wait === undefined) throw resume.through ? new RoadWatchError('gap') : error;
        notify(error);
        if (signal.aborted) return;
        transition('interrupted');
        await delay(wait, signal);
      }
    }
  }

  async function load() {
    active(signal);
    transition('loading');
    const first = await overview(sid, options);
    active(signal);
    incident = first.incident_id;
    cursor = first.last_sequence;
    call(() => onUpdate(first));
    void listen().catch(error => terminate(safeError(error)));
    return first;
  }

  const ready = load();
  void ready.catch(error => terminate(safeError(error)));
  return {
    ready, get state() { return state; },
    refresh: async () => { await ready; return refresh(); },
    close: () => stop.abort(closed),
  };
}
