import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { membershipAtMatch, resolveConfirmedAccount } from '../../../modules/community/src/domain.ts';
import { assessMatch, associateSourceRecord, sourceRecordKey } from '../../../modules/matches/src/domain.ts';
import { HistoricalImportRepository } from '../../../modules/matches/src/persistence/historical-import-repository.ts';
import { HISTORICAL_IMPORT_VERSIONS } from './historical-import-fixtures.mjs';
import { accounts, correctionReplay, deliveries, membershipPeriods, suppressedSourceRecords } from './historical-migration-fixtures.mjs';
import { SqlitePersistenceTestAdapter } from './sqlite-reference-adapter.mjs';
import { contributionsForCanonical } from './unified-import-scenario.mjs';

const digestOf = payload => `sha256:${createHash('sha256').update(payload).digest('hex')}`;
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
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
