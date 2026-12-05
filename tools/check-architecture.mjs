import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const errors = [];
async function files(dir) {
  const out = [];
  for (const item of await readdir(path.join(root, dir), { withFileTypes: true })) {
    const p = path.join(dir, item.name);
    if (item.isDirectory()) out.push(...await files(p)); else out.push(p);
  }
  return out;
}
const source = (await Promise.all(['apps','packages','modules'].map(files))).flat().filter(p => /\.(ts|tsx)$/.test(p));
const graph = new Map(source.map(p => [p, []]));
const resolveWorkspaceImport = (from, spec) => {
  if (spec === '@mad/contracts') return 'packages/contracts/src/index.ts';
  if (spec.startsWith('@mad/contracts/')) return `packages/contracts/src/${spec.slice('@mad/contracts/'.length)}`.replace(/\.js$/, '.ts');
  if (spec.startsWith('@/')) return spec.slice(2).replace(/\.js$/, '.ts');
  if (spec.startsWith('.')) return path.normalize(path.join(path.dirname(from), spec)).replace(/\.js$/, '.ts');
  return null;
};
for (const file of source) {
  const code = await readFile(path.join(root, file), 'utf8');
  const fromModule = file.match(/^modules\/([^/]+)/)?.[1];
  if (fromModule && /\bimport\s*\(\s*(?!["'])/.test(code)) errors.push(`Unverifiable dynamic import is prohibited in module ${file}`);
  for (const match of code.matchAll(/\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)["']([^"']+)["']/g)) {
    const spec = match[1];
    const target = resolveWorkspaceImport(file, spec);
    if (fromModule && !target && !spec.startsWith('node:')) errors.push(`Module ${file} has undeclared external/aliased dependency: ${spec}`);
    if (fromModule && spec.startsWith('node:')) errors.push(`Domain module cannot depend on Node runtime: ${file} imports ${spec}`);
    if (fromModule && /^@mad\/(?!contracts(?:\/|$))/.test(spec)) errors.push(`Module ${file} imports forbidden workspace package ${spec}`);
    if (fromModule && /(?:^|\/)MAD-Community-Core(?:\/|$)|site-v\d+|legacy/i.test(spec)) errors.push(`Legacy dependency is prohibited in module source: ${file} imports ${spec}`);
    if (!target) continue;
    const resolved = source.find(s => s === target || s === target.replace(/\.ts$/, '.tsx'));
    if (!resolved) {
      if (fromModule) errors.push(`Unresolved or private import in module ${file}: ${spec}`);
      continue;
    }
    graph.get(file).push(resolved);
    const toModule = resolved.match(/^modules\/([^/]+)/)?.[1];
    if (fromModule && !resolved.startsWith(`modules/${fromModule}/`) && !resolved.startsWith('packages/contracts/')) errors.push(`Module ${file} may import only itself and published contracts, not ${resolved}`);
    if (fromModule && toModule && fromModule !== toModule) errors.push(`Module boundary: ${file} imports ${resolved}`);
    if (fromModule && /packages\/(?:infra-cloudflare|kernel)/.test(resolved)) errors.push(`Module ${file} imports internal platform package ${resolved}`);
    if (fromModule && resolved.startsWith('packages/contracts/') && !file.endsWith('/module.json')) {
      const manifestFile = path.join(root, 'modules', fromModule, 'module.json');
      const moduleManifest = JSON.parse(await readFile(manifestFile, 'utf8'));
      if (!moduleManifest.contractDependencies?.includes('contracts')) errors.push(`Missing declared contracts dependency in ${manifestFile}`);
    }
  }
}
const visiting = new Set(), visited = new Set();
function visit(file, trail=[]) {
  if (visiting.has(file)) { errors.push(`Cycle: ${[...trail, file].join(' -> ')}`); return; }
  if (visited.has(file)) return;
  visiting.add(file);
  for (const dep of graph.get(file) ?? []) visit(dep, [...trail, file]);
  visiting.delete(file); visited.add(file);
}
for (const file of source) visit(file);

const api = await readFile(path.join(root, 'openapi.yaml'), 'utf8');
if (!api.startsWith('openapi: 3.1.0') || !api.includes('operationId: getHealth')) errors.push('OpenAPI contract missing expected 3.1 health operation');
const apiBaseline = await readFile(path.join(root, 'openapi-baseline.yaml'), 'utf8');
for (const match of apiBaseline.matchAll(/^\s{6}operationId: ([\w.-]+)$/gm)) {
  const operationId = match[1];
  const blockEnd = (source, start) => {
    const end = source.indexOf('\n  /', start + 1);
    return end < 0 ? source.length : end;
  };
  const baselineBlock = apiBaseline.slice(match.index, blockEnd(apiBaseline, match.index));
  const currentStart = api.indexOf(`operationId: ${operationId}`);
  const currentBlock = currentStart < 0 ? '' : api.slice(currentStart, blockEnd(api, currentStart));
  if (currentStart < 0) errors.push(`API breaking change: removed operation ${operationId}`);
  for (const response of baselineBlock.matchAll(/^ {10}'(\d{3})':/gm)) {
    if (!currentBlock.includes(`'${response[1]}':`)) errors.push(`API breaking change: ${operationId} removed response ${response[1]}`);
  }
  const baselineConst = baselineBlock.match(/^ {22}const: (.+)$/m)?.[1];
  if (baselineConst && !currentBlock.includes(`const: ${baselineConst}`)) errors.push(`API breaking change: ${operationId} changed response enum/const`);
}
if (api.includes('TODO') || apiBaseline.includes('TODO')) errors.push('Unresolved contract placeholder in OpenAPI');
const sql = (await files('migrations')).filter(f => f.endsWith('.sql'));
if (!sql.length || sql.some(f => !/^migrations\/\d{4}_[a-z0-9_]+\.sql$/.test(f))) errors.push('Migration names must be immutable NNNN_description.sql files');
const owner = new Map();
for (const file of [...await files('modules'), ...await files('packages/infra-cloudflare')]) if (file.endsWith('/module.json')) {
  const manifest = JSON.parse(await readFile(path.join(root, file), 'utf8'));
  for (const table of manifest.ownsTables ?? []) {
    if (owner.has(table)) errors.push(`Table ${table} has multiple owners: ${owner.get(table)}, ${manifest.id}`);
    owner.set(table, manifest.id);
  }
}
if (errors.length) { console.error(errors.join('\n')); process.exitCode = 1; }
else console.log(`Architecture checks passed (${source.length} source files, ${sql.length} migration).`);
