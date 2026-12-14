const base = '/api/device-operations';
function path(id) {
  if (!/^DOP-[a-f0-9]{32}$/.test(id)) throw new TypeError('Invalid operation ID');
  return base+'/'+id;
}

async function request(url, body) {
  const options = {mode:'same-origin',redirect:'error'};
  if (body !== undefined) Object.assign(options, {
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
  });
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error), {status:response.status,code:data.code});
  return data;
}

export const devices = {
  discover: () => request('/api/devices'),
  history: filters => request(base+'?'+new URLSearchParams(filters)),
  propose: body => request(base,body),
  get: id => request(path(id)),
  act: (id,body) => request(path(id)+'/actions',body),
  subscribe(id, onEvent, after=0, onError=()=>{}) {
    if (!Number.isSafeInteger(after) || after<0) throw new TypeError('Invalid cursor');
    const stream = new EventSource(path(id)+'/stream?after='+after);
    stream.onerror = onError;
    stream.onmessage = message => {
      const event = JSON.parse(message.data);
      if (event.operation_id!==id || event.sequence!==after+1 || message.lastEventId!==String(event.sequence)
          || event.event_id!==id+'/'+event.sequence || event.provenance!=='simulation') {
        stream.close();
        return onError(new Error('Invalid device event'));
      }
      after = event.sequence;
      onEvent(event);
    };
    return () => stream.close();
  },
};
