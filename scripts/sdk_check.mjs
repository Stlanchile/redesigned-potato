// Run from the checkout root. Each invocation builds, packs and installs afresh.
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {buildBrowser,checkBrowser} from '../tests/sdk/browser.mjs';
import {examples} from '../tests/sdk/examples.mjs';
import {verifyQol} from '../tests/sdk/qol.mjs';
import {exerciseNode,host} from '../tests/sdk/hosts.mjs';
import {command,install,pack,save,types} from '../tests/sdk/package.mjs';

const [mode,output,destination]=process.argv.slice(2);
assert(['--mock','--integration'].includes(mode));
assert(output===undefined || (output==='--output' && destination));
const provided=destination || process.env.RW_CHECK_DIR;
const directory=provided ? resolve(provided) : mkdtempSync(join(tmpdir(),'roadwatch-sdk-'));
const dashboards=['empty','disabled','outage'];
const providers=mode==='--integration'?['mock','python']:['mock'];
const {RW_ELECTRON_HELPER:helper,...env}=process.env;
env.RW_CHECK_DIR=directory;
env.npm_config_offline='true';
delete env.NODE_PATH;
assert(env.ELECTRON_ARCHIVE && existsSync(env.ELECTRON_ARCHIVE),'Set ELECTRON_ARCHIVE');

async function run() {
  mkdirSync(directory,{recursive:true,mode:0o700});
  assert.equal(realpathSync(directory),directory);
  assert(!directory.startsWith(process.cwd()+'/') && directory!==process.cwd());
  const consumer=join(directory,'consumer');
  assert(!existsSync(consumer) && !existsSync(join(directory,'sdk.json')));
  const artifact=pack(directory,env);
  const node=[],browser=[];
  const browsers=join(directory,'browser');
  mkdirSync(browsers,{recursive:true});
  let firstReadMs;
  for(const provider of providers) {
    for(const scenario of [...dashboards,'token']) {
      const service=await host(provider,scenario);
      try {
        const first=provider==='mock' && scenario==='empty';
        const start=performance.now();
        if(first) install(consumer,env,artifact);
        const result=await exerciseNode(consumer,provider,scenario,service);
        if(first) {
          firstReadMs=Math.ceil(performance.now()-start);
          assert(firstReadMs<900000);
        }
        console.log('Installed Node client passed',provider,scenario,result.sdk.requests);
        node.push(result);
      } finally {await service.close();}
    }
  }
  const sample=await examples(consumer);
  const compiler=types(consumer,env);
  const size=await buildBrowser(consumer);
  size.packageBytes=artifact.bytes;
  size.node=process.version;
  size.npm=command(consumer,env,'npm',['--version'],true).trim();
  save(join(directory,'package/size.json'),size);
  for(const provider of providers) {
    for(const scenario of [...dashboards,'business']) {
      browser.push(await checkBrowser(consumer,browsers,provider,scenario,helper?{...env,RW_ELECTRON_HELPER:helper}:env));
    }
  }
  const suites=readFileSync(join(browsers,'browser'),'utf8').trim().split('\n');
  assert.deepEqual(suites,browser.map(()=>'tests/sdk_browser.cjs'));
  const injected=JSON.parse(readFileSync(join(directory,'injected.json'),'utf8'));
  const report={mode,injected,sha256:artifact.sha256,files:artifact.files.length,size,
    fresh:true,installed:true,types:compiler,tests:artifact.tests,firstReadMs,node,browser,suites,sample};
  await verifyQol(directory,consumer,artifact,providers,mode,helper?{...env,RW_ELECTRON_HELPER:helper}:env);
  save(join(directory,'sdk.json'),report);
  console.log('SDK acceptance passed',mode,report.sha256,size.gzip,'bytes gzip');
}
try { await run(); }
finally { if(!provided) rmSync(directory,{recursive:true,force:true}); }
