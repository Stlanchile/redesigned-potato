import assert from 'node:assert/strict';
import { journeys } from '../../contracts/journeys.mjs';

const sessionTerminals = new Set(['session.completed', 'session.cancelled', 'session.failed']);

function toolAttempts() {
  const attempts = new Map();
  return ({type, payload}) => {
    if (sessionTerminals.has(type)) {
      for (const [id, attempt] of attempts) {
        assert(attempt.closed, type+' left an open tool attempt '+id);
      }
    }
    if (!type.startsWith('tool.') || !payload.call_id) return;
    const id = payload.call_id;
    if (payload.reason === 'interrupted' || payload.reason === 'cancelled') {
      assert.equal(type,'tool.failed', id+' must close as tool.failed');
      assert.equal(payload.outcome,'failed', id+' must record a failed outcome');
    }
    if (type === 'tool.started' || type === 'tool.rejected') {
      assert(!attempts.has(id), type+' reused a tool call_id '+id);
      // Rejections happen before dispatch and have no tool.started event.
      attempts.set(id, {payload, closed:type==='tool.rejected'});
      return;
    }
    const attempt = attempts.get(id);
    assert(attempt, type+' has no tool.started event for '+id);
    assert(!attempt.closed, type+' repeats a terminal event for '+id);
    for (const field of ['tool', 'agent', 'requested_by', 'message_id', 'source', 'arguments']) {
      assert.deepEqual(payload[field], attempt.payload[field], type+' changed '+field+' for '+id);
    }
    attempt.closed = true;
  };
}

export async function readSse(response, {sessionId, after, until, validate, device=false}) {
  let cursor = after, incident, finished;
  const audit = until && toolAttempts();
  const reader = response.body.getReader();
  let bytes = Buffer.alloc(0);
  try {
    while (bytes.length < 32*1024*1024) {
      const {done,value} = await reader.read();
      assert(!done,'Stream ended without a complete record');
      bytes = Buffer.concat([bytes,value]);
      let end;
      while ((end = bytes.indexOf('\n\n')) !== -1) {
        const record = bytes.subarray(0,end).toString();
        bytes = bytes.subarray(end+2);
        if (record.startsWith(':')) {
          assert.equal(record,': heartbeat');
          if (finished) return finished;
          continue;
        }
        const frame = /^id: (\d+)\ndata: (.+)$/.exec(record);
        assert(frame,'Malformed SSE frame');
        const [,id,json] = frame;
        const event = JSON.parse(json);
        assert.equal(device ? event.operation_id : event.session_id,sessionId);
        incident ??= event.incident_id;
        assert.equal(event.incident_id,incident);
        assert.equal(event.sequence,Number(id));
        assert.equal(event.event_id,sessionId+'/'+id);
        assert.equal(event.sequence,++cursor);
        validate(event);
        if (!audit) return event;
        audit(event);
        if (event.type===until) finished = event;
      }
    }
    assert.fail('Oversize SSE record');
  } finally { await reader.cancel(); }
}

async function robotFrame(response) {
  const reader = response.body.getReader();
  let bytes = Buffer.alloc(0);
  try {
    while (bytes.length < 32*1024*1024+5) {
      const {done,value} = await reader.read();
      assert(!done,'Stream ended without a complete record');
      bytes = Buffer.concat([bytes,value]);
      while (bytes.length >= 5) {
        const kind = bytes[0], size = bytes.readUInt32BE(1);
        if (kind === 0) {
          assert.equal(size,0);
          bytes=bytes.subarray(5);
          continue;
        }
        assert([1,2].includes(kind) && size>0 && size<=32*1024*1024);
        if(bytes.length<5+size) break;
        assert.equal(bytes.readUInt16BE(5),kind===1?0xffd8:0x8950);
        return bytes.subarray(5,5+size);
      }
    }
    assert.fail('Oversize stream record');
  } finally { await reader.cancel(); }
}

export async function exercise(url, validate, run = journeys) {
  let cookie;
  return run(async (method,path,data,status,extra,{expectedMime,streamUntil,expectedCode,raw} = {}) => {
    const headers = new Headers({origin:url});
    if (cookie) headers.set('cookie',cookie);
    const json = data && !(data instanceof URLSearchParams);
    if (json) headers.set('content-type','application/json');
    for (const [name, value] of Object.entries(extra ?? {})) {
      if (value === null) headers.delete(name);
      else headers.set(name,value);
    }
    const response = await fetch(url+path,{method,headers,redirect:'manual',
      body:json && !raw ? JSON.stringify(data) : data, signal:AbortSignal.timeout(8000)});
    assert.equal(response.status,status,method+' unexpected status for HTTP journey');
    if (expectedCode) assert.equal(response.headers.get('X-RoadWatch-Error-Code'),expectedCode);
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (expectedMime) assert.equal(mime,expectedMime,path+' response MIME type differs from evidence metadata');
    const validateValue = value => validate({method,path,data,status,mime,value,headers,response});
    if (mime==='text/event-stream') {
      const target = new URL(path,url);
      const after = Number(headers.get('Last-Event-ID') || target.searchParams.get('after') || 0);
      if (path.startsWith("/api/device-operations/")) return readSse(response, {
        sessionId:target.pathname.split("/").at(-2), after, validate:validateValue, device:true});
      const until = streamUntil ?? (path.endsWith('?after=0') && after===0 ? 'session.completed' : undefined);
      if (until) assert.equal(after,0,'Tool attempt checks require the complete SSE journal');
      return readSse(response, {sessionId:target.pathname.split('/').at(-2), after, until, validate:validateValue});
    }
    let value;
    if(status===303) {
      assert.equal(response.headers.get('location'),'/index.html#tunnel');
      cookie=response.headers.get('set-cookie').split(';')[0];
      assert.match(cookie,/^rw_session=.+/);
    } else if(mime==='application/json') value=await response.json();
    else if(mime==='text/html') value=await response.text();
    else if(new URL(path,url).pathname.endsWith('/stream')) value=await robotFrame(response);
    else {
      value=Buffer.from(await response.arrayBuffer());
      if(mime?.startsWith('image/')) assert.equal(value.readUInt16BE(0),mime==='image/jpeg'?0xffd8:0x8950);
    }
    validateValue(value);
    return value;
  });
}
