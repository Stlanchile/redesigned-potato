import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {assertFresh, assertManifest} from '../../../tests/sdk/package.mjs';
import pkg from '../package.json' with {type:'json'};
import spec from '../../../contracts/openapi.json' with {type:'json'};

const root=fileURLToPath(new URL('..',import.meta.url));
const files=['package.json','README.md',...readdirSync(join(root,'dist')).map(f=>'dist/'+f)];

test('T15 reject missing entrypoints, declarations, private material and missing export conditions',()=>{
  assertManifest(pkg,files);
  for(const name of ['dist/node.js','dist/index.d.ts','dist/contract.js','README.md']) {
    assert.throws(()=>assertManifest(pkg,files.filter(f=>f!==name)));
  }
  assert.throws(()=>assertManifest(pkg,[...files,'credentials']));
  for(const change of [{exports:{'.':pkg.exports['.']}},{private:false},{dependencies:{react:'*'}}]) {
    assert.throws(()=>assertManifest({...pkg,...change},files));
  }
});

test('T15 a no-op build cannot reuse dist, and changed declarations break a real TypeScript consumer',t=>{
  const dir=mkdtempSync(join(tmpdir(),'sdk-gate-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const installed=join(dir,'node_modules/@roadwatch/sdk');
  const dist=join(installed,'dist');
  mkdirSync(installed,{recursive:true});
  cpSync(join(root,'dist'),dist,{recursive:true});
  cpSync(join(root,'package.json'),join(installed,'package.json'));
  assertFresh(dist);
  writeFileSync(join(dist,'.prior'),'stale');
  assert.throws(()=>assertFresh(dist),/reused/);
  writeFileSync(join(dir,'probe.mts'),"import {createRoadWatch} from '@roadwatch/sdk';\n"+
    "const count: number = (await createRoadWatch().agents.status()).total_sessions;\n");
  const compile=()=>spawnSync(process.execPath,[join(root,'node_modules/typescript/bin/tsc'),
    '--module','NodeNext','--target','ES2023','--strict','--noEmit','probe.mts'],{cwd:dir,encoding:'utf8'});
  assert.equal(compile().status,0);
  const file=join(dist,'contract.d.ts');
  writeFileSync(file,readFileSync(file,'utf8').replace('total_sessions: number','total_sessions: string'));
  const result=compile();
  assert.notEqual(result.status,0);
  assert.match(result.stdout,/TS2322/);
});

test('T15 quickstart inventories all operations, exact templates and machine codes',()=>{
  const doc=readFileSync(new URL('../../../docs/sdk-quickstart.md',import.meta.url),'utf8');
  const operations=Object.entries(spec.paths).flatMap(([path,ops])=>
    Object.entries(ops).map(([method,{operationId}])=>[operationId,method.toUpperCase()+' '+path]));
  assert.equal(spec.info.version,'0.11.2');
  assert.equal(operations.length,76);
  assert.equal(operations.filter(([,route])=>route.includes(' /api/telemetry/')).length,4);
  assert.equal(operations.filter(([,route])=>/ \/api\/(work-orders|notifications|dispatch)(\/|$)/.test(route)).length,10);
  assert.equal(pkg.version,'0.10.8');
  for(const [id,path] of operations) {
    assert(doc.includes('`'+id+'` | `'+path+'`'),id);
  }
  for(const [code,action] of Object.entries(spec['x-roadwatch-recovery'])) {
    assert(doc.split('\n').some(line=>line.startsWith('| `'+action+'` |') && line.includes('`'+code+'`')),code);
  }
});
