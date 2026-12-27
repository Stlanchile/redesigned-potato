import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, readFile, rm, readdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {files, build} from '../fusion01/build.mjs';
import {listen} from '../docs/external-dashboard/proxy.mjs';

const directory = await mkdtemp(join(tmpdir(), 'roadwatch-fusion01-'));
after(() => rm(directory, {recursive:true, force:true}));
await build(directory);
const load = name => import(pathToFileURL(join(directory,'fusion',name+'.mjs')));
const {destination, imageURL, journal, route, verifyReceipt} = await load('api');
const {orderQueue,orderMetric} = await load('orders');
const {project} = await load('telemetry');
const {csv, esc} = await load('ui');

const mid = 'MIS-'+'e'.repeat(32);
const eid = 'EV-'+'6'.repeat(32);
const obs = 'OBS-'+'d'.repeat(32);
const event = 'EVT-API-0123456789AB';
const original = '/api/evidence/'+eid+'/image';
const order = 'WO-MAN-'+'0'.repeat(32);
const id = randomUUID();
const mission = {mission_id:mid, revision:3};
const capture = {resource:'captures', mid, body:JSON.stringify({target_id:'P04-CAB',action_id:id,expected_revision:3})};
const photo = {mission_id:mid, revision:4, status:'active', evidence_id:eid, image_url:original, sha256:'4'.repeat(64)};

test('01 build exposes separate, self-contained offline and session entry points', async () => {
  const index = await readFile(join(directory,'index.html'),'utf8');
  const demo = await readFile(join(directory,'offline.html'),'utf8');
  assert.match(index,/data-mode="session"/);
  assert.match(index,/src="\/fusion\/app.mjs"/);
  assert.doesNotMatch(index,/data:video|XL-001|suppliedPhotos|<iframe/i);
  assert.match(demo,/data-mode="offline"/);
  assert.match(demo,/data:video\/mp4;base64,/);
  assert.match(demo,/id="cloud-data"/);
  assert.match(demo,/XL-001/);
  assert.doesNotMatch(demo,/<script\s+src=|\/fusion\/app\.mjs|\/api\/missions/i);
  // The original offline knowledge page uses a local blob to preview a user-selected PDF.
  assert.deepEqual(demo.match(/<iframe\b[^>]+/gi),['<iframe title="PDF 附件" src="\'+previewURL+\'"']);
  assert.match(demo,/frame-src blob:/);
  assert.match(index,/frame-src 'none'/);
  const output = await readdir(directory,{recursive:true,withFileTypes:true});
  const paths = output.filter(f=>f.isFile()).map(f=>join(f.parentPath,f.name).slice(directory.length));
  assert.deepEqual(paths.sort(),[...files.keys()].sort());
  assert.equal((await readFile(join(directory,'fusion/cloud.xyzi'))).length%16,0);
});

test('proxy accepts only loopback session and serves an explicit asset list', async t => {
  let session=false;
  const backend = createServer((req,res) => {
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({authentication:{mode:session?'session':'local_trusted'}}));
  });
  t.after(()=>{backend.close();backend.closeAllConnections();});
  backend.listen(0,'127.0.0.1');
  await once(backend,'listening');
  const options={backend:'http://127.0.0.1:'+backend.address().port,port:0,directory,assets:files};
  await assert.rejects(listen({...options,backend:'http://localhost:9000'}),/127.0.0.1/);
  await assert.rejects(listen(options),/session/);
  session=true;
  const proxy=await listen(options);
  t.after(()=>{proxy.close();proxy.closeAllConnections();});
  const base='http://127.0.0.1:'+proxy.address().port;
  for (const [path,type] of files) {
    const response=await fetch(base+path,{method:'HEAD'});
    assert.equal(response.status,200,path);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.headers.get('content-type').split(';')[0],type);
  }
  for (const path of ['/fusion/telemetry.json','/fusion/../sim','/rgb1','/fusion/%2e%2e%2fserver.py',
    '/fusion01/01.zip','/session','/fusion/simulator/run.py','/fusion/prototype/shell.html']) {
    assert.equal((await fetch(base+path)).status,404,path);
  }
  assert.equal((await fetch(base+'/',{method:'POST'})).status,405);
});

test('typed routes, existing redirects, protected image references, text and CSV escaping', () => {
  assert.equal(route({hash:'#tunnel'}).key,'inspect');
  const alert = 'TEL-'+'c'.repeat(32);
  assert.equal(route({hash:'#/telemetry?alert_id='+alert}).alert,alert);
  assert.equal(route({hash:'#/telemetry?alert_id='+alert+'&alert_id='+alert}),undefined);
  const url=new URL('http://127.0.0.1/index.html?mission='+mid+'&view=report#tunnel');
  assert.deepEqual(route(url),{key:'inspect',mid,ref:'report',hash:'#/missions/'+mid+'/report'});
  assert.equal(route({hash:'#/data/'+mid+'/'+eid}).ref,eid);
  assert.equal(route({hash:'#/risk/'+mid+'/'+obs}).ref,obs);
  assert.equal(route({hash:'#/risk/'+mid+'/'+eid}).ref,eid);
  assert.equal(route({hash:'#/events/'+event}).dispatch.preset.incident_id,event);
  assert.equal(route({hash:'#/work-orders/'+order}).dispatch.id,order);
  assert.equal(route({hash:'#/notifications?mission_id='+mid}).dispatch.inbox,true);
  for (const hash of ['#/missions/XL-001','#/data/'+mid+'/../api','#/detect/'+mid+'/'+obs,
    '#orders/ledger?status=draft&status=approved','#orders/ledger?cursor=bad','#orders/ledger?__proto__=bad',
    '#orders/filter?owner_role=%3Cscript%3E','#orders/messages?source=manual','#orders/mine?mission_id=XL-001',
    '#/events/../../server.py','#/missions/'+mid+'?view=report','#/risk/'+mid+'/'+event,'#constructor']) {
    assert.equal(route({hash}),undefined,hash);
  }
  const desk=route({hash:'#orders/ledger/approved?priority=low&owner_role=Team+A'});
  assert.equal(desk.phase,'approved');
  assert.deepEqual(desk.dispatch.preset,{priority:'low',owner_role:'Team A'});
  assert.equal(imageURL(photo),original);
  assert.throws(()=>imageURL({...photo,image_url:'//somewhere/image'}));
  assert.throws(()=>imageURL({...photo,evidence_id:'EV-0001'}));
  assert.equal(esc('<img "a">&'), '&lt;img &quot;a&quot;&gt;&amp;');
  assert.equal(csv([['=1','"quoted"','\t+2']]),'\ufeff"\'=1","""quoted""","\'\t+2"');
});

test('a lost capture is recovered across reload with the original body and capture header only', async () => {
  const values = new Map();
  const storage = {setItem:(k,v)=>values.set(k,v), getItem:k=>values.get(k), removeItem:k=>values.delete(k)};
  const requests=[];
  const send=async (path,_,options)=>{
    requests.push([path,options]);
    if (requests.length===1) throw new TypeError('reply lost');
    return {status:201,value:photo};
  };
  const write=journal(storage,send);
  const attempt=write.write(mission,'captures',{target_id:'P04-CAB'});
  assert.throws(()=>write.write(mission,'captures',{}),/待核对/);
  await assert.rejects(attempt,/回执中断/);
  assert.equal(values.size,1);
  const reload=journal(storage,send);
  assert.equal((await reload.retry()).value,photo);
  assert.deepEqual(requests[0],requests[1]);
  const [path,options]=requests[0];
  assert.equal(path,'/api/missions/'+mid+'/captures');
  assert.equal(options.capture,true);
  assert.equal(JSON.parse(options.body).expected_revision,3);
  assert.equal(values.size,0);
  assert.equal(reload.pending,undefined);
});

test('pending writes survive ambiguous responses but confirmed conflicts require a new decision', async () => {
  for (const value of [{...photo,revision:5},{...photo,mission_id:'MIS-'+'0'.repeat(32)},
    {...photo,sha256:'12'},{...photo,image_url:'/wrong'}]) assert(!verifyReceipt(capture,201,value));
  assert(!verifyReceipt(capture,202,photo));
  assert(verifyReceipt(capture,201,photo));
  const rejected=Object.assign(Error('conflict'),{code:'REVISION_CONFLICT',rejected:true});
  let calls=0;
  const journalWithConflict=journal(undefined,async()=>{
    if (!calls++) return {status:200,value:photo};
    throw rejected;
  });
  await assert.rejects(journalWithConflict.write(mission,'captures',{}),/回执/);
  await assert.rejects(journalWithConflict.retry(),/conflict/);
  assert(!journalWithConflict.pending);
  assert.equal(calls,2);
  for (const op of [{...capture,mid:'../../swarm'},{...capture,resource:'../actions'},
    {...capture,resource:'follow-ups'}, {...capture,body:'{}'}]) {
    assert.throws(()=>destination(op));
    assert.equal(journal({getItem:()=>JSON.stringify(op)}).pending,undefined);
  }
});

test('sensor freshness is per channel, loss of connection clears alarms, only synthetic values can be inserted', () => {
  const data={enabled:true,link:'connected',recording:true,source:{source_id:'TRON1-SIM',origin:'synthetic'},
    controls:{alarms_complete:true,alarms:['ch4','smoke'],buzzer:true},channels:{
      ch4:{available:true,ttl_seconds:5,age_seconds:3,value:12,unit:'%LEL',sampled_at:'2026-08-07T10:00:01Z',quality:'ok'},
      co:{available:false,value:30,module_status:'timeout'},
    }};
  const live=project(data,1000);
  assert(live.canInsert);
  assert.equal(live.rows[0].value,'12 %LEL');
  assert(live.rows[0].alert);
  assert.match(live.rows[2].value,/超时/);
  assert.equal(live.rows.at(-2).value,'已触发');
  assert.equal(live.rows.at(-1).value,'鸣响');
  assert.equal(project(data,2000).canInsert,false);
  assert(!project({...data,source:{origin:'physical'}},0).canInsert);
  for (const stale of [project(data,5000),project({...data,link:'disconnected'},0),project(null,10)]) {
    assert(!stale.canInsert);
    assert(stale.rows.every(row=>!row.time && !row.alert && row.value==='未知'));
  }
});

test('work-order summaries use opaque cursors and fail closed on duplicate or incomplete pages', async () => {
  const first={items:[{order_id:order}],next_cursor:'test+/=',total:2};
  const second={items:[{order_id:'WO-'+event}],next_cursor:null,total:2};
  const urls=[];
  const queue=await orderQueue(async path=>{urls.push(path);return urls.length===1?first:second;},{mission_id:mid});
  assert.equal(queue.items.length,2);
  assert.equal(new URLSearchParams(urls[1].split('?')[1]).get('cursor'),first.next_cursor);
  assert(urls.every(url=>url.includes(mid)));
  const filtered=await orderQueue(async path=>{
    const params=new URLSearchParams(path.split('?')[1]);
    assert.deepEqual(Object.fromEntries(params),{status:'approved',cursor:first.next_cursor});
    return second;
  },{status:'approved'},first);
  assert.equal(filtered.items.length,2);
  for (const bad of [first,{...second,items:first.items},{...second,total:1},{...second,items:[]}]) {
    await assert.rejects(orderQueue(async path=>path.includes('cursor=')?bad:first),/工单/);
  }
});

test('a confirmed camera refusal after a lost request allows a subsequent text-only observation', async () => {
  const send=async (_, __, {capture})=>{
    if (!capture) return {status:201,value:{mission_id:mid,revision:4,status:'active',observation_id:obs}};
    throw Object.assign(Error('相机不可用'),{code:'CAMERA_UNAVAILABLE',rejected:true});
  };
  let uncertain=true;
  const ledger=journal(undefined,(...args)=>{
    if (uncertain) throw TypeError('lost');
    return send(...args);
  });
  await assert.rejects(ledger.write(mission,'captures',{target_id:'P04-CAB'}),/回执/);
  uncertain=false;
  await assert.rejects(ledger.retry(),/相机/);
  assert(!ledger.pending);
  const result=await ledger.write(mission,'observations',{target_id:'P04-CAB',result:'normal',evidence_ids:[]});
  assert.equal(result.value.observation_id,obs);
});

test('each selected original has a separate risk row, with no contribution from feedback or replaced observations', async () => {
  const {riskRows}=await load('risks');
  const second='EV-'+'7'.repeat(32);
  const point={target_id:'P04-CAB',observation_id:obs};
  const source={...point,evidence_id:eid,purpose:'observation'};
  const m={status:'active',observations:[{...point,result:'abnormal'},
    {...point,observation_id:'old',result:'abnormal',superseded_by:obs}],
    evidence:[source,{...source,evidence_id:second,event_id:event},{...point,purpose:'feedback',feedback_for:event}]};
  assert.deepEqual(riskRows(m).map(({id,phase})=>[id,phase]),[[second,3],[eid,2]]);
  const [missing]=riskRows({...m,evidence:[]});
  assert.deepEqual([missing.id,missing.phase],[obs,1]);
});

test('order metrics use the terminal accepted version, preserve unknown deadlines, and normalize offsets', () => {
  const item={order_id:order,status:'approved',accepted:false,created_at:'2026-12-23T19:23:14.018Z',
    updated_at:'2026-12-24T08:09:10.011+08:00',due_at:null,source:'manual',version:1};
  assert.equal(orderMetric(item).created,'2026-12-24 03:23:14');
  assert.equal(orderMetric(item).closed,'');
  assert.equal(orderMetric(item).due,'');
  assert.equal(orderMetric({...item,status:'needs_review'}).closed,'');
  assert.equal(orderMetric({...item,status:'rejected'}).stage,'已拒绝');
  assert.throws(()=>orderMetric({...item,status:'resolved'}));
  const resolved=orderMetric({...item,status:'resolved',accepted:true,relation:'supplement'});
  assert.equal(resolved.closed,'2026-12-24 08:09:10');
  assert.equal(resolved.type,'补充协作单');
  assert.equal(resolved.stage,'已验收');
});
