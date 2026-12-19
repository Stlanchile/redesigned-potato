import {execFileSync} from 'node:child_process';
import {mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import spec from '../../contracts/openapi.json' with {type:'json'};

// Generate just the response graph used by this SDK and its matching TypeScript
// declarations. No schema compiler or OpenAPI document is needed at runtime.
const roots = [
  'Health', 'RuntimeCapabilities', 'LiveReadiness', 'RuntimeStatus', 'AgentDirectory',
  'AgentTeamStatus', 'SwarmSessions', 'SwarmSession', 'SwarmOverview', 'SwarmTimeline',
  'SwarmReport', 'SseEvent', 'Error',
];
const schemas = Object.create(null);
const keywords = new Set([
  'type', 'items', 'prefixItems', 'minItems', 'maxItems', 'uniqueItems', 'properties',
  'required', 'additionalProperties', 'const', 'enum', 'pattern', 'minLength', 'maxLength',
  'minimum', 'maximum', 'anyOf', 'allOf', 'oneOf', 'not', 'if', 'then', '$ref', 'description',
]);

function select(name) {
  if (schemas[name]) return;
  const schema = structuredClone(spec.components.schemas[name]);
  assert(schema, name);
  schemas[name] = schema;
  function visit(s, key) {
    for (const word of Object.keys(s)) assert(keywords.has(word), word);
    delete s.description;
    if (s.$ref) {
      s.$ref = s.$ref.replace(/^#\/components\/schemas\//, '');
      select(s.$ref);
    }
    // JS cannot represent the maximum as a Number. The cursor validator
    // checks the exact 63-bit bound on the original token.
    if (s.type === 'integer' && (name === 'SwarmCursor' || key === 'sequence')) {
      s.type = 'cursor';
      delete s.maximum;
    }
    for (const [field, prop] of Object.entries(s.properties ?? {})) visit(prop, field);
    for (const word of ['anyOf', 'oneOf', 'allOf', 'prefixItems']) s[word]?.forEach(item => visit(item));
    for (const word of ['if', 'then', 'not', 'items']) if (s[word]) visit(s[word]);
  }
  visit(schema);
}
roots.forEach(select);

function type(s) {
  if (s.$ref) return s.$ref;
  if (Object.hasOwn(s, 'const')) return JSON.stringify(s.const);
  if (s.enum) return s.enum.map(v => JSON.stringify(v)).join(' | ');
  if (!s.properties && (s.oneOf || s.anyOf)) return (s.oneOf ?? s.anyOf).map(type).join(' | ');
  if (s.prefixItems) return '[' + s.prefixItems.map(type).join(', ') + ']';
  if (s.items) return 'Array<' + type(s.items) + '>';
  if (s.properties) {
    const fields = Object.entries(s.properties).map(([key, value]) =>
      '  ' + key + (s.required?.includes(key) ? '' : '?') + ': ' + type(value));
    return '{\n' + fields.join('\n') + '\n}';
  }
  if (s.allOf) return s.allOf.map(type).join(' & ');
  if (s.type === 'cursor') return 'bigint';
  if (s.type === 'integer') return 'number';
  assert(['number','string','object','boolean','null'].includes(s.type));
  return s.type;
}

const recovery = spec['x-roadwatch-recovery'];
assert.equal(Object.keys(recovery).length, 29);
assert.equal(new Set(Object.values(recovery)).size, 7);
const names = Object.keys(schemas);
const declarations = names.map(name => 'export type ' + name + ' = ' + type(schemas[name]));
declarations.push('export interface Responses {\n' + names.map(n => '  ' + n + ': ' + n).join('\n') + '\n}');
declarations.push('export declare const recovery: ' + JSON.stringify(recovery, null, 2));
declarations.push("export declare const schemas: Readonly<Record<keyof Responses, import('./validation.js').Schema>>");

assert.equal(JSON.parse(readFileSync('node_modules/typescript/package.json')).version, '5.9.3');
rmSync('dist', {force:true, recursive:true});
mkdirSync('dist');
writeFileSync('dist/contract.d.ts', declarations.join('\n\n') + '\n');
writeFileSync('dist/contract.js', 'export const recovery = ' + JSON.stringify(recovery) +
  ';\nexport const schemas = ' + JSON.stringify(schemas) + ';\n');
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], {stdio:'inherit'});
