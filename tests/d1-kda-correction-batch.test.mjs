import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  createD1HistoricalArchiveRunner,
  digestKdaCorrectionEnvelope,
  KDA_CORRECTION_TARGET,
} from '../tools/trusted-historical-runner/entry.mjs';
import { verifyTrustedRunnerBundle } from '../tools/historical-archive-owner-guard.mjs';
import { extractTypedColumns, projectCanonicalMatchContributions } from '../modules/matches/src/persistence/d1-match-statistics-contributions.ts';

function createDatabase({ beforeBatch } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE match_canonical_revisions (
      match_id TEXT NOT NULL, revision TEXT NOT NULL, expected_revision TEXT, record_json TEXT NOT NULL, evidence_ref TEXT NOT NULL,
      PRIMARY KEY (match_id, revision)
    );
    CREATE TABLE match_canonical_records (
      match_id TEXT PRIMARY KEY, revision TEXT NOT NULL, date_sort_key INTEGER, record_json TEXT NOT NULL,
      completeness TEXT NOT NULL, statistical_scope TEXT NOT NULL, historical_eligibility TEXT NOT NULL
    );
    CREATE TABLE match_source_associations (
      source_id TEXT NOT NULL, source_record_id TEXT NOT NULL, match_id TEXT NOT NULL,
      source_record_version TEXT, payload_digest TEXT NOT NULL, PRIMARY KEY(source_id, source_record_id)
    );
    CREATE TABLE match_outbox (
      task_key TEXT PRIMARY KEY, match_id TEXT NOT NULL, revision TEXT NOT NULL, payload_json TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'delivered', 'superseded'))
    );
    CREATE TABLE match_participations (match_id TEXT NOT NULL, person_id TEXT NOT NULL, PRIMARY KEY(match_id, person_id));
    CREATE TABLE match_statistics_contributions (
      match_id TEXT NOT NULL, revision TEXT NOT NULL, person_id TEXT NOT NULL, contribution_json TEXT NOT NULL,
      kills INTEGER, deaths INTEGER, assists INTEGER, result TEXT, team_number INTEGER, damage INTEGER,
      rounds_played INTEGER, adr REAL, headshot_kills INTEGER, hs_percent REAL, kast_percent REAL,
      kast_numerator INTEGER, kast_denominator INTEGER, rating REAL, rating_version TEXT, shots_fired INTEGER,
      shots_hit INTEGER, s_acc_percent REAL, historical_eligible INTEGER, strict_eligible INTEGER, date_sort_key INTEGER,
      stats_source TEXT, calc_method TEXT, source_evidence_ref TEXT, metrics_coverage TEXT,
      PRIMARY KEY(match_id, person_id)
    );
    CREATE TABLE match_import_receipts (
      receipt_key TEXT PRIMARY KEY, source_id TEXT NOT NULL, source_record_id TEXT NOT NULL, payload_digest TEXT NOT NULL
    );
    CREATE TABLE community_recovery_gate (gate_id TEXT PRIMARY KEY, state TEXT NOT NULL);
    CREATE TABLE community_processing_restrictions (
      restriction_id TEXT PRIMARY KEY, subject_ref TEXT NOT NULL, scope TEXT NOT NULL, status TEXT NOT NULL
    );
    CREATE TABLE community_roster_import_suppressions (
      digest_kind TEXT NOT NULL, subject_digest TEXT NOT NULL, PRIMARY KEY(digest_kind, subject_digest)
    );
    INSERT INTO community_recovery_gate(gate_id, state) VALUES ('primary', 'open');
  `);
  let batchCalls = 0;
  let maxBoundParameters = 0;
  const db = {
    async batch(statements) {
      batchCalls += 1;
      if (beforeBatch) await beforeBatch(sqlite, batchCalls);
      sqlite.exec('BEGIN');
      try {
        const results = statements.map(statement => {
          const sql = statement.sql;
          return { meta: { changes: Number(sqlite.prepare(sql).run(...statement.values).changes) } };
        });
        sqlite.exec('COMMIT');
        return results.map(result => ({ success: true, ...result }));
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  db.prepare = sql => {
    let values = [];
    const statement = {
      bind(...bound) {
        maxBoundParameters = Math.max(maxBoundParameters, bound.length);
        assert.ok(bound.length <= 100, 'each D1 statement stays within the bound-parameter limit');
        values = bound;
        return this;
      },
      async first() { return sqlite.prepare(sql).get(...values) ?? null; },
      async all() { return { success: true, results: sqlite.prepare(sql).all(...values) }; },
      run() { return sqlite.prepare(sql).run(...values); },
    };
    Object.defineProperties(statement, { sql: { value: sql }, values: { get: () => values } });
    return statement;
  };
  return { db, sqlite, get maxBoundParameters() { return maxBoundParameters; }, get batchCalls() { return batchCalls; } };
}

function seed(sqlite) {
  const sourceId = 'source:synthetic-kda-correction';
  const evidenceDigest = `sha256:${'f'.repeat(64)}`;
  const corrections = [];
  for (let index = 0; index < 4; index += 1) {
    const matchId = `match:synthetic-${index + 1}`;
    const personRef = `person:synthetic-${index + 1}`;
    const sourceRecordId = `record:synthetic-${index + 1}`;
    const sourcePayloadDigest = `sha256:${String(index + 1).repeat(64)}`;
    const expected = { kills: index === 0 ? null : index === 1 ? 0 : 3, deaths: index === 2 ? null : 2, assists: 1 };
    const participants = Array.from({ length: 4 }, (_, participantIndex) => {
      const participantRef = participantIndex === 0 ? personRef : `person:synthetic-${index + 1}-peer-${participantIndex}`;
      const stats = participantIndex === 0 ? {
        ...(expected.kills === null ? {} : { kills: expected.kills }),
        ...(expected.deaths === null ? {} : { deaths: expected.deaths }), assists: expected.assists, damage: 88,
      } : { kills: participantIndex + 2, deaths: participantIndex + 1, assists: participantIndex, damage: 55 };
      return { personId: participantRef, identityStatus: 'confirmed', teamId: null, teamAssignment: 'unknown',
        membershipAtMatch: 'unknown', statistics: stats };
    });
    const original = {
      matchId, revision: 'revision:old', statisticalScope: 'eligible', historicalEligibility: 'eligible',
      playedAt: { status: 'unknown' }, matchDate: { status: 'unknown' }, format: { status: 'unknown' },
      map: { status: 'unknown' }, outcome: 'unknown', completeness: 'incomplete', statistics: 'unknown',
      teams: { status: 'unknown' }, concession: { status: 'unknown' },
      sourceAssociations: [{ sourceId, sourceRecordId, sourceRecordVersion: 'source-version-1', payloadDigest: sourcePayloadDigest }],
      participants,
    };
    const recordJson = JSON.stringify(original);
    sqlite.prepare(`INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref)
      VALUES (?, 'revision:old', NULL, ?, 'evidence:original')`).run(matchId, recordJson);
    sqlite.prepare(`INSERT INTO match_canonical_records
      (match_id, revision, date_sort_key, record_json, completeness, statistical_scope, historical_eligibility)
      VALUES (?, 'revision:old', NULL, ?, 'incomplete', 'eligible', 'eligible')`).run(matchId, recordJson);
    sqlite.prepare(`INSERT INTO match_source_associations(source_id, source_record_id, match_id, source_record_version, payload_digest)
      VALUES (?, ?, ?, 'source-version-1', ?)`).run(sourceId, sourceRecordId, matchId, sourcePayloadDigest);
    for (const participant of participants) {
      sqlite.prepare('INSERT INTO match_participations(match_id, person_id) VALUES (?, ?)').run(matchId, participant.personId);
    }
    const contribution = projectCanonicalMatchContributions(original);
    assert.equal(contribution.status, 'classified');
    for (const contributionRow of contribution.contributions) {
      const typed = extractTypedColumns({ ...contributionRow, dateSortKey: null });
      const typedColumns = Object.keys(typed);
      sqlite.prepare(`INSERT INTO match_statistics_contributions
        (match_id, revision, person_id, contribution_json, ${typedColumns.join(', ')})
        VALUES (?, ?, ?, ?, ${typedColumns.map(() => '?').join(', ')})`)
        .run(matchId, 'revision:old', contributionRow.personId, JSON.stringify(contributionRow), ...Object.values(typed));
    }
    sqlite.prepare('INSERT INTO match_import_receipts(receipt_key, source_id, source_record_id, payload_digest) VALUES (?, ?, ?, ?)')
      .run(`receipt:${index + 1}`, sourceId, sourceRecordId, sourcePayloadDigest);
    corrections.push({
      sourceId, sourceRecordId, sourceRecordVersion: 'source-version-1', sourcePayloadDigest,
      matchId, personRef, expectedRevision: 'revision:old', expected,
      corrected: [{ kills: 1, deaths: 2, assists: 3 }, { kills: 2, deaths: 3, assists: 4 },
        { kills: 3, deaths: 4, assists: 5 }, { kills: 4, deaths: 3, assists: 2 }][index],
      evidenceRef: `evidence:synthetic-correction-${index + 1}`, correctionEvidenceDigest: evidenceDigest,
      suppressionSubjects: participants.map((participant, participantIndex) => ({
        personRef: participant.personId,
        digests: [
          { digestKind: 'legacy-source-id', subjectDigest: `sha256:${String(index + 5).repeat(64)}` },
          { digestKind: 'steam-id64', subjectDigest: `sha256:${String(index + participantIndex + 1).padStart(2, '0').repeat(32)}` },
        ],
      })),
    });
  }
  return { sourceId, corrections };
}

function makeRunner(db, admission = true) {
  return createD1HistoricalArchiveRunner(db, {
    async readAdmission(sourceId) {
      return admission && sourceId === 'source:synthetic-kda-correction'
        ? { sourceId, descriptorRevision: 'revision:synthetic', allowed: true,
            archiveRights: 'confirmed', purpose: 'synthetic correction fixture', retentionClass: 'permitted-match-archive' }
        : null;
    },
  });
}

const counts = sqlite => ({
  revisions: sqlite.prepare('SELECT COUNT(*) AS n FROM match_canonical_revisions').get().n,
  receipts: sqlite.prepare('SELECT COUNT(*) AS n FROM match_import_receipts').get().n,
  associations: sqlite.prepare('SELECT COUNT(*) AS n FROM match_source_associations').get().n,
  participations: sqlite.prepare('SELECT COUNT(*) AS n FROM match_participations').get().n,
  contributions: sqlite.prepare('SELECT COUNT(*) AS n FROM match_statistics_contributions').get().n,
  outbox: sqlite.prepare('SELECT COUNT(*) AS n FROM match_outbox').get().n,
});

test('protected KDA correction batch is atomic, projection-consistent, and replay-safe', async () => {
  assert.equal(await verifyTrustedRunnerBundle(process.cwd()), true, 'correction adapter is part of the pinned operator bundle');
  const staleDb = createDatabase({ beforeBatch(sqlite, call) {
    if (call === 1) sqlite.prepare(`UPDATE match_canonical_records SET revision = 'revision:concurrent-stale'
      WHERE match_id = 'match:synthetic-4'`).run();
  }});
  const staleSeed = seed(staleDb.sqlite);
  try {
    const before = counts(staleDb.sqlite);
    const stalePayload = { sourceId: staleSeed.sourceId, target: KDA_CORRECTION_TARGET, corrections: staleSeed.corrections };
    const staleEnvelope = { ...stalePayload, digest: await digestKdaCorrectionEnvelope(stalePayload) };
    await assert.rejects(makeRunner(staleDb.db).runKdaCorrection(staleEnvelope, 'apply', staleEnvelope.digest), /UNIQUE constraint failed/);
    const after = counts(staleDb.sqlite);
    assert.deepEqual(after, { ...before, revisions: before.revisions, outbox: 0 }, 'no correction writes survive stale CAS');
    assert.equal(staleDb.sqlite.prepare("SELECT COUNT(*) AS n FROM match_canonical_records WHERE revision LIKE 'sha256:kda-correction-v1:%'").get().n, 0);
    assert.equal(staleDb.sqlite.prepare("SELECT COUNT(*) AS n FROM match_canonical_records WHERE revision = 'revision:old'").get().n, 3);
  } finally { staleDb.sqlite.close(); }

  const fixture = createDatabase();
  const { db, sqlite } = fixture;
  const seeded = seed(sqlite);
  try {
    const initial = counts(sqlite);
    const denied = makeRunner(db, false);
    const payload = { sourceId: seeded.sourceId, target: KDA_CORRECTION_TARGET, corrections: seeded.corrections };
    const envelope = { ...payload, digest: await digestKdaCorrectionEnvelope(payload) };
    await assert.deepEqual(await makeRunner(db).runKdaCorrection(envelope, 'dry-run'), { status: 'planned', revisions: 4 });
    assert.equal(fixture.batchCalls, 0, 'dry-run never calls D1 batch');
    assert.deepEqual(counts(sqlite), initial, 'dry-run does not write');
    const tampered = { ...envelope, digest: `sha256:${'0'.repeat(64)}` };
    await assert.rejects(makeRunner(db).runKdaCorrection(tampered, 'apply', tampered.digest), /envelope is invalid/);
    await assert.rejects(makeRunner(db).runKdaCorrection(envelope, 'apply', `sha256:${'0'.repeat(64)}`), /approval digest mismatch/);
    await assert.rejects(denied.runKdaCorrection(envelope, 'apply', envelope.digest), /admission unavailable/);
    assert.deepEqual(counts(sqlite), initial, 'missing trusted admission performs no writes');

    sqlite.prepare(`INSERT INTO community_roster_import_suppressions(digest_kind, subject_digest)
      VALUES ('legacy-source-id', ?)`).run(seeded.corrections[1].suppressionSubjects[0].digests[0].subjectDigest);
    await assert.rejects(makeRunner(db).runKdaCorrection(envelope, 'apply', envelope.digest), /blocked by suppression/);
    sqlite.prepare('DELETE FROM community_roster_import_suppressions').run();
    assert.deepEqual(counts(sqlite), initial, 'suppressed input performs no writes');
    sqlite.prepare("UPDATE community_recovery_gate SET state = 'locked_pending_reconciliation' WHERE gate_id = 'primary'").run();
    await assert.rejects(makeRunner(db).runKdaCorrection(envelope, 'apply', envelope.digest), /blocked by recovery gate/);
    sqlite.prepare("UPDATE community_recovery_gate SET state = 'open' WHERE gate_id = 'primary'").run();
    sqlite.prepare(`INSERT INTO community_processing_restrictions(restriction_id, subject_ref, scope, status)
      VALUES ('restriction:synthetic', 'person:synthetic-2', 'all_non_essential', 'active')`).run();
    await assert.rejects(makeRunner(db).runKdaCorrection(envelope, 'apply', envelope.digest), /blocked by processing restriction/);
    sqlite.prepare("DELETE FROM community_processing_restrictions WHERE restriction_id = 'restriction:synthetic'").run();
    assert.deepEqual(counts(sqlite), initial, 'recovery and processing guards perform no writes');

    const applied = await makeRunner(db).runKdaCorrection(envelope, 'apply', envelope.digest);
    assert.deepEqual(applied, { status: 'applied', revisions: 4 });
    assert.equal(fixture.batchCalls, 1, 'all four corrections use one D1 batch');
    const afterApply = counts(sqlite);
    assert.deepEqual(afterApply, { revisions: 8, receipts: initial.receipts, associations: initial.associations,
      participations: initial.participations, contributions: initial.contributions, outbox: 4 });
    const totals = { kills: 0, deaths: 0, assists: 0 };
    for (let index = 0; index < 4; index += 1) {
      const matchId = `match:synthetic-${index + 1}`;
      const saved = sqlite.prepare('SELECT revision, record_json, statistical_scope, historical_eligibility FROM match_canonical_records WHERE match_id = ?').get(matchId);
      const record = JSON.parse(saved.record_json);
      const participant = record.participants[0];
      const contribution = sqlite.prepare(`SELECT revision, contribution_json, kills, deaths, assists
        FROM match_statistics_contributions WHERE match_id = ? AND person_id = ?`).get(matchId, `person:synthetic-${index + 1}`);
      assert.equal(saved.revision, record.revision);
      assert.equal(saved.statistical_scope, 'eligible');
      assert.equal(saved.historical_eligibility, 'eligible');
      assert.equal(record.outcome, 'unknown');
      assert.equal(record.sourceAssociations[0].sourceRecordId, `record:synthetic-${index + 1}`);
      assert.equal(participant.statistics.damage, 88, 'unrelated participant metrics are preserved');
      for (const key of Object.keys(totals)) totals[key] += participant.statistics[key];
      assert.equal(contribution.revision, saved.revision);
      assert.equal(JSON.parse(contribution.contribution_json).statistics.kills, participant.statistics.kills);
      assert.equal(JSON.parse(contribution.contribution_json).statistics.deaths, participant.statistics.deaths);
      assert.equal(JSON.parse(contribution.contribution_json).statistics.assists, participant.statistics.assists);
      assert.deepEqual([contribution.kills, contribution.deaths, contribution.assists],
        [participant.statistics.kills, participant.statistics.deaths, participant.statistics.assists]);
    }
    assert.deepEqual(totals, { kills: 10, deaths: 12, assists: 14 });
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM match_participations').get().n, 16);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM match_import_receipts').get().n, 4);
    assert.ok(fixture.maxBoundParameters <= 100, `max D1 bound parameters: ${fixture.maxBoundParameters}`);

    assert.deepEqual(await makeRunner(db).runKdaCorrection(envelope, 'apply', envelope.digest), { status: 'replay', revisions: 4 });
    assert.equal(fixture.batchCalls, 1, 'replay issues no D1 batch');
    assert.deepEqual(counts(sqlite), afterApply, 'identical replay adds no revision or outbox row');
  } finally { sqlite.close(); }
});
