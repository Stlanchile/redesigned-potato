const base = '/api/device-operations';
const states = new Set(['proposed','pending_authorization','authorized','rejected','revoked','expired',
  'dispatched','acknowledged','failed','readback_received','verified','verification_failed','unknown','timed_out']);
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/.test(value);

function path(id) {
  if (!/^DOP-[a-f0-9]{32}$/.test(id)) throw new TypeError('Invalid operation ID');
  return base+'/'+id;
}

async function request(url, body, signal) {
  const options = {signal,cache:'no-store',mode:'same-origin',redirect:'error'};
  if (body !== undefined) Object.assign(options, {
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  });
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), {status:response.status,code:data.code});
  return data;
}

export const devices = {
  discover: signal => request('/api/devices',undefined,signal),
  history: (filters,signal) => request(base+'?'+new URLSearchParams(filters),undefined,signal),
  propose: body => request(base,body),
  get: (id,signal) => request(path(id),undefined,signal),
  act: (id,body) => request(path(id)+'/actions',body),
  review: (id,body) => request(path(id)+'/reviews',body),
  subscribe(id, onEvent, after=0, onError=()=>{}) {
    if (!Number.isSafeInteger(after) || after<0) throw new TypeError('Invalid cursor');
    const stream = new EventSource(path(id)+'/stream?after='+after);
    const fail = message => {
      stream.close();
      onError(new Error(message));
    };
    stream.onerror = () => fail('Device stream disconnected');
    stream.onmessage = message => {
      let event;
      try {
        event = JSON.parse(message.data);
      } catch {
        return fail('Invalid device event');
      }
      if (event?.operation_id!==id || !Number.isSafeInteger(event.sequence) || event.sequence!==after+1
          || message.lastEventId!==String(event.sequence) || event.event_id!==id+'/'+event.sequence
          || event.provenance!=='simulation' || !states.has(event.state)
          || !(event.previous===null || states.has(event.previous))
          || !validId(event.incident_id) || !validId(event.device_id) || typeof event.actor!=='string'
          || !(event.action_id===null || validId(event.action_id))
          || !(event.command_id===null || validId(event.command_id))
          || typeof event.at!=='string' || !Number.isFinite(Date.parse(event.at))
          || new Date(event.at).toISOString()!==event.at) return fail('Invalid device event');
      after = event.sequence;
      onEvent(event);
    };
    return () => stream.close();
  },
};
