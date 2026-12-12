import {useEffect, useState} from 'react';

export async function request(path, body, signal) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/swarm/sessions' + path, {
    method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body), signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data;
}

export function useLiveSession(id) {
  const [events, setEvents] = useState([]);
  const [session, setSession] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setEvents([]);
    setSession(null);
    setError('');
    if (!id) return;
    return subscribeLiveSession(id, {setEvents, setSession, setError});
  }, [id]);
  return {events: events[0]?.session_id === id ? events : [],
    session: session?.session_id === id ? session : null, setSession, error};
}

export function subscribeLiveSession(id, {setEvents, setSession, setError}) {
  let ctl;
  let stopped = false;
  let cursor = 0;
  let timer;
  async function subscribe() {
    ctl = new AbortController();
    try {
      const snapshot = await request('/' + id, null, ctl.signal);
      if (stopped) return;
      setSession(snapshot);
      const response = await fetch('/api/swarm/sessions/' + id + '/stream', {
        headers: {'Last-Event-ID': String(cursor)}, signal: ctl.signal,
      });
      if (!response.ok) throw new Error('事件订阅失败');
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      setError('');
      while (!ctl.signal.aborted) {
        const {value, done} = await reader.read();
        if (done || stopped) break;
        buffer += value;
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop();
        const batch = [];
        for (const block of blocks) {
          const line = block.split('\n').find(s => s.startsWith('data: '));
          if (!line) continue;
          const event = JSON.parse(line.slice(6));
          if (event.session_id === id && event.sequence > cursor) {
            batch.push(event);
            cursor = event.sequence;
          }
        }
        if (batch.length) {
          setEvents(previous => [...previous, ...batch]);
          if (batch.some(e => /^(session|approval|workorder)\./.test(e.type))) {
            const refreshed = await request('/' + id, null, ctl.signal);
            if (!stopped) setSession(refreshed);
          }
        }
      }
    } catch (err) {
      if (!stopped) setError(err.message);
    } finally {
      // A snapshot refresh can fail while its SSE response is still open.
      ctl.abort();
    }
    if (!stopped) timer = setTimeout(subscribe, 1800);
  }
  subscribe();
  return () => { stopped = true; ctl.abort(); clearTimeout(timer); };
}
