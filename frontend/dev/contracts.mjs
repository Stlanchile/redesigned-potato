import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import { exercise } from './interactions.mjs';
import { fixture } from './fixture.mjs';
import { exerciseActions } from '../../tests/api_actions_journey.mjs';
import { faultJourney } from '../../contracts/journeys.mjs';
import { telemetryJourney } from '../../contracts/telemetry.mjs';

const read = name => JSON.parse(readFileSync(new URL('../../contracts/'+name+'.json',import.meta.url)));
const spec = read('openapi');
const inventory = read('coverage');
assert.equal(spec.openapi,'3.1.1');
assert.equal(spec.info.version,'0.11.2');
assert.equal(spec.jsonSchemaDialect,'https://json-schema.org/draft/2020-12/schema');
const ajv = new Ajv({strictTypes:false, strictRequired:false, inlineRefs:false});
const root = 'https://roadwatch.invalid/contracts';
ajv.addKeyword('components');
ajv.addSchema({components:spec.components},root);
const validators = new Map();
function compile(schema) {
  assert(schema,'Missing schema');
  if(!validators.has(schema)) {
    const qualified = JSON.stringify(schema,(key,value) =>
      key==='$ref' && value.startsWith('#/') ? root+value : value);
    validators.set(schema,ajv.compile(JSON.parse(qualified)));
  }
  return validators.get(schema);
}
function check(schema,value,label,expected=true) {
  const validate = compile(schema);
  if(validate(value)!==expected) {
    throw Error(label+' '+ajv.errorsText(validate.errors));
  }
}
function headerSchema(header) {
  if (!header.$ref) return header.schema;
  const name = /^#\/components\/headers\/(\w+)$/.exec(header.$ref)?.[1];
  assert(name && Object.hasOwn(spec.components.headers,name),'Unknown response header reference');
  const resolved = spec.components.headers[name];
  assert.equal(resolved.required,true);
  return resolved.schema;
}

const recovery = spec['x-roadwatch-recovery'];
const definitions = spec.components.headers;
assert.deepEqual(Object.keys(recovery), definitions.RoadWatchErrorCode.schema.enum);
assert.deepEqual([...new Set(Object.values(recovery))], definitions.RoadWatchRecovery.schema.enum);
assert.equal(Object.keys(recovery).length,29);
assert.equal(definitions.RoadWatchRecovery.schema.enum.length,7);

function validPair(status, code, action) {
  if (status < 400) return code === null && action === null;
  return Object.hasOwn(recovery,code) && recovery[code] === action;
}

for (const {status,code,recovery:action,valid} of read('error-cases')) {
  assert.equal(validPair(status,code,action),valid);
}
const schemas = Object.keys(spec.components.schemas);
for(const key of schemas) compile({$ref:'#/components/schemas/'+key});
const routes = [];
for(const [path,item] of Object.entries(spec.paths)) {
  for(const [verb,operation] of Object.entries(item)) {
    const method = verb.toUpperCase();
    const {operationId} = operation;
    assert(inventory.some(row=>row.operationId===operationId && row.method===method && row.path===path),operationId);
    const params = operation.parameters??[];
    assert.deepEqual(params.filter(p=>p.in==='path' && p.required).map(p=>p.name).sort(),
      [...path.matchAll(/\{(\w+)\}/g)].map(m=>m[1]).sort(),operationId);
    for(const parameter of params) compile(parameter.schema);
    for(const entry of [operation.requestBody,...Object.values(operation.responses)]) {
      for(const media of Object.values(entry?.content??{})) if(media.schema) compile(media.schema);
      for(const header of Object.values(entry?.headers??{})) compile(headerSchema(header));
    }
    for (const [status,reply] of Object.entries(operation.responses)) {
      assert.equal(reply.headers?.['X-Request-ID']?.$ref,'#/components/headers/RequestId',operationId);
      for (const [field,key] of [['X-RoadWatch-Error-Code','RoadWatchErrorCode'],['X-RoadWatch-Recovery','RoadWatchRecovery']]) {
        assert.equal(reply.headers[field]?.$ref,Number(status)>=400 ? '#/components/headers/'+key : undefined,operationId);
      }
    }
    const pattern = new RegExp('^'+path.replace(/\{(\w+)\}/g,'(?<$1>[^/]+)')+'$');
    routes.push({method,operation,pattern,path});
  }
}
routes.sort((a,b)=>a.path.includes('{')-b.path.includes('{'));
// Independent V0.11.0 checkout fingerprints (HTTP 0.10.7). Cover entire declarations,
// including status branches, every original component, the old coverage rows and examples.
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const legacy = Object.fromEntries(Object.entries(spec.paths).slice(0,54));
assert.equal(hash(legacy),'43d9215561ff55d006e6bee5171f2b0b13f74bca56bb88ade676e47ff94e7818');
assert.equal(hash(Object.fromEntries(Object.entries(spec.components.schemas).slice(-181))),
  'b1b7fa6f50caa9cb81292ff153c57b0ac48bcb65ca4f9de095463f3ac6213ffe');
assert.equal(hash(inventory.slice(0,62)),'6241658f2518245b67f9aa059ea697327ab99ee0e73314734830f76a4932cece');
assert.equal(hash(spec.components.headers),'6d879c755394473262c6b6af59f98a74600609e01f198d8a1a8b6b200392e0bb');
// The complete V0.11.1 baseline includes all ten dispatch operations.
assert.equal(hash(Object.fromEntries(Object.entries(spec.paths).slice(0,62))),
  '45d28a168ac91f1712c57826f44e5f9ce008009a3810652d96bce3049eb52afd');
assert.equal(hash(Object.fromEntries(Object.entries(spec.components.schemas).slice(-226))),
  '2f117d1b6453f3975fc1fd764b09cdb6e02771fe54559284ea1eec0ce20cda6b');
assert.equal(hash(inventory.slice(0,72)),'db63315ad23f93a4cecdb746e603fb82e2547e48c0e2c9920cab7823c431b187');
assert.equal(routes.length,76);
assert.equal(inventory.length,76);
assert.equal(new Set(routes.map(x=>x.operation.operationId)).size,76);
const examples = read('examples');
assert.equal(hash(examples.slice(0,104)),'d2f49aeed341111e1cee36a1f8bd94bf511f22d4b91e0d1f49aa8de1c201d2af');
assert.equal(hash(examples.slice(0,144)),'71ff72fe1555c5cd1768ca7d9a96d87d73ef6f9fdea6e0e84e49a81a50bdbe17');
assert.equal(schemas.length,246);
assert.equal(examples.length,168);
assert(examples.some(e=>e.valid) && examples.some(e=>!e.valid));
for(const {name,schema,value,valid} of examples) check({$ref:'#/components/schemas/'+schema},value,name,valid);

const seen = new Set();
const requests = new Set();
const checked = new WeakSet();
const branches = {};
function checkTrace(response, id) {
  if (checked.has(response)) return;  // Several SSE frames belong to one handshake.
  const request = response.headers.get('X-Request-ID');
  const code = response.headers.get('X-RoadWatch-Error-Code');
  const action = response.headers.get('X-RoadWatch-Recovery');
  assert.match(request, /^[0-9a-f]{32}$/, id);
  assert(!requests.has(request), id+' reused a request ID');
  requests.add(request);
  checked.add(response);
  assert(validPair(response.status, code, action),id+' inconsistent error headers');
  const statuses = branches[id] ??= {};
  const reasons = statuses[response.status] ??= [];
  if (!reasons.includes(code ?? 'OK')) reasons.push(code ?? 'OK');
}
function validate({method,path,data,status,mime,value,headers,response}) {
  const url = new URL(path,root);
  const match = routes.find(r=>r.method===method && r.pattern.test(url.pathname));
  assert(match,method+' '+path);
  const {operation,pattern} = match;
  const id = operation.operationId;
  checkTrace(response, id);
  if(status<400) {
    seen.add(id);
    const params = pattern.exec(url.pathname).groups;
    for(const p of operation.parameters??[]) {
      const v = p.in==='path'?params[p.name]:p.in==='query'?url.searchParams.get(p.name):headers.get(p.name);
      if(v==null && !p.required) continue;
      assert.notEqual(v,null,id+' missing '+p.name);
      check(p.schema,p.schema.type==='integer'?Number(v):v,id+' '+p.name);
    }
    for(const key of url.searchParams.keys()) {
      assert(operation.parameters?.some(p=>p.in==='query' && p.name===key),id+' undocumented query '+key);
    }
    if(operation.requestBody) {
      const form = data instanceof URLSearchParams;
      const media = form?'application/x-www-form-urlencoded':'application/json';
      check(operation.requestBody.content[media].schema,form?Object.fromEntries(data):data,id+' request');
    }
  }
  const reply = operation.responses[status];
  assert(reply,id+' undocumented status '+status);
  for(const [name,header] of Object.entries(reply.headers??{})) {
    const actual = response.headers.get(name);
    assert(actual,id+' missing '+name);
    const schema = headerSchema(header);
    check(schema,schema.type==='integer'?Number(actual):actual,id+' '+name);
  }
  if(!reply.content) return assert.equal(value,undefined);
  const media = reply.content[mime];
  assert(media,id+' unexpected '+mime);
  if(media.schema) check(media.schema,value,id+' '+status);
}

const mock = process.argv.includes('--mock');
const telemetryHost = await fixture(mock,false,'telemetry');
try { await exercise(telemetryHost.url,validate,telemetryJourney); }
finally { await telemetryHost.close(); }
for (const scenario of ['disabled','outage','retry']) {
  const fault = await fixture(mock,false,scenario);
  try {
    const sid = await exercise(fault.url,validate,call=>faultJourney(call,scenario,mock));
    if (scenario==='retry') await exerciseActions(fault.url,sid);
  }
  finally { await fault.close(); }
}
const host = await fixture(mock);
try {
  const dashboard = await fetch(host.url+'/?source=contract',{headers:{Origin:'https://invalid.example'}});
  assert.equal(dashboard.headers.get('access-control-allow-origin'),null);
  assert.equal((await dashboard.text()).includes('id="rw-simulation"'),mock);
  assert.equal((await fetch(host.url+'/assets/unknown.js')).status,404);
  const unknown = await fetch(host.url+'/api/unknown');
  assert.equal(unknown.status,404);
  assert.equal(unknown.headers.get('X-RoadWatch-Error-Code'),'NOT_FOUND');
  assert.equal(unknown.headers.get('X-RoadWatch-Recovery'),'NONE');
  assert.match(unknown.headers.get('X-Request-ID'),/^[0-9a-f]{32}$/);
  await exercise(host.url,validate);
  assert.deepEqual(inventory.filter(row=>!seen.has(row.operationId)),[]);
  const legacyIds = Object.values(legacy).flatMap(item => Object.values(item).map(op => op.operationId));
  assert.equal(new Set(legacyIds).size,62);
  const count = ids => ids.reduce((n,id) => n + Object.keys(branches[id]).length,0);
  const original = count(legacyIds);
  const added = inventory.slice(62,72).map(row => row.operationId);
  const telemetry = inventory.slice(72).map(row => row.operationId);
  assert.equal(added.length,10);
  assert.equal(telemetry.length,4);
  assert(original >= (mock ? 269 : 305));
  for (const id of [...added,...telemetry]) {
    const replies = branches[id];
    assert(replies[403]?.includes('AUTH_REQUIRED') && replies[400]?.length,id);
    for (const status of Object.keys(routes.find(r=>r.operation.operationId===id).operation.responses)) {
      if (+status < 400) assert.deepEqual(replies[status],['OK'],id);
    }
  }
  assert(count(added) >= 43);
  assert(count(telemetry) >= 17);
  console.log(original+' legacy, '+count(added)+' dispatch and '+count(telemetry)+' telemetry status branches');
  const errors = Object.values(branches).flatMap(statuses=>Object.values(statuses).flat()).filter(c=>c!=='OK');
  for (const reason of ['INVALID_REQUEST','INVALID_CURSOR','AUTH_REQUIRED','ORIGIN_REJECTED',
    'CAPTURE_HEADER_REQUIRED','REVISION_CONFLICT','STALE_ACTION_CONTEXT','REVIEW_CONFLICT',
    'STATE_CONFLICT','ACTION_ID_CONFLICT','INVALID_EVIDENCE','AUTHORIZATION_INVALID',
    'DEVICE_CONFLICT','BODY_SIZE_INVALID','UNSUPPORTED_MEDIA_TYPE','NOT_FOUND','LIVE_DISABLED','EVIDENCE_CONFLICT',
    'INVALID_JSON','SERVICE_UNAVAILABLE',...(mock?[]:['CAMERA_UNAVAILABLE','STORAGE_UNAVAILABLE','WRITE_RESULT_UNKNOWN'])]) {
    assert(errors.includes(reason),'Missing HTTP rejection '+reason);
  }
  assert(!errors.includes('UNCLASSIFIED_ERROR'));
  console.log(requests.size+' traced responses, '+new Set(errors).size+' distinct error codes');
  console.log((mock?'Mock':'Python via session proxy')+' passed '+seen.size+' operations, '+schemas.length+' schemas, '+examples.length+' examples');
} finally { await host.close(); }
if (process.env.RW_CHECK_DIR) {
  const provider = mock ? 'mock' : 'proxy';
  writeFileSync(process.env.RW_CHECK_DIR + '/' + provider + '.json', JSON.stringify(seen.size));
  writeFileSync(process.env.RW_CHECK_DIR + '/' + provider + '-branches.json', JSON.stringify(branches,null,2));
}
