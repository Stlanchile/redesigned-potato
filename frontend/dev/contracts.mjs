import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import { exercise } from './interactions.mjs';
import { fixture } from './fixture.mjs';

const read = name => JSON.parse(readFileSync(new URL('../../contracts/'+name+'.json',import.meta.url)));
const spec = read('openapi');
const inventory = read('coverage');
assert.equal(spec.openapi,'3.1.1');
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
    throw Error(label+' '+ajv.errorsText(validate.errors)+' '+JSON.stringify(value)?.slice(0,350));
  }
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
      for(const header of Object.values(entry?.headers??{})) compile(header.schema);
    }
    const pattern = new RegExp('^'+path.replace(/\{(\w+)\}/g,'(?<$1>[^/]+)')+'$');
    routes.push({method,operation,pattern,path});
  }
}
routes.sort((a,b)=>a.path.includes('{')-b.path.includes('{'));
assert.equal(routes.length,58);
assert.equal(inventory.length,58);
assert.equal(new Set(routes.map(x=>x.operation.operationId)).size,58);
const examples = read('examples');
assert(examples.some(e=>e.valid) && examples.some(e=>!e.valid));
for(const {name,schema,value,valid} of examples) check({$ref:'#/components/schemas/'+schema},value,name,valid);

const seen = new Set();
function validate({method,path,data,status,mime,value,headers,response}) {
  const url = new URL(path,root);
  const match = routes.find(r=>r.method===method && r.pattern.test(url.pathname));
  assert(match,method+' '+path);
  const {operation,pattern} = match;
  const id = operation.operationId;
  seen.add(id);
  if(status<400) {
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
    check(header.schema,header.schema.type==='integer'?Number(actual):actual,id+' '+name);
  }
  if(!reply.content) return assert.equal(value,undefined);
  const media = reply.content[mime];
  assert(media,id+' unexpected '+mime);
  if(media.schema) check(media.schema,value,id+' '+status);
}

const mock = process.argv.includes('--mock');
const host = await fixture(mock);
try {
  const dashboard = await fetch(host.url+'/?source=contract',{headers:{Origin:'https://invalid.example'}});
  assert.equal(dashboard.headers.get('access-control-allow-origin'),null);
  assert.equal((await dashboard.text()).includes('id="rw-simulation"'),mock);
  assert.equal((await fetch(host.url+'/assets/unknown.js')).status,404);
  assert.equal((await fetch(host.url+'/api/unknown')).status,404);
  await exercise(host.url,validate);
  assert.deepEqual(inventory.filter(row=>!seen.has(row.operationId)),[]);
  console.log((mock?'Mock':'Python via session proxy')+' passed '+seen.size+' operations, '+schemas.length+' schemas, '+examples.length+' examples');
} finally { await host.close(); }
if (process.env.RW_CHECK_DIR) {
  const provider = mock ? 'mock' : 'proxy';
  writeFileSync(process.env.RW_CHECK_DIR + '/' + provider + '.json', JSON.stringify(seen.size));
}
