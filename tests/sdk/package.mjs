import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const sdk=fileURLToPath(new URL('../../packages/roadwatch-sdk',import.meta.url));
const ts=createRequire(join(sdk,'package.json'))('typescript');
export const read=path=>JSON.parse(readFileSync(path,'utf8'));
export const save=(path,value)=>writeFileSync(path,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const archive='roadwatch-sdk-0.10.8.tgz';
export const command=(cwd,env,cmd,args,quiet=false)=>execFileSync(cmd,args,{
  cwd,env,encoding:'utf8',stdio:['ignore',quiet?'pipe':'inherit','inherit'],
});

export function assertManifest(pkg, names) {
  assert.equal(pkg.name,'@roadwatch/sdk');
  assert.equal(pkg.version,'0.10.8');
  assert.equal(pkg.private,true);
  assert.equal(pkg.type,'module');
  for (const group of ['dependencies','optionalDependencies','peerDependencies','bundledDependencies']) {
    assert.deepEqual(Object.keys(pkg[group]??{}),[]);
  }
  assert.deepEqual(pkg.exports,{
    '.':{types:'./dist/index.d.ts',import:'./dist/index.js'},
    './node':{types:'./dist/node.d.ts',node:'./dist/node.js'},
  });
  const modules=['index','node','types','client','transport','errors','precision','validation',
    'runtime','agents','swarm','actions','stream','contract'];
  const expected=['package.json','README.md',...modules.flatMap(m=>['dist/'+m+'.js','dist/'+m+'.d.ts'])];
  assert.deepEqual([...names].sort(),expected.sort(),'Unexpected or missing package files');
}

export function assertFresh(dist) {
  assert(!existsSync(join(dist,'.prior')),'SDK build reused stale output');
  for (const name of ['index.js','node.js','index.d.ts','node.d.ts','contract.js']) {
    assert(readFileSync(join(dist,name)).length>0,'Missing SDK build output');
  }
}

export function pack(directory,env) {
  const dist=join(sdk,'dist');
  mkdirSync(dist,{recursive:true});
  assert.equal(realpathSync(dist),dist);
  assert.equal(ts.version,'5.9.3');
  writeFileSync(join(dist,'.prior'),'stale');
  for(const script of ['build','test:types','test']) {
    command(sdk,env,'npm',['run',script]);
    if(script==='build') assertFresh(dist);
  }
  const tests=read(join(directory,'node.json'));
  assert(tests.tests===tests.passed && tests.tests>0);
  const dest=join(directory,'package');
  mkdirSync(dest,{recursive:true});
  const tarball=join(dest,archive);
  assert(!existsSync(tarball),'Choose an unused delivery directory');
  const pack=JSON.parse(command(sdk,env,'npm',['pack','--ignore-scripts','--json','--pack-destination',dest],true));
  save(join(directory,'pack.json'),pack);
  assert.deepEqual(Object.keys(pack),['@roadwatch/sdk']);
  const result=pack['@roadwatch/sdk'];
  assert.equal(result.filename,archive);
  assertManifest(read(join(sdk,'package.json')),result.files.map(file=>file.path));
  const bytes=readFileSync(tarball);
  assert.equal(bytes.length,result.size);
  const sha256=digest(bytes);
  writeFileSync(join(dest,'SHA256SUMS'),sha256+'  '+archive+'\n',{flag:'wx'});
  return {tarball,tests,files:result.files,sha256,bytes:bytes.length};
}

export function install(root,env,artifact) {
  mkdirSync(root);
  command(root,env,'npm',['init','-y'],true);
  command(root,env,'npm',['install','--offline','--ignore-scripts','--no-audit','--no-fund',artifact.tarball]);
  const installed=join(root,'node_modules/@roadwatch/sdk');
  assert.equal(realpathSync(installed),installed);
  const names=artifact.files.map(f=>f.path);
  assertManifest(read(join(installed,'package.json')),names);
  const tree=JSON.parse(command(root,env,'npm',['ls','--all','--json'],true));
  assert.deepEqual(Object.keys(tree.dependencies),['@roadwatch/sdk']);
  assert.equal(tree.dependencies['@roadwatch/sdk'].version,'0.10.8');
  assert.deepEqual(Object.keys(tree.dependencies['@roadwatch/sdk'].dependencies??{}),[]);
  const files=artifact.files.map(({path,size})=>{
    const file=join(installed,path);
    assert.equal(realpathSync(file),file);
    const content=readFileSync(file);
    assert.equal(content.length,size);
    assert(content.equals(readFileSync(join(sdk,path))),'Installed bytes differ: '+path);
    const source=content.toString();
    assert.doesNotMatch(source,/\/home\/|\/tmp\/|BEGIN [A-Z ]*PRIVATE KEY|rw_session=|roadwatch-mock-only|sk-[A-Za-z0-9]{24}/);
    if(path.startsWith('dist/')) {
      for(const {fileName} of ts.preProcessFile(source,true,true).importedFiles) {
        assert.match(fileName,/^\.\/[a-z]+\.js$/);
        assert(names.includes('dist/'+fileName.slice(2)),'Dangling module reference');
        assert.equal(realpathSync(join(dirname(file),fileName)),join(dirname(file),fileName));
      }
    }
    return {path,size,sha256:digest(content)};
  });
  save(join(root,'../package/files.json'),files);
  save(join(root,'tree.json'),tree);
  for(const name of ['check-node','check-browser','journey','fixtures','cut']) {
    copyFileSync('tests/sdk/'+name+'.mjs',join(root,name+'.mjs'));
  }
  const probe=command(root,env,'node',['--input-type=module','-e',
    "import {createRoadWatch} from '@roadwatch/sdk'; console.log(typeof createRoadWatch)"],true);
  assert.equal(probe.trim(),'function');
}

export function types(root,env) {
  copyFileSync(join(sdk,'test/consumer.ts'),join(root,'consumer.mts'));
  save(join(root,'tsconfig.json'),{...read(join(sdk,'test/tsconfig.json')), files:['consumer.mts','examples/team.mts']});
  assert(!readdirSync(root).includes('src'));
  command(root,env,process.execPath,[join(sdk,'node_modules/typescript/bin/tsc'),'-p','tsconfig.json']);
  return ts.version;
}
