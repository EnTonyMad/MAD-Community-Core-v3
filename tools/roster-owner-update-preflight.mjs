#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { convertRosterOwnerUpdate } from '../modules/community/src/persistence/roster-owner-update-converter.ts';
import { D1RosterImportWriter } from '../modules/community/src/persistence/d1-roster-import-writer.ts';

function options(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index];
    if (!key.startsWith('--') || !argv[index + 1] || argv[index + 1].startsWith('--')) {
      throw new Error('Expected named value options');
    }
    result[key.slice(2)] = argv[++index];
  }
  return result;
}

const args = options(process.argv.slice(2));
for (const key of ['owner', 'source', 'source-repository', 'source-commit', 'source-path', 'owner-document-ref', 'owner-document-sha256', 'recorded-at']) {
  if (!args[key]) throw new Error(`Missing --${key}`);
}
const owner = JSON.parse(await readFile(args.owner, 'utf8'));
const sourceBytes = await readFile(args.source);
const source = JSON.parse(sourceBytes.toString('utf8'));
const mappings = args.mapping ? JSON.parse(await readFile(args.mapping, 'utf8')) : [];
if (!Array.isArray(mappings)) throw new Error('Mapping input must be an array');
const converted = await convertRosterOwnerUpdate(owner, source, {
  repository: args['source-repository'], commit: args['source-commit'], path: args['source-path'],
  sha256: createHash('sha256').update(sourceBytes).digest('hex'),
}, mappings, args['recorded-at'], {
  fileRef: args['owner-document-ref'], sha256: args['owner-document-sha256'],
});
// The dry-run path must never read or write any D1 binding. This guard makes accidental I/O fail closed.
const noIoDb = { prepare() { throw new Error('Dry-run attempted D1 I/O'); } };
const result = await new D1RosterImportWriter(noIoDb).run(converted.input);
process.stdout.write(`${JSON.stringify({
  mode: result.mode,
  eligible: result.eligible,
  held: result.held,
  suppressed: result.suppressed,
  written: result.written,
})}\n`);
