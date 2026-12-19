import assert from 'node:assert/strict';
import {execFile, execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {fixture} from '../../frontend/dev/fixture.mjs';

const vite=createRequire(new URL('../../frontend/package.json',import.meta.url))('vite');

async function bundle(root, entry) {
  const output=await vite.build({configFile:false,root,envDir:false,logLevel:'error',build:{
    write:false, minify:true, target:'es2023',rolldownOptions:{output:{minify:true}},
    lib:{entry:join(root,entry),formats:['es'],fileName:()=>entry},
  }});
  const chunks=[output].flat().flatMap(row=>row.output);
  assert(chunks.length && chunks.every(chunk=>chunk.type==='chunk'));
  for(const {code,moduleIds} of chunks) {
    assert.doesNotMatch(code,/Bearer |process\.env|['"]node:|\/home\/|\.\/src\//);
    for(const id of moduleIds) if(!id.startsWith('\0')) assert(id.startsWith(root+'/'),'Non-consumer module');
  }
  return chunks;
}

export async function buildBrowser(root) {
  assert.equal(vite.version,'8.4.2');
  writeFileSync(join(root,'all.mjs'),"export * from '@roadwatch/sdk';\n");
  const runtime=await bundle(root,'all.mjs');
  const entry=runtime.find(chunk=>chunk.isEntry);
  assert.deepEqual([...entry.exports].sort(),['RoadWatchError','createRoadWatch']);
  for(const name of ['runtime','agents','swarm','actions','stream','transport','validation','precision','contract']) {
    assert(runtime.some(chunk=>chunk.moduleIds.some(id=>id.endsWith('/@roadwatch/sdk/dist/'+name+'.js'))),name);
  }
  const chunks=runtime.map(({fileName,code})=>({
    fileName,bytes:Buffer.byteLength(code),gzip:execFileSync('gzip',['-n','-9','-c'],{input:code}).length,
  }));
  const gzip=chunks.reduce((sum,c)=>sum+c.gzip,0);
  assert(gzip>0 && gzip<=30720,'SDK exceeds gzip budget');
  const page=await bundle(root,'check-browser.mjs');
  assert.equal(page.length,1);
  writeFileSync(join(root,'page.js'),page[0].code);
  writeFileSync(join(root,'sdk.html'),`<!doctype html><html lang="zh"><meta charset="utf-8">
<title>RoadWatch SDK 同源消费</title><main>合成演练</main>
<script type="module">import {check,browserDoctor} from './page.js'; window.runSDK=check; window.doctor=browserDoctor;</script></html>\n`);
  return {vite:vite.version,command:'gzip -n -9 -c',chunks,gzip,raw:chunks.reduce((sum,c)=>sum+c.bytes,0)};
}

export async function checkBrowser(root, directory, provider, mode, env) {
  // Serve exactly the two installed-consumer assets. The normal proxy, origin
  // checks and Vite filesystem restrictions are unchanged.
  function site(req,res,next) {
    if(!['/sdk.html','/page.js'].includes(req.url)) return next();
    res.setHeader('Content-Type',req.url.endsWith('.html')?'text/html':'text/javascript');
    res.end(readFileSync(join(root,req.url)));
  }
  const service=await fixture(provider==='mock',false,mode==='business'?undefined:mode,site);
  try {
    const {stdout}=await promisify(execFile)('scripts/test-electron.sh',['sdk'],{
      env:{...env,SDK_ORIGIN:service.url,SDK_PROVIDER:provider,SDK_MODE:mode,RW_CHECK_DIR:directory},
      timeout:75000,
    });
    console.log(stdout.trim());
    return JSON.parse(readFileSync(join(directory,provider+'-'+mode+'-browser.json')));
  } finally {await service.close();}
}
