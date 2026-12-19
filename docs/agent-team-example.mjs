// Standalone same-origin example. Copy this module into the consuming site.
export async function read(path, signal) {
  const response = await fetch(path, {credentials:'same-origin', cache:'no-store', signal});
  if (!response.ok) throw Object.assign(new Error('读取失败'), {status:response.status});
  return parseJSON(await response.text());
}

export function parseJSON(text) {
  return JSON.parse(text, (key, value, context) => {
    if (typeof value === 'number' && !Number.isSafeInteger(value) &&
        ['sequence','last_sequence','next_after'].includes(key)) {
      if (!context?.source) throw new RangeError('需要支持无损整数解析的客户端');
      return BigInt(context.source);
    }
    return value;
  });
}

export function session(sid) {
  if (typeof sid!=='string' || !/^SWARM-[0-9a-f]{32}$/.test(sid)) throw new TypeError('无效会话编号');
  return '/api/swarm/sessions/' + sid;
}

export const dashboard = (get=read) => get('/api/agents/status');
export const directory = (get=read) => get('/api/agents');
export const assistant = (sid, get=read) => get(session(sid)+'/overview');
export const page = (sid, after=0, limit=20, get=read) =>
  get(session(sid)+'/timeline?after='+encodeURIComponent(after)+'&limit='+encodeURIComponent(limit));

export function conflicts(overview) {
  const sensors = new Map(overview.evidence.sensors.map(item => [item.id,item]));
  return overview.evidence.gaps.filter(g => g.kind==='conflict')
    .map(g => g.evidence_refs.map(id => sensors.get(id)));
}

// Keep the SSE cursor, history cursor and HTTP request order separate.
// On session change call close() before creating the next workspace.
export function workspace(sid, render, onError, get=read, subscribe=url=>new EventSource(url)) {
  const base = session(sid);
  const controller = new AbortController();
  const {signal} = controller;
  let generation=0, events, timer, streamAfter, timelineAfter=0;

  async function refresh() {
    if (signal.aborted) return;
    clearTimeout(timer);
    const request = ++generation;
    try {
      const overview = await get(base+'/overview', signal);
      if (signal.aborted || request !== generation) return;
      if (streamAfter === undefined) streamAfter = overview.last_sequence;
      render(overview);
      return overview;
    } catch (error) {
      if (!signal.aborted && request === generation) throw error;
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => refresh().catch(onError), 50);
  }

  async function connect() {
    events?.close();
    events = undefined;
    const overview = await refresh();
    if (!overview || signal.aborted) return;
    const source = events = subscribe(base+'/stream?after='+streamAfter);
    source.onmessage = event => {
      if (source !== events || signal.aborted) return;
      const {session_id,type} = JSON.parse(event.data);
      if (session_id !== sid || !/^\d+$/.test(event.lastEventId)) return;
      const cursor = BigInt(event.lastEventId);
      if (cursor <= streamAfter) return;
      streamAfter = cursor;
      if (!/^(graph\.|model\.|tool\.started$|agent\.handoff$)/.test(type)) schedule();
    };
    // Native EventSource sends Last-Event-ID on automatic reconnect.
    let disconnected = false;
    source.onerror = () => {
      disconnected = true;
      if (source === events && source.readyState === 2) onError(new Error('订阅已关闭，请核对认证后重连'));
    };
    source.onopen = () => {
      if (source === events && disconnected) schedule();
      disconnected = false;
    };
    return overview;
  }

  async function nextPage() {
    if (signal.aborted) return;
    const after = timelineAfter;
    const result = await page(sid, after, 20, path=>get(path,signal));
    if (signal.aborted || after !== timelineAfter) return;
    timelineAfter = result.next_after;
    return result;
  }

  return {connect, refresh, nextPage, close() {
    controller.abort();
    clearTimeout(timer);
    events?.close();
    events = undefined;
  }};
}
