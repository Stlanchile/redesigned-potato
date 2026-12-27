// Offline JSON Schema 2020-12 validation with the existing pinned toolchain.
// Only stdin from the isolated Python exercise is read. No HTTP or Mock service.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const Ajv = require('../../frontend/node_modules/ajv/dist/2020.js');
const read = name => JSON.parse(fs.readFileSync(path.join(__dirname,name+'.json'),'utf8'));
const delta = read('openapi');
const prior = read('../openapi');
const coverage = read('coverage');
const recovery = read('recovery');
assert.deepEqual(recovery,prior['x-roadwatch-recovery']);
const ajv = new Ajv({strictTypes:false,strictRequired:false,inlineRefs:false});
ajv.addKeyword('components');
const root = 'https://roadwatch.invalid/overlay';
const components = structuredClone(prior.components);
for (const [key, group] of Object.entries(delta.components)) {
  const original = components[key] ||= {};
  for (const [name, definition] of Object.entries(group)) {
    assert(!Object.hasOwn(original,name),'Duplicate component '+name);
    original[name]=definition;
  }
}
ajv.addSchema({components},root);
const validators = new Map();
function validate(schema, value, valid, label) {
  const qualified = JSON.stringify(schema,(k,v)=>k==='$ref' && v.startsWith('#/')?root+v:v);
  if (!validators.has(qualified)) validators.set(qualified,ajv.compile(JSON.parse(qualified)));
  const test = validators.get(qualified);
  if (test(value)!==valid) throw Error(label+' '+ajv.errorsText(test.errors));
}
for (const key of Object.keys(components.schemas)) assert(ajv.getSchema(root+'#/components/schemas/'+key));
for (const row of [...read('../examples'), ...read('examples')]) {
  validate(components.schemas[row.schema],row.value,row.valid,row.name);
}
const wires = process.argv.includes('--http') ? JSON.parse(fs.readFileSync(0,'utf8')) : [];
const observed = new Set();
const rejected = new Set();
for (const row of wires) {
  const {method, route, status, input, output, mime, code, recovery:hint} = row;
  const op = delta.paths[route]?.[method.toLowerCase()];
  if (!op) {
    assert(status===404 && code==='NOT_FOUND' && hint===recovery[code], 'Undeclared operation '+route);
    continue;
  }
  assert(Object.hasOwn(op.responses,String(status)),op.operationId+' '+status);
  if (status>=400) {
    assert(code && hint && hint===recovery[code],op.operationId+' recovery');
    validate(components.schemas.NextError,output,true,op.operationId+' error');
    if (status===403 && code==='AUTH_REQUIRED') rejected.add(op.operationId);
    continue;
  }
  const request = method==='POST'?op.requestBody.content['application/json'].schema:op['x-query-schema'];
  validate(request,input,true,op.operationId+' input');
  const content=op.responses['200'].content[mime];
  assert(content,op.operationId+' '+mime);
  if (mime==='text/event-stream') {
    for (const event of output) validate(content['x-event-schema'],event,true,op.operationId+' SSE');
  } else if (!route.endsWith('/files/content')) {
    validate(content.schema,output,true,op.operationId+' output');
  }
  observed.add(op.operationId);
}
if (process.argv.includes('--http')) {
  const expected = new Set(coverage.map(r=>r.operationId));
  assert.deepEqual(observed,expected,'Candidate routes missing successful HTTP calls: '+
                   [...expected].filter(id=>!observed.has(id)));
  assert.deepEqual(rejected,expected,'Authentication not exercised on every candidate operation');
}
console.log(JSON.stringify({candidate:coverage.length,schemas:Object.keys(delta.components.schemas).length,
  examples:read('examples').length,combinedSchemas:Object.keys(components.schemas).length,
  http:wires.length,success:observed.size,unauthenticated:rejected.size}));
