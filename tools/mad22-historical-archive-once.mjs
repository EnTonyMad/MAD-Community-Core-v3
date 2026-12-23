import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { hasSuccessfulPinnedCi, isAuthorizedLabelEvent, OPERATOR_PIN, verifyPinnedSourceBytes } from './historical-archive-owner-guard.mjs';

const fail = () => { throw new Error('historical archive operator preflight failed'); };
const sha256 = value => createHash('sha256').update(value).digest('hex');
const confirmed = (value, evidenceRef) => ({ status: 'confirmed', value, evidenceRef });
const unknown = Object.freeze({ status: 'unknown' });
const sourceId = `EnTonyMad/MAD-Community-Core@${OPERATOR_PIN.sourceCommit}/${OPERATOR_PIN.sourcePath}`;
const runnerRoot = resolve(process.cwd(), 'runner-source');

function ensure(condition) { if (!condition) fail(); }

async function fetchPinnedSnapshot() {
  const url = `https://raw.githubusercontent.com/${OPERATOR_PIN.sourceRepository}/${OPERATOR_PIN.sourceCommit}/${OPERATOR_PIN.sourcePath}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  ensure(response.ok);
  const bytes = Buffer.from(await response.arrayBuffer());
  ensure(await verifyPinnedSourceBytes(bytes));
  let snapshot;
  try { snapshot = JSON.parse(bytes.toString('utf8')); } catch { fail(); }
  const tables = snapshot?.tables;
  ensure(snapshot?.integrity?.table_allowlist_exact === true
    && snapshot.integrity.sqlite_integrity_check === 'ok'
    && Array.isArray(snapshot.integrity.foreign_key_violations)
    && snapshot.integrity.foreign_key_violations.length === 0
    && tables && Array.isArray(tables.mad_roster) && Array.isArray(tables.matches)
    && Array.isArray(tables.match_participants) && Array.isArray(tables.match_source_refs)
    && Array.isArray(tables.match_provenance));
  ensure(tables.matches.length === 2433 && tables.match_participants.length === 6003
    && tables.match_source_refs.length === 2447 && tables.match_provenance.length === 244);
  return { snapshot, tables };
}

async function verifyCloudflareTarget() {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  ensure(typeof token === 'string' && token.length > 0 && /^[a-f0-9]{32}$/i.test(accountId ?? ''));
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database?name=${OPERATOR_PIN.targetName}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  ensure(response.ok);
  const body = await response.json();
  const rows = Array.isArray(body?.result) ? body.result.filter(row => row?.name === OPERATOR_PIN.targetName) : [];
  ensure(body?.success === true && rows.length === 1 && rows[0]?.uuid === OPERATOR_PIN.targetId);
  return accountId;
}

function assertPinnedRunnerCheckout() {
  const actual = execFileSync('git', ['-C', runnerRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  ensure(actual === OPERATOR_PIN.headSha);
}

function buildWranglerConfig(directory, accountId) {
  const entry = relative(directory, join(runnerRoot, 'apps/api/src/index.ts')).replaceAll('\\', '/');
  const text = `name = "mad-historical-archive-once-local"\nmain = "${entry}"\ncompatibility_date = "2026-12-01"\naccount_id = "${accountId}"\n\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "${OPERATOR_PIN.targetName}"\ndatabase_id = "${OPERATOR_PIN.targetId}"\nremote = true\n`;
  return writeFile(join(directory, 'wrangler.toml'), text, { mode: 0o600 });
}

function snapshotTables(tables) {
  return {
    matches: tables.matches,
    match_participants: tables.match_participants,
    match_source_refs: tables.match_source_refs,
    match_provenance: tables.match_provenance,
  };
}

function createImportInput(row, canonicalMatchId, personRefs, associationStatus, versions) {
  const evidence = `${sourceId}#${row.sourceRecordId}`;
  const dateText = row.playedAt;
  const validDate = typeof dateText === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(dateText) && Number.isFinite(Date.parse(dateText));
  const participants = row.participants.map((person, index) => {
    const personId = personRefs.get(person.legacyPersonRef);
    ensure(typeof personId === 'string' && personId.length > 0);
    return {
      personId,
      identity: 'confirmed',
      identityEvidenceRef: `${evidence}:participant-${index + 1}`,
      membershipAtMatch: 'unknown',
    };
  });
  const association = associationStatus === 'accepted'
    ? { status: 'accepted', canonicalMatchId, expectedRevision: null, evidenceRef: `${evidence}:canonical-key` }
    : { status: 'quarantine', reason: associationStatus === 'conflict' ? 'source-association-conflict' : 'insufficient-match-evidence' };
  return {
    admission: { sourceId, descriptorRevision: `sha256:${OPERATOR_PIN.sourceSha256}`, allowed: true,
      archiveRights: 'confirmed', purpose: 'owner-labeled historical archive', retentionClass: 'permitted-match-archive' },
    identity: { sourceId, sourceRecordId: row.sourceRecordId, sourceRecordVersion: row.payloadDigest,
      reliableVersion: true, payloadDigest: row.payloadDigest },
    versions,
    observed: {
      source: { sourceId, sourceRecordId: row.sourceRecordId },
      map: typeof row.map === 'string' && row.map.trim() ? confirmed(row.map, `${evidence}:map`) : unknown,
      playedAt: validDate ? confirmed({ value: new Date(Date.parse(dateText)).toISOString(), precision: 'instant' }, `${evidence}:played-at`) : unknown,
      outcome: unknown,
      participants,
    },
    association,
    canonicalRevision: row.payloadDigest,
    archiveReference: JSON.stringify({ sourceId, sourceRecordId: row.sourceRecordId,
      sourceRefs: row.sourceRefs ?? [], provenanceRefs: row.provenanceRefs ?? [] }),
    archiveDigest: row.payloadDigest,
  };
}

async function runOperator() {
  assertPinnedRunnerCheckout();
  const eventPath = process.env.GITHUB_EVENT_PATH;
  ensure(typeof eventPath === 'string');
  const event = JSON.parse(await (await import('node:fs/promises')).readFile(eventPath, 'utf8'));
  ensure(isAuthorizedLabelEvent(event) && await hasSuccessfulPinnedCi(event.pull_request.head.sha));
  const { tables } = await fetchPinnedSnapshot();
  const accountId = await verifyCloudflareTarget();
  const directory = await mkdtemp(join(tmpdir(), 'mad-historical-archive-once-'));
  let platform;
  try {
    await buildWranglerConfig(directory, accountId);
    const require = createRequire(new URL('../package.json', import.meta.url));
    const wrangler = require('wrangler');
    platform = await wrangler.getPlatformProxy({ configPath: join(directory, 'wrangler.toml'), remoteBindings: true, envFiles: [] });
    const database = platform?.env?.DB;
    ensure(database && typeof database.prepare === 'function' && typeof database.batch === 'function');

    const importURL = path => pathToFileURL(join(runnerRoot, path)).href;
    const [crosswalkOps, communityReaders, runnerOps, normalizerOps, admissionOps] = await Promise.all([
      import(importURL('apps/api/src/ops/legacy-target-crosswalk.ts')),
      import(importURL('modules/community/src/persistence/d1-steam-readers.ts')),
      import(importURL('apps/api/src/ops/d1-historical-archive-runner.ts')),
      import(importURL('apps/api/src/ops/legacy-snapshot-source-normalizer.ts')),
      import(importURL('apps/api/src/ops/owner-label-historical-admission.ts')),
    ]);

    const recoveryGateState = await crosswalkOps.readD1HistoricalRecoveryGate(database);
    ensure(recoveryGateState === 'open');
    const confirmed = communityReaders.createD1SteamCommunityReaders(database);
    const crosswalk = await crosswalkOps.deriveTargetConfirmedCrosswalkFromReadPorts({
      sourceSha256: OPERATOR_PIN.sourceSha256,
      roster: tables.mad_roster.filter(row => row?.status === 'active').map(row => ({ member_id: row.member_id, steam_id64: row.steam_id64 })),
      participants: tables.match_participants.map(row => ({ match_id: row.match_id, member_id: row.member_id, steam_id64: row.steam_id64 })),
      readSuppressions: () => crosswalkOps.readD1HistoricalSuppressionDigests(database),
      accountLinks: confirmed.accountLinks,
      at: Date.now(),
    });
    ensure(crosswalkOps.matchesApprovedHistoricalAggregates(crosswalk.counts)
      && crosswalk.crosswalk.suppression.length === 6);

    // The owner label is a one-shot trigger. Refuse a second invocation before admission;
    // the existing importer still provides atomic receipts and replay safety for delivery.
    const existingReceipts = await database.prepare(`
      SELECT COUNT(*) AS count FROM match_import_receipts WHERE source_id = ?
    `).bind(sourceId).first();
    ensure(Number(existingReceipts?.count) === 0);

    const preflight = {
      sourceSha256: OPERATOR_PIN.sourceSha256,
      sourceGitBlob: OPERATOR_PIN.sourceBlob,
      successfulCi: { headSha: event.pull_request.head.sha, conclusion: 'success' },
      target: admissionOps.PINNED_ARCHIVE_TARGET,
      recoveryGateState,
      suppressionRecordCount: crosswalk.crosswalk.suppression.length,
      crosswalk,
    };
    const admissions = admissionOps.createOwnerLabelHistoricalAdmissionPort(event, async () => preflight);
    const admission = await admissions.readAdmission(admissionOps.PINNED_HISTORICAL_SOURCE.sourceId);
    ensure(admission?.allowed === true);

    const projected = await normalizerOps.projectPinnedLegacySnapshot(snapshotTables(tables), crosswalk.crosswalk,
      OPERATOR_PIN.sourceSha256, admissionOps.PINNED_HISTORICAL_SOURCE.sourceId);
    ensure(projected.quarantine.length === 0);
    const personRefs = new Map(crosswalk.crosswalk.crosswalk.map(row => [row.legacyMemberId, row.currentPersonRef]));
    const suppressionKeys = new Set(crosswalk.crosswalk.suppression.map(row => `${row.digestKind}:${row.subjectDigest}`));
    const suppressed = (kind, value) => !!value && suppressionKeys.has(`${kind}:${sha256(value)}`);
    const unresolvedMatchIds = new Set();
    for (const part of tables.match_participants) {
      const memberId = typeof part.member_id === 'string' ? part.member_id : '';
      const rosterMember = memberId ? tables.mad_roster.find(row => row?.status === 'active' && row.member_id === memberId) : undefined;
      if (suppressed('legacy-source-id', memberId) || suppressed('steam-id64', part.steam_id64)
        || (rosterMember && suppressed('steam-id64', rosterMember.steam_id64))) continue;
      if (!memberId || !personRefs.has(memberId)) unresolvedMatchIds.add(part.match_id);
    }

    const canonicalKeys = new Map();
    for (const match of tables.matches) {
      if (typeof match.canonical_key !== 'string' || !match.canonical_key.trim()) continue;
      canonicalKeys.set(match.canonical_key, (canonicalKeys.get(match.canonical_key) ?? 0) + 1);
    }
    const canonicalBySourceRecord = new Map(tables.matches.map(match => [match.id, match.canonical_key]));
    const versions = Object.freeze({ formatVersion: 'mad22-snapshot-v1', schemaVersion: 'mad3-historical-archive-v1',
      parserVersion: `pinned-${OPERATOR_PIN.sourceCommit}`, normalizerVersion: 'target-confirmed-steam-crosswalk-v1',
      semanticInputsVersion: 'archive-only-unknown-eligibility-v1' });
    const normalized = normalizerOps.normalizeLegacySnapshotSource({ sourceSha256: OPERATOR_PIN.sourceSha256, matches: projected.matches },
      { sourceSha256: OPERATOR_PIN.sourceSha256, people: personRefs, suppressedPeople: new Set() },
      (row, people) => {
        const key = canonicalBySourceRecord.get(row.sourceRecordId);
        if (unresolvedMatchIds.has(row.sourceRecordId) || typeof key !== 'string' || !key.trim() || canonicalKeys.get(key) !== 1) return null;
        const acceptedRow = { ...row, participants: row.participants.map(person => ({ ...person })) };
        return createImportInput(acceptedRow, key, personRefs, 'accepted', versions);
      });
    const acceptedInputs = new Map();
    if (normalized.source) {
      for (const delivery of await normalized.source.readAfter(null)) acceptedInputs.set(delivery.input.identity.sourceRecordId, delivery.input);
    }
    const byRecord = new Map(projected.matches.map(row => [row.sourceRecordId, row]));
    const inputs = tables.matches.map((sourceMatch, index) => {
      const acceptedInput = acceptedInputs.get(sourceMatch.id);
      if (acceptedInput) return acceptedInput;
      const row = byRecord.get(sourceMatch.id);
      if (!row) fail();
      const key = canonicalBySourceRecord.get(sourceMatch.id);
      const conflict = typeof key !== 'string' || !key.trim() || canonicalKeys.get(key) !== 1;
      return createImportInput(row, key ?? '', personRefs,
        conflict ? 'conflict' : 'quarantine', versions);
    });
    ensure(inputs.length === tables.matches.length);
    const records = inputs.map((input, index) => ({ cursor: String(index + 1), input }));
    const source = Object.freeze({ id: admission.sourceId, async readAfter(cursor) {
      const after = Number(cursor ?? 0);
      ensure(Number.isSafeInteger(after) && after >= 0);
      return records.filter(record => Number(record.cursor) > after);
    } });

    const runner = runnerOps.createD1HistoricalArchiveRunner(database, admissions);
    const runs = await runner.run([source]);
    ensure(Array.isArray(runs) && runs.length === 1 && runs[0].status === 'complete');
    const receipts = await database.prepare(`
      SELECT disposition, COUNT(*) AS count
        FROM match_import_receipts
       WHERE source_id = ?
       GROUP BY disposition
       ORDER BY disposition
    `).bind(admission.sourceId).all();
    ensure(receipts?.success === true && Array.isArray(receipts.results));
    const receiptCounts = Object.fromEntries(receipts.results.map(row => [row.disposition, row.count]));
    const positions = new runnerOps.D1HistoricalImportPositionReader(database);
    const contiguousPosition = await positions.readContiguousPosition(admission.sourceId);
    ensure(contiguousPosition === tables.matches.length
      && Object.values(receiptCounts).reduce((sum, count) => sum + count, 0) === tables.matches.length);
    process.stdout.write(`${JSON.stringify({ status: 'complete', sourceRecords: tables.matches.length,
      receipts: receiptCounts, contiguousPosition, linked: crosswalk.counts.linked,
      unresolved: crosswalk.counts.unresolved, suppressed: crosswalk.counts.suppressed, conflicts: crosswalk.counts.conflicts })}\n`);
  } finally {
    try { await platform?.dispose(); } finally { await rm(directory, { recursive: true, force: true }); }
  }
}

try { await runOperator(); }
catch { process.stderr.write('historical_archive_operator=blocked\n'); process.exitCode = 1; }
