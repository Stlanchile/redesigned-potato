import {useEffect, useState} from 'react';

export async function request(path, token, body, signal) {
  const headers = {Authorization: 'Bearer ' + token};
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/swarm/sessions' + path, {
    method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body), signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data;
}

export function useLiveSession(id, token) {
  const [events, setEvents] = useState([]);
  const [session, setSession] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setEvents([]);
    setSession(null);
    setError('');
    if (!id || !token) return;
    const ctl = new AbortController();
    let cursor = 0;
    let timer;
    async function subscribe() {
      try {
        const snapshot = await request('/' + id, token, null, ctl.signal);
        setSession(snapshot);
        const response = await fetch('/api/swarm/sessions/' + id + '/stream', {
          headers: {Authorization: 'Bearer ' + token, 'Last-Event-ID': String(cursor)}, signal: ctl.signal,
        });
        if (!response.ok) throw new Error('事件订阅失败');
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = '';
        setError('');
        while (!ctl.signal.aborted) {
          const {value, done} = await reader.read();
          if (done) break;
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
              setSession(await request('/' + id, token, null, ctl.signal));
            }
          }
        }
      } catch (err) {
        if (!ctl.signal.aborted) setError(err.message);
      }
      if (!ctl.signal.aborted) timer = setTimeout(subscribe, 1800);
    }
    subscribe();
    return () => { ctl.abort(); clearTimeout(timer); };
  }, [id, token]);
  return {events, session, setSession, error};
}
