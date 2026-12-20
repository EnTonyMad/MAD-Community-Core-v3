import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { membershipAtMatch, resolveConfirmedAccount } from '../../../modules/community/src/domain.ts';
import { assessMatch, associateSourceRecord, sourceRecordKey } from '../../../modules/matches/src/domain.ts';
import { HistoricalImportRepository, preflightHistoricalImport } from '../../../modules/matches/src/persistence/historical-import-repository.ts';
import { InMemoryHistoricalImportTransactionBoundary } from '../../../modules/matches/src/testing/in-memory-historical-import-transaction.ts';
import { HISTORICAL_IMPORT_VERSIONS } from './historical-import-fixtures.mjs';
import { importInput } from './historical-import-fixtures.mjs';
import { accounts, correctionReplay, deliveries, membershipPeriods, suppressedSourceRecords } from './historical-migration-fixtures.mjs';
import { SqlitePersistenceTestAdapter } from './sqlite-reference-adapter.mjs';
import { contributionsForCanonical } from './unified-import-scenario.mjs';

const digestOf = payload => `sha256:${createHash('sha256').update(payload).digest('hex')}`;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const confirmed = (value, evidenceRef) => ({ status: 'confirmed', value, evidenceRef });
const unknown = { status: 'unknown' };

async function importDelivery(adapter, repository, row) {
  const { sourceId, recordId: sourceRecordId } = row;
  const payloadDigest = digestOf(row.payload);
  const stableKey = sourceRecordKey({ sourceId, sourceRecordId });
  const metadata = { label: row.label, stableKey, version: row.version, payloadDigest, expectedDigest: row.checksum };
  if (row.checksum !== payloadDigest) {
    return { ...metadata, status: 'quarantined', reason: 'checksum-mismatch' };
  }

  const raw = JSON.parse(row.payload);
  const timestamp = raw.playedAt === null ? null : Date.parse(raw.playedAt);
  if (timestamp !== null && (!Number.isFinite(timestamp) || !/(?:Z|[+-]\d{2}:\d{2})$/.test(raw.playedAt))) {
    return { ...metadata, status: 'quarantined', reason: 'invalid-match-timestamp' };
  }
  const iso = timestamp === null ? null : new Date(timestamp).toISOString();
  const archiveReference = `fixture-archive:${sourceId}:${sourceRecordId}:${row.version}`;
  const dateProof = `${archiveReference}:played-at`;
  const matchTime = iso ? { status: 'confirmed', at: iso, precision: 'instant', evidenceRef: dateProof } : unknown;
  const decisions = raw.participants.map(player => {
    const identity = iso ? resolveConfirmedAccount('synthetic', player.subject, iso, accounts)
      : { status: 'unknown', reason: 'match-time-unknown' };
    const membership = identity.status === 'confirmed'
      ? membershipAtMatch(identity.personId, matchTime, membershipPeriods)
      : { status: 'unknown', reason: 'identity-unresolved' };
    return { player, identity, membership };
  });
  const participants = decisions.map(({ player, identity, membership }) => ({
    personId: identity.personId ?? null, identity: identity.status, identityEvidenceRef: identity.evidenceRef,
    nicknameEvidence: player.nickname, teamId: player.teamId, teamEvidenceRef: 'fixture-team-assignment',
    membershipAtMatch: membership.status, membershipEvidenceRef: membership.evidenceRef,
    statistics: player.kills === undefined ? {} : { kills: player.kills },
  }));
  const outcome = raw.outcome?.trim().toLowerCase();
  const assessment = assessMatch({
    format: confirmed('CS2', 'fixture-format'),
    teams: confirmed([{ teamId: 'mad', rosterSize: 5 }, { teamId: 'opponent', rosterSize: 5 }], 'fixture-teams'),
    participants: participants.map(p => ({ ...p, identityStatus: p.identity, teamAssignment: 'confirmed' })),
    outcome: outcome ?? 'unknown', completeness: 'complete', concession: false,
  });

  const existing = [...(await adapter.snapshot()).canonical].flatMap(([matchId, canonical]) =>
    canonical.sourceAssociations.map(source => ({ ...source, matchId, decision: 'accepted' })));
  const link = associateSourceRecord({
    source: { sourceId, sourceRecordId }, proposedMatchId: row.matchId, evidence: row.linkEvidence, existing,
  });
  const association = link.status === 'associated' && assessment.madMatch === 'confirmed'
    ? { status: 'accepted', canonicalMatchId: row.matchId, expectedRevision: row.expectedRevision, evidenceRef: row.linkEvidence.evidenceRef }
    : { status: 'quarantine', reason: link.status === 'conflict' ? 'source-association-conflict' : 'insufficient-match-evidence' };
  const result = await repository.ingest({
    admission: { sourceId, descriptorRevision: 'fixture-terms-r1', allowed: true, archiveRights: row.archiveRights ?? 'confirmed', purpose: 'synthetic-dry-run', retentionClass: 'permitted-match-archive' },
    identity: { sourceId, sourceRecordId, sourceRecordVersion: row.version, reliableVersion: true, payloadDigest },
    versions: HISTORICAL_IMPORT_VERSIONS,
    observed: {
      source: { sourceId, sourceRecordId },
      map: confirmed(raw.map.trim().toLowerCase(), 'fixture-map'),
      playedAt: iso ? confirmed({ value: iso, precision: 'instant' }, dateProof) : unknown,
      outcome: outcome === undefined ? unknown : confirmed(outcome, 'fixture-outcome'),
      participants,
    },
    association, canonicalRevision: row.revision, archiveReference, archiveDigest: payloadDigest,
  });
  return {
    ...metadata, ...result,
    matchReasons: assessment.reasons,
    evidence: decisions.map(({ identity, membership }) => ({ identity, membership })),
    linkEvidence: row.linkEvidence,
  };
}

async function readState(adapter) {
  const snapshot = await adapter.snapshot();
  return {
    ...snapshot, canonical: [...snapshot.canonical], outbox: adapter.outboxState(),
    contributions: [...snapshot.canonical.keys()].flatMap(matchId => adapter.allContributions(matchId)),
  };
}

export async function runSyntheticHistoricalMigration() {
  const directory = await mkdtemp(join(tmpdir(), 'mad-synthetic-history-'));
  let adapter;
  try {
    adapter = new SqlitePersistenceTestAdapter(join(directory, 'scratch.sqlite'));
    let nextId = 0;
    const allocateId = () => `dry-run-${++nextId}`;
    const imports = new HistoricalImportRepository(adapter, allocateId);
    const rows = [];
    for (const row of deliveries) {
      const stableKey = sourceRecordKey({ sourceId: row.sourceId, sourceRecordId: row.recordId });
      if (suppressedSourceRecords.has(stableKey)) {
        rows.push({ label: row.label, status: 'suppressed', reason: 'synthetic-source-suppression' });
        continue;
      }
      rows.push(await importDelivery(adapter, imports, row));
    }

    const beforeBackup = await readState(adapter);
    const backupPath = join(directory, 'backup.sqlite');
    const backup = adapter.backupTo(backupPath);
    const verification = SqlitePersistenceTestAdapter.verifyBackup(backupPath, backup);
    if (verification.status !== 'verified') throw new Error(verification.reason);
    adapter.close();
    adapter = undefined;
    adapter = new SqlitePersistenceTestAdapter(backupPath);
    const restored = await readState(adapter);
    const replay = await importDelivery(adapter, new HistoricalImportRepository(adapter, allocateId), correctionReplay);
    const afterReplay = await readState(adapter);
    const delivery = await adapter.drainOutbox('synthetic-historical-dry-run', contributionsForCanonical);
    return {
      rows, beforeBackup, backup, verification, restored, replay, afterReplay, delivery,
      final: await readState(adapter),
    };
  } finally {
    try { adapter?.close(); } finally { await rm(directory, { recursive: true, force: true }); }
  }
}

/**
 * Offline read-only boundary for snapshot.json bytes. The supplied context is an
 * operator/adapter result, not authority created by this function. It deliberately
 * has no writer or D1 dependency.
 */
export function verifySnapshotPlanInput(bytes, { pinnedSource, scopeApproval, registry, recoveryCheckpoint, suppressedSourceRecords } = {}) {
  const blocked = reason => ({ status: 'blocked', reason, noWrite: true });
  if (!Buffer.isBuffer(bytes) || !pinnedSource || typeof pinnedSource.repository !== 'string' || !pinnedSource.repository.trim()
    || typeof pinnedSource.commit !== 'string' || !/^[a-f0-9]{40}$/.test(pinnedSource.commit)
    || typeof pinnedSource.path !== 'string' || !pinnedSource.path.trim()
    || typeof pinnedSource.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(pinnedSource.sha256)) return blocked('trusted-pinned-source-required');
  const expectedSha256 = pinnedSource.sha256;
  const actualSha256 = sha256(bytes);
  if (actualSha256 !== expectedSha256) return blocked('pinned-digest-mismatch');
  if (!scopeApproval || scopeApproval.status !== 'confirmed' || scopeApproval.scope !== 'historical-snapshot-read-dry-run'
    || scopeApproval.writeAllowed !== false || typeof scopeApproval.evidenceRef !== 'string' || !scopeApproval.evidenceRef.trim()) {
    return blocked('read-dry-run-scope-not-confirmed');
  }
  if (!registry || registry.status !== 'complete' || registry.coverage !== 'complete'
    || !(registry.accepted instanceof Map) || !(registry.proposed instanceof Map) || !(registry.ambiguous instanceof Set)
    || !(registry.held instanceof Set) || !(suppressedSourceRecords instanceof Set)) {
    return blocked('registry-crosswalk-incomplete');
  }
  if (!recoveryCheckpoint || recoveryCheckpoint.status !== 'verified' || recoveryCheckpoint.snapshotSha256 !== expectedSha256
    || typeof recoveryCheckpoint.evidenceRef !== 'string' || !recoveryCheckpoint.evidenceRef.trim()) {
    return blocked('recovery-checkpoint-unverified');
  }
  let snapshot;
  try { snapshot = JSON.parse(bytes.toString('utf8')); } catch { return blocked('snapshot-json-invalid'); }
  if (!snapshot || !snapshot.manifest || !Array.isArray(snapshot.matches)
    || !Number.isSafeInteger(snapshot.manifest.matchCount) || snapshot.manifest.matchCount !== snapshot.matches.length
    || !Number.isSafeInteger(snapshot.manifest.distinctSourceRecords)
    || snapshot.manifest.distinctSourceRecords !== new Set(snapshot.matches.map(row => `${row?.sourceId}\u0000${row?.sourceRecordId}`)).size) {
    return blocked('snapshot-manifest-count-mismatch');
  }
  if (snapshot.matches.some(row => !row || typeof row.sourceId !== 'string' || !row.sourceId.trim()
    || typeof row.sourceRecordId !== 'string' || !row.sourceRecordId.trim() || typeof row.payloadDigest !== 'string')) {
    return blocked('snapshot-row-invalid');
  }
  const dispositions = [registry.accepted, registry.proposed, registry.ambiguous, registry.held];
  const allDispositionKeys = new Set();
  for (const keys of dispositions) for (const key of keys.keys ? keys.keys() : keys) {
    if (allDispositionKeys.has(key)) return blocked('registry-crosswalk-conflict');
    allDispositionKeys.add(key);
  }
  const requiredKeys = new Set(snapshot.matches.map(row => sourceRecordKey({ sourceId: row.sourceId, sourceRecordId: row.sourceRecordId }))
    .filter(key => !suppressedSourceRecords.has(key)));
  if ([...requiredKeys].some(key => !allDispositionKeys.has(key)) || [...allDispositionKeys].some(key => !requiredKeys.has(key))) {
    return blocked('registry-crosswalk-incomplete');
  }
  for (const map of [registry.accepted, registry.proposed]) if ([...map.values()].some(value => typeof value !== 'string' || !value.trim())) {
    return blocked('registry-crosswalk-invalid');
  }
  return { status: 'verified', snapshot, snapshotSha256: actualSha256, noWrite: true };
}

function classifySnapshotRows(rows, registry, suppressed) {
  const seenSources = new Set();
  const canonical = new Set();
  const counts = { inputMatches: rows.length, distinctCanonical: 0, duplicate: 0, suppressed: 0, held: 0, quarantine: 0, unknownOutcome: 0, acceptedCrosswalk: 0 };
  const reasons = { crosswalkIncomplete: 0, proposedNotAccepted: 0, ambiguousAssociation: 0 };
  for (const row of rows) {
    const key = sourceRecordKey({ sourceId: row.sourceId, sourceRecordId: row.sourceRecordId });
    if (suppressed.has(key)) { counts.suppressed += 1; continue; }
    if (seenSources.has(key)) { counts.duplicate += 1; continue; }
    seenSources.add(key);
    if (registry.ambiguous.has(key)) { counts.quarantine += 1; reasons.ambiguousAssociation += 1; continue; }
    const canonicalMatchId = registry.accepted.get(key);
    if (!canonicalMatchId) {
      counts.held += 1;
      if (registry.proposed.has(key)) reasons.proposedNotAccepted += 1;
      else reasons.crosswalkIncomplete += 1;
      continue;
    }
    counts.acceptedCrosswalk += 1;
    const fixture = importInput({
      admission: { ...importInput().admission, sourceId: row.sourceId },
      identity: { ...importInput().identity, sourceId: row.sourceId, sourceRecordId: row.sourceRecordId, payloadDigest: row.payloadDigest },
      observed: { ...importInput().observed, source: { sourceId: row.sourceId, sourceRecordId: row.sourceRecordId }, outcome: row.outcome },
      association: { status: 'accepted', canonicalMatchId, expectedRevision: null, evidenceRef: 'synthetic-crosswalk-evidence' },
      archiveReference: `synthetic-archive:${row.sourceRecordId}`, archiveDigest: row.payloadDigest,
    });
    const classified = preflightHistoricalImport(fixture);
    if (classified.disposition) { counts.quarantine += 1; reasons.ambiguousAssociation += 1; continue; }
    if (canonical.has(canonicalMatchId)) { counts.duplicate += 1; continue; }
    canonical.add(canonicalMatchId);
    counts.distinctCanonical += 1;
    if (classified.canonicalReadRecord?.outcome === 'unknown') counts.unknownOutcome += 1;
  }
  return { counts, reasons };
}

/** Aggregate-only plan over a generated snapshot.json fixture; never calls ingest. */
export function runSyntheticSnapshotPlan() {
  const count = 2433;
  const sourceId = 'synthetic-pinned-snapshot';
  const rows = Array.from({ length: count }, (_, index) => ({
    sourceId, sourceRecordId: `synthetic-snapshot-record-${index}`, payloadDigest: digestOf(`synthetic-payload-${index}`),
    outcome: index === 1 ? unknown : confirmed(index % 3 === 0 ? 'draw' : index % 3 === 1 ? 'win' : 'loss', `fixture-outcome-${index}`),
  }));
  rows[count - 5] = { ...rows[count - 5], sourceRecordId: rows[0].sourceRecordId, payloadDigest: rows[0].payloadDigest };
  rows[count - 4] = { ...rows[count - 4], sourceId: 'synthetic-suppressed-source', sourceRecordId: 'synthetic-deleted-record' };
  rows[count - 3] = { ...rows[count - 3], sourceRecordId: 'synthetic-proposed-only' };
  rows[count - 2] = { ...rows[count - 2], sourceRecordId: 'synthetic-ambiguous-link' };
  rows[count - 1] = { ...rows[count - 1], sourceRecordId: 'synthetic-unmapped-record' };

  const accepted = new Map(rows.slice(0, count - 5).map((row, index) => [sourceRecordKey({ sourceId: row.sourceId, sourceRecordId: row.sourceRecordId }), `synthetic-canonical-${index}`]));
  accepted.set(sourceRecordKey({ sourceId: rows[count - 5].sourceId, sourceRecordId: rows[count - 5].sourceRecordId }), 'synthetic-canonical-0');
  const proposed = new Map([[sourceRecordKey({ sourceId: rows[count - 3].sourceId, sourceRecordId: rows[count - 3].sourceRecordId }), 'synthetic-proposed-canonical']]);
  const ambiguous = new Set([sourceRecordKey({ sourceId: rows[count - 2].sourceId, sourceRecordId: rows[count - 2].sourceRecordId })]);
  const held = new Set([sourceRecordKey({ sourceId: rows[count - 1].sourceId, sourceRecordId: rows[count - 1].sourceRecordId })]);
  const suppressed = new Set([sourceRecordKey({ sourceId: rows[count - 4].sourceId, sourceRecordId: rows[count - 4].sourceRecordId })]);
  const registry = { status: 'complete', coverage: 'complete', accepted, proposed, ambiguous, held };
  const bytes = Buffer.from(JSON.stringify({ manifest: { matchCount: rows.length,
    distinctSourceRecords: new Set(rows.map(row => `${row.sourceId}\u0000${row.sourceRecordId}`)).size }, matches: rows }));
  const expectedSha256 = sha256(bytes);
  const verified = verifySnapshotPlanInput(bytes, {
    pinnedSource: { repository: 'synthetic/fixtures', commit: 'a'.repeat(40), path: 'snapshot.json', sha256: expectedSha256 },
    scopeApproval: { status: 'confirmed', scope: 'historical-snapshot-read-dry-run', writeAllowed: false, evidenceRef: 'synthetic-test-scope-only' },
    registry,
    recoveryCheckpoint: { status: 'verified', snapshotSha256: expectedSha256, evidenceRef: 'synthetic-test-checkpoint-only' },
    suppressedSourceRecords: suppressed,
  });
  if (verified.status !== 'verified') throw new Error(`Synthetic snapshot fixture failed verification: ${verified.reason}`);
  const { counts, reasons } = classifySnapshotRows(verified.snapshot.matches, registry, suppressed);

  return {
    mode: 'synthetic-snapshot-plan-only',
    registry: registry.status,
    inputVerification: 'verified-synthetic-fixture',
    recoveryCheckpoint: 'synthetic-fixture-only',
    writePermission: 'none: no current scoped grant or target observation',
    counts,
    reasons,
    noWrite: true,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length === 3 && process.argv[2] === '--snapshot-plan') {
    console.log(JSON.stringify(runSyntheticSnapshotPlan(), null, 2));
    process.exit(0);
  }
  if (process.argv.length !== 2) throw new Error('This dry-run accepts only its bundled synthetic fixtures');
  const { rows, verification, replay, delivery, final } = await runSyntheticHistoricalMigration();
  console.log(JSON.stringify({
    mode: 'synthetic-only',
    counts: Object.fromEntries(Array.from(Map.groupBy(rows, row => row.status), ([status, group]) => [status, group.length])),
    rows: rows.map(({ label, status, reason, matchReasons, evidence, stableKey, version, payloadDigest, expectedDigest, processingKey, receiptId, linkEvidence }) =>
      ({ label, status, reason, matchReasons, evidence, stableKey, version, payloadDigest, expectedDigest, processingKey, receiptId, linkEvidence })),
    backup: verification, replay: replay.status, outbox: delivery,
    canonical: final.canonical.map(([matchId, row]) => ({ matchId, revision: row.revision, outcome: row.observation.outcome, sourceAssociations: row.sourceAssociations, revisionEvidence: row.revisionEvidence })),
    currentContributions: final.contributions.length,
  }, null, 2));
}
