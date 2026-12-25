import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';

const spec = parse(await readFile(new URL('../../openapi.yaml', import.meta.url), 'utf8'));

function dereference(schema) {
  if (!schema?.$ref) return schema;
  const path = schema.$ref.replace(/^#\//, '').split('/').map(part => part.replaceAll('~1', '/').replaceAll('~0', '~'));
  return path.reduce((value, key) => value?.[key], spec);
}

function knownObjectKeys(schema, seen = new Set()) {
  const resolved = dereference(schema);
  if (!resolved || seen.has(resolved)) return new Set();
  seen.add(resolved);
  const keys = new Set(Object.keys(resolved.properties ?? {}));
  for (const child of resolved.allOf ?? []) for (const key of knownObjectKeys(child, seen)) keys.add(key);
  return keys;
}

function matches(value, inputSchema) {
  const schema = dereference(inputSchema);
  if (!schema) return false;
  if (schema.allOf && !schema.allOf.every(child => matches(value, child))) return false;
  if (schema.oneOf && schema.oneOf.filter(child => matches(value, child)).length !== 1) return false;
  if (schema.anyOf && !schema.anyOf.some(child => matches(value, child))) return false;
  if (schema.const !== undefined && value !== schema.const) return false;
  if (schema.enum && !schema.enum.includes(value)) return false;

  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  if (types.length && !types.some(type => type === 'null' ? value === null : type === 'array' ? Array.isArray(value) : type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value) : typeof value === type || (type === 'integer' && Number.isInteger(value)))) return false;
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) return false;
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return false;
    if (schema.format === 'uuid' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) return false;
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) return false;
    if (schema.maximum !== undefined && value > schema.maximum) return false;
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) return false;
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return false;
    if (schema.items && !value.every(item => matches(item, schema.items))) return false;
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (schema.required?.some(key => !Object.hasOwn(value, key))) return false;
    if (schema.additionalProperties === false && keys.some(key => !Object.hasOwn(schema.properties ?? {}, key))) return false;
    if (schema.unevaluatedProperties === false) {
      const allowed = knownObjectKeys(schema);
      if (keys.some(key => !allowed.has(key))) return false;
    }
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (Object.hasOwn(value, key) && !matches(value[key], child)) return false;
    }
  }
  return true;
}

export function assertMatchesOpenApiResponse(path, method, status, body) {
  const operation = spec.paths[path]?.[method.toLowerCase()];
  assert.ok(operation, `OpenAPI operation missing: ${method} ${path}`);
  const response = operation.responses[String(status)];
  assert.ok(response, `OpenAPI response missing: ${method} ${path} ${status}`);
  let resolved = dereference(response);
  if (!resolved.content?.['application/json']?.schema) {
    assert.ok(!body || Object.keys(body).length === 0, `No JSON body schema for ${status} ${path}`);
    return;
  }
  const schema = resolved.content['application/json'].schema;
  assert.equal(matches(body, schema), true, `HTTP ${status} body does not match OpenAPI schema for ${method} ${path}: ${JSON.stringify(body)}`);
}

export const matchOpenApi = spec;
