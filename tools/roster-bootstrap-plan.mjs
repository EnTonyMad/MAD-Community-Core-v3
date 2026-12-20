#!/usr/bin/env node
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { convertRosterOwnerUpdate } from '../modules/community/src/persistence/roster-owner-update-converter.ts';
import { planRosterBootstrap } from '../modules/community/src/persistence/roster-bootstrap-planner.ts';

function options(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index];
    if (!key.startsWith('--') || !argv[index + 1] || argv[index + 1].startsWith('--')) throw new Error('Expected named value options');
    result[key.slice(2)] = argv[++index];
  }
  return result;
}

function requirePrivatePath(value, name, repositoryRoot) {
  if (!value) throw new Error(`Missing --${name}`);
  const path = resolve(value);
  const fromRepo = relative(repositoryRoot, path);
  if (!isAbsolute(value) || (fromRepo !== '' && !fromRepo.startsWith('..') && !isAbsolute(fromRepo))) {
    throw new Error(`--${name} must resolve outside the repository`);
  }
  return path;
}

const args = options(process.argv.slice(2));
for (const key of ['owner', 'source', 'owner-document-ref', 'source-repository', 'source-commit', 'source-path', 'recorded-at', 'plan-out']) {
  if (!args[key]) throw new Error(`Missing --${key}`);
}
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputPath = requirePrivatePath(args['plan-out'], 'plan-out', repositoryRoot);
const priorPath = args['previous-plan'] ? requirePrivatePath(args['previous-plan'], 'previous-plan', repositoryRoot) : null;
const ownerPath = requirePrivatePath(args.owner, 'owner', repositoryRoot);
const sourcePath = requirePrivatePath(args.source, 'source', repositoryRoot);
const ownerBytes = await readFile(ownerPath);
const owner = JSON.parse(ownerBytes.toString('utf8'));
const sourceBytes = await readFile(sourcePath);
const source = JSON.parse(sourceBytes.toString('utf8'));
const priorPlan = priorPath ? JSON.parse(await readFile(priorPath, 'utf8')) : undefined;
const converted = await convertRosterOwnerUpdate(owner, source, {
  repository: args['source-repository'], commit: args['source-commit'], path: args['source-path'],
  sha256: createHash('sha256').update(sourceBytes).digest('hex'),
}, [], args['recorded-at'], {
  fileRef: args['owner-document-ref'],
  sha256: createHash('sha256').update(ownerBytes).digest('hex'),
});
const plan = await planRosterBootstrap(converted.input, converted.ownerDocumentRef, converted.sourceSnapshotDigest, { previousPlan: priorPlan });
await mkdir(dirname(outputPath), { recursive: true, mode: 0o700 });
const temporaryPath = `${outputPath}.tmp-${process.pid}`;
await writeFile(temporaryPath, `${JSON.stringify(plan, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
await chmod(temporaryPath, 0o600);
await rename(temporaryPath, outputPath);
await chmod(outputPath, 0o600);
const counts = plan.entries.reduce((summary, entry) => {
  if (entry.action === 'first-allocation') summary.firstAllocation++;
  else if (entry.action === 'link-existing') summary.linkExisting++;
  else if (entry.action === 'suppressed') summary.suppressed++;
  else summary.held++;
  return summary;
}, { firstAllocation: 0, linkExisting: 0, held: 0, suppressed: 0 });
process.stdout.write(`${JSON.stringify({ mode: 'private-proposed-plan', state: plan.state, ...counts })}\n`);
