import {once} from 'node:events';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';

// The relay accepts only the current synthetic request. Forward the exact bytes,
// consume and validate the complete upstream 202, then cut the downstream TCP
// socket while the SDK is still expecting the remainder of the declared length.
export async function truncate(url, init, accepted) {
  const path=new URL(url).pathname;
  let failure;
  const relay=createServer(async(req,res)=>{
    try {
      assert.equal(req.method,'POST');
      assert.equal(req.url,path);
      const chunks=[];
      for await(const chunk of req) chunks.push(chunk);
      const body=Buffer.concat(chunks);
      assert(body.equals(Buffer.from(init.body)));
      const reply=await fetch(url,{...init,body});
      const bytes=Buffer.from(await reply.arrayBuffer());
      assert.equal(reply.status,202);
      assert(path.endsWith('/'+JSON.parse(bytes).session_id+'/actions'));
      const id=reply.headers.get('X-Request-ID');
      assert.match(id,/^[a-f0-9]{32}$/);
      accepted.push(id);
      res.writeHead(202,{'Content-Type':'application/json','Content-Length':bytes.length,
        'X-Request-ID':id,Connection:'close'});
      res.write(bytes.subarray(0,1));
      res.socket.end();
    } catch(error) {failure=error;res.destroy();}
  });
  relay.listen(0,'127.0.0.1');
  await once(relay,'listening');
  try {
    return await fetch('http://127.0.0.1:'+relay.address().port+path,{
      method:'POST',body:init.body,signal:init.signal,redirect:'error',
    });
  } finally {
    await new Promise(resolve=>relay.close(resolve));
    if(failure) throw failure;
  }
}

// Pass through exactly one complete real v1 frame before cutting the reader.
// The consumer must resume at that same ID, even if its snapshot is further ahead.
export function interruptStream(response,after) {
  assert.equal(response.status,200);
  const reader=response.body.getReader();
  const decoder=new TextDecoder('utf-8',{fatal:true});
  const body=new ReadableStream({
    async start(controller) {
      let text='';
      try {
        for(;;) {
          const {value,done}=await reader.read();
          assert(!done);
          text+=decoder.decode(value,{stream:true});
          const match=/^id: (\d+)\ndata: .+\n\n/m.exec(text);
          if(match) {
            assert.equal(BigInt(match[1]),BigInt(after)+1n);
            controller.enqueue(new TextEncoder().encode(match[0]));
            controller.close();
            return;
          }
          assert(text.length<=1024*1024);
        }
      } finally {
        await reader.cancel();
        reader.releaseLock();
      }
    },
    cancel(){return reader.cancel();},
  });
  return new Response(body,{headers:response.headers});
}
