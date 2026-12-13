import assert from 'node:assert/strict';
import { journeys } from '../../contracts/journeys.mjs';

async function packet(response, sse, replay) {
  let cursor = 0, completed;
  const reader = response.body.getReader();
  let bytes = Buffer.alloc(0);
  try {
    while (bytes.length < 32*1024*1024+5) {
      const {done,value} = await reader.read();
      assert(!done,'Stream ended without a complete record');
      bytes = Buffer.concat([bytes,value]);
      if (sse) {
        while (bytes.includes('\n\n')) {
          const end = bytes.indexOf('\n\n');
          const record = bytes.subarray(0,end).toString();
          bytes = bytes.subarray(end+2);
          if (record.startsWith(':')) {
            assert.equal(record,': heartbeat');
            if (completed) return completed;
            continue;
          }
          const [,id,json] = /^id: (\d+)\ndata: (.+)$/.exec(record);
          const event = JSON.parse(json);
          assert.equal(event.sequence,Number(id));
          assert.equal(event.event_id,event.session_id+'/'+id);
          if (!replay) return event;
          assert.equal(event.sequence,++cursor);
          replay(event);
          if (event.type==='session.completed') completed = event;
        }
      } else {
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
    }
    assert.fail('Oversize stream record');
  } finally { await reader.cancel(); }
}

export async function exercise(url, validate) {
  let cookie;
  await journeys(async (method,path,data,status,extra) => {
    const headers = {origin:url};
    if (cookie) headers.cookie = cookie;
    const json = data && !(data instanceof URLSearchParams);
    if (json) headers['content-type']='application/json';
    const response = await fetch(url+path,{method,headers:{...headers,...extra},redirect:'manual',
      body:json?JSON.stringify(data):data, signal:AbortSignal.timeout(8000)});
    if(response.status!==status) assert.fail(method+' '+path+' expected '+status+' received '+response.status+' '+(await response.text()).slice(0,300));
    const mime = response.headers.get('content-type')?.split(';')[0];
    let value;
    if(status===303) {
      assert.equal(response.headers.get('location'),'/index.html#tunnel');
      cookie=response.headers.get('set-cookie').split(';')[0];
      assert.match(cookie,/^rw_session=.+/);
    } else if(mime==='application/json') value=await response.json();
    else if(path.split('?')[0].endsWith('/stream')) value=await packet(response,mime==='text/event-stream',
      path.endsWith('?after=0') && !extra ? event => validate({method,path,data,status,mime,value:event,
        headers:new Headers(headers),response}) : null);
    else if(mime==='text/html') value=await response.text();
    else {
      value=Buffer.from(await response.arrayBuffer());
      if(mime?.startsWith('image/')) assert.equal(value.readUInt16BE(0),mime==='image/jpeg'?0xffd8:0x8950);
    }
    validate({method,path,data,status,mime,value,headers:new Headers({...headers,...extra}),response});
    return value;
  });
}
