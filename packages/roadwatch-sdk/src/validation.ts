import {schemas, type Responses} from './contract.js';
import {maxCursor} from './precision.js';
import {requireInput} from './errors.js';

export const sessions = '/swarm/sessions';

export function sessionPath(sid: string) {
  requireInput(is('SessionId', sid));
  return sessions + '/' + sid;
}

// The build rejects unsupported schema keywords. The published package
// contains only the reachable response definitions, without paths or examples.
export interface Schema {
  $ref?: keyof Responses;
  type?: string;
  const?: unknown;
  enum?: unknown[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  items?: Schema;
  prefixItems?: Schema[];
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  if?: Schema;
  then?: Schema;
  not?: Schema;
  anyOf?: Schema[];
  allOf?: Schema[];
  oneOf?: Schema[];
}

export function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => equal(item, b[i]));
  }
  return record(a) && record(b) && Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(k => Object.hasOwn(b, k) && equal(a[k], b[k]));
}

function matches(s: Schema, value: unknown): boolean {
  if (s.$ref) return is(s.$ref, value);
  if (Object.hasOwn(s, 'const') && !equal(s.const, value)) return false;
  if (s.enum && !s.enum.some(item => equal(item, value))) return false;
  if (s.allOf && !s.allOf.every(sub => matches(sub, value))) return false;
  if (s.anyOf && !s.anyOf.some(sub => matches(sub, value))) return false;
  if (s.oneOf && s.oneOf.filter(sub => matches(sub, value)).length !== 1) return false;
  if (s.not && matches(s.not, value)) return false;
  if (s.if && s.then && matches(s.if, value) && !matches(s.then, value)) return false;
  switch (s.type) {
    case 'cursor': return typeof value === 'bigint' && value >= (s.minimum ?? 0) && value <= maxCursor;
    case 'integer': return typeof value === 'number' && Number.isSafeInteger(value) &&
      value >= (s.minimum ?? -Infinity) && value <= (s.maximum ?? Infinity);
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'null': return value === null;
    case 'boolean': return typeof value === 'boolean';
    case 'object': if (!record(value)) return false; break;
    case 'string': if (typeof value !== 'string') return false; break;
    case 'array': if (!Array.isArray(value)) return false; break;
  }
  if (typeof value === 'string') {
    return (!s.pattern || new RegExp(s.pattern).test(value)) &&
      (!s.minLength || value.length >= s.minLength) && (!s.maxLength || [...value].length <= s.maxLength);
  }
  if (Array.isArray(value)) {
    return value.length >= (s.minItems ?? 0) && value.length <= (s.maxItems ?? Infinity)
      && (!s.uniqueItems || new Set(value).size === value.length)
      && value.every((item, i) => {
        const rule = s.prefixItems?.[i] ?? s.items;
        return !rule || matches(rule, item);
      });
  }
  if (record(value)) {
    if (s.required?.some(key => !Object.hasOwn(value, key))) return false;
    if (s.additionalProperties === false &&
        Object.keys(value).some(key => !Object.hasOwn(s.properties ?? {}, key))) return false;
    if (s.properties && Object.entries(s.properties).some(([key, rule]) =>
      Object.hasOwn(value, key) && !matches(rule, value[key]))) return false;
  }
  return true;
}

export function is<K extends keyof Responses>(name: K, value: unknown): value is Responses[K] {
  return matches(schemas[name], value);
}
