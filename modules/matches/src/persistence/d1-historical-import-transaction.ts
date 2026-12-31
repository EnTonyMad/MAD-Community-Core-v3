import {
  receiptKey,
  sourceRecordKey,
  type ExistingReceipt,
  type ProcessingKey,
  type SourceReceiptIdentity,
} from '../domain.ts';
import { canonicalMatchRecencyKey, type CanonicalMatchReadRecord } from '../application.ts';
import type {
  HistoricalImportTransactionBoundaryPort,
  HistoricalImportTransactionPort,
  ImportDisposition,
  ImportCommitInput,
} from './historical-import-repository.ts';

type ReceiptRow = {
  receipt_key: string;
  receipt_id: string;
  payload_digest: string;
  result_json: string;
};

type PositionRow = { receipt_key: string; result_json: string; disposition: string };

type StagedMutation = {
  statements: D1PreparedStatement[];
  kind: 'disposition' | 'replay-position' | 'canonical-write';
  receiptKey: string;
  sourcePosition?: { sourceId: string; sequence: number };
};

const decode = <T>(value: string): T => JSON.parse(value) as T;
const savedReceiptKey = (identity: SourceReceiptIdentity): string => String(receiptKey(identity));
const savedSourceKey = (identity: SourceReceiptIdentity): string => String(sourceRecordKey(identity));

export type CanonicalScopeSqlProjection = {
  statisticalScope: 'eligible' | 'excluded' | 'unknown';
  historicalEligibility: 'eligible' | 'excluded' | 'unknown';
};

/** Keep the typed 0023 scope projection identical to the existing canonical backfill mapping. */
export function projectCanonicalScopeColumns(record: Pick<CanonicalMatchReadRecord, 'statisticalScope'> & { historicalEligibility?: unknown }): CanonicalScopeSqlProjection {
  const statisticalScope = record.statisticalScope;
  const historicalEligibility = record.historicalEligibility;
  return {
    statisticalScope: statisticalScope === 'eligible' || statisticalScope === 'excluded' ? statisticalScope : 'unknown',
    historicalEligibility: historicalEligibility === 'eligible' || historicalEligibility === 'excluded' ? historicalEligibility : 'unknown',
  };
}

type ConfirmedMatchDate = Extract<NonNullable<CanonicalMatchReadRecord['matchDate']>, { status: 'confirmed' }>;

function confirmedDate(record: CanonicalMatchReadRecord): ConfirmedMatchDate | null {
  if (record.matchDate?.status === 'confirmed') return record.matchDate;
  if (record.playedAt.status === 'confirmed') {
    return { status: 'confirmed', precision: 'date-time', instant: record.playedAt.value.instant, evidenceRef: record.playedAt.evidenceRef };
  }
  return null;
}

/** A conservative observation fallback may add evidence, but it may not erase facts from the expected revision. */
function fallbackWouldDowngrade(previous: CanonicalMatchReadRecord, candidate: CanonicalMatchReadRecord): boolean {
  const loses = (before: { status: string } | undefined, after: { status: string } | undefined) =>
    !!before && before.status !== 'unknown' && (!after || after.status === 'unknown');
  if (loses(previous.map, candidate.map) || loses(previous.format, candidate.format) || loses(previous.teams, candidate.teams)
    || loses(previous.score, candidate.score) || loses(previous.concession, candidate.concession)) return true;
  if ((previous.outcome !== 'unknown' && candidate.outcome === 'unknown')
    || (previous.completeness === 'complete' && candidate.completeness === 'incomplete')
    || (previous.statisticalScope !== 'unknown' && candidate.statisticalScope === 'unknown')
    || (previous.statistics !== 'unknown' && candidate.statistics === 'unknown')) return true;

  const beforeDate = confirmedDate(previous);
  const afterDate = confirmedDate(candidate);
  if (beforeDate && !afterDate) return true;
  if (beforeDate && afterDate) {
    const rank = { year: 1, month: 2, day: 3, 'date-time': 4 };
    if (rank[afterDate.precision] < rank[beforeDate.precision]) return true;
  }

  for (const before of previous.participants) {
    const sameIdentity = before.personId
      ? candidate.participants.find(row => row.personId === before.personId)
      : null;
    if (before.personId && before.identityStatus === 'confirmed'
      && (!sameIdentity || sameIdentity.identityStatus !== 'confirmed')) return true;
    if (before.teamAssignment === 'confirmed' && sameIdentity?.teamAssignment !== 'confirmed') return true;
    if (before.membershipAtMatch !== 'unknown' && sameIdentity?.membershipAtMatch === 'unknown') return true;
    const beforeNickname = before.matchNickname;
    if (beforeNickname?.status === 'confirmed'
      && !candidate.participants.some(row => row.matchNickname?.status === 'confirmed'
        && row.matchNickname.value === beforeNickname.value
        && row.matchNickname.evidenceRef === beforeNickname.evidenceRef)) return true;
    if (before.statistics && (!sameIdentity?.statistics
      || Object.keys(before.statistics).some(key => sameIdentity.statistics?.[key as keyof typeof before.statistics] === undefined))) return true;
  }
  return previous.sourceAssociations.some(source => !candidate.sourceAssociations.some(next =>
    next.sourceId === source.sourceId && next.sourceRecordId === source.sourceRecordId));
}

/**
 * D1 implementation of the existing historical-import transaction port.
 * Receipt, source-position, canonical revision/read row, association, participation index and
 * statistics rebuild task are committed together through the existing D1 batch boundary.
 */
export class D1HistoricalImportTransactionBoundary implements HistoricalImportTransactionBoundaryPort {
  private readonly database: D1Database;

  constructor(database: D1Database) {
    this.database = database;
  }

  private async hasCanonicalScopeProjection(): Promise<boolean> {
    const schema = await this.database.prepare('PRAGMA table_info(match_canonical_records)').all<{ name?: unknown }>();
    if (!Array.isArray(schema.results) || schema.results.some(column => !column || typeof column.name !== 'string')) {
      throw new Error('canonical match projection schema could not be verified');
    }
    const names = new Set(schema.results.map(column => column.name as string));
    if (['match_id', 'revision', 'date_sort_key', 'record_json'].some(name => !names.has(name))) {
      throw new Error('canonical match base schema could not be verified');
    }
    const hasStatisticalScope = names.has('statistical_scope');
    const hasHistoricalEligibility = names.has('historical_eligibility');
    const hasProjectionMarker = names.has('completeness');
    if (hasStatisticalScope !== hasHistoricalEligibility || hasStatisticalScope !== hasProjectionMarker) {
      throw new Error('canonical match scope projection schema is incomplete');
    }
    return hasStatisticalScope;
  }

  async run<T>(work: (transaction: HistoricalImportTransactionPort) => Promise<T>): Promise<T> {
    const staged: StagedMutation[] = [];
    const ensureNoMutation = () => {
      if (staged.length) throw new Error('D1 historical transaction supports one terminal mutation per import operation');
    };
    const stagePosition = async (
      statements: D1PreparedStatement[],
      identity: SourceReceiptIdentity,
      result: ImportDisposition,
      sourcePosition: { sourceId: string; sequence: number } | undefined,
      preserveExistingResult = false,
    ) => {
      if (!sourcePosition) return;
      if (sourcePosition.sourceId !== identity.sourceId || !Number.isSafeInteger(sourcePosition.sequence) || sourcePosition.sequence < 1) {
        throw new TypeError('source position must use the receipt source and a positive safe sequence');
      }
      const key = savedReceiptKey(identity);
      const existing = await this.database.prepare(`
        SELECT receipt_key, result_json, disposition
        FROM match_source_positions WHERE source_id = ? AND sequence = ?`)
        .bind(sourcePosition.sourceId, sourcePosition.sequence)
        .first<PositionRow>();
      if (existing && existing.receipt_key !== key) throw new Error('source position already has a different receipt');
      if (existing && preserveExistingResult) return;
      if (existing) {
        statements.push(this.database.prepare(`
          UPDATE match_source_positions SET disposition = ?, result_json = ?
          WHERE source_id = ? AND sequence = ? AND receipt_key = ?`)
          .bind(result.status, JSON.stringify(result), sourcePosition.sourceId, sourcePosition.sequence, key));
      } else {
        statements.push(this.database.prepare(`
          INSERT INTO match_source_positions(source_id, sequence, receipt_key, disposition, result_json)
          VALUES(?, ?, ?, ?, ?)`)
          .bind(sourcePosition.sourceId, sourcePosition.sequence, key, result.status, JSON.stringify(result)));
      }
    };

    const transaction: HistoricalImportTransactionPort = {
      receiptsForRecord: async key => {
        ensureNoMutation();
        const result = await this.database.prepare(`
          SELECT receipt_key AS key, receipt_id AS receiptId, payload_digest AS payloadDigest, disposition
          FROM match_import_receipts WHERE source_key = ? ORDER BY receipt_key`)
          .bind(String(key))
          .all<ExistingReceipt>();
        return result.results;
      },
      previousResult: async key => {
        ensureNoMutation();
        const row = await this.database.prepare('SELECT result_json FROM match_import_receipts WHERE receipt_key = ?')
          .bind(key)
          .first<{ result_json: string }>();
        return row ? decode<Exclude<ImportDisposition, { status: 'replay' }>>(row.result_json) : null;
      },
      recordDisposition: async input => {
        ensureNoMutation();
        const key = savedReceiptKey(input.identity);
        const current = await this.database.prepare(`
          SELECT receipt_key, receipt_id, payload_digest, result_json
          FROM match_import_receipts WHERE receipt_key = ?`)
          .bind(key)
          .first<ReceiptRow>();
        let result: ImportDisposition = input.result;
        const statements: D1PreparedStatement[] = [];

        if (input.result.status === 'receipt-conflict') {
          if (!current || current.receipt_id !== input.receiptId || current.payload_digest !== input.result.acceptedDigest) {
            throw new Error('receipt conflict no longer matches the accepted source receipt');
          }
        } else if (current) {
          if (current.payload_digest !== input.identity.payloadDigest) {
            result = {
              status: 'receipt-conflict', receiptId: current.receipt_id, processingKey: input.processingKey,
              acceptedDigest: current.payload_digest, incomingDigest: input.identity.payloadDigest,
            };
          } else {
            const prior = decode<Exclude<ImportDisposition, { status: 'replay' }>>(current.result_json);
            result = { status: 'replay', receiptId: current.receipt_id, processingKey: input.processingKey, prior };
          }
        } else {
          statements.push(this.database.prepare(`
            INSERT INTO match_import_receipts(
              receipt_key, source_key, receipt_id, source_id, source_record_id, source_record_version,
              reliable_version, payload_digest, processing_key, disposition, result_json, source_position
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .bind(
              key, savedSourceKey(input.identity), input.receiptId, input.identity.sourceId,
              input.identity.sourceRecordId, input.identity.sourceRecordVersion,
              input.identity.reliableVersion ? 1 : 0, input.identity.payloadDigest,
              input.processingKey, input.result.status, JSON.stringify(input.result), input.sourcePosition?.sequence ?? null,
            ));
        }

        await stagePosition(
          statements, input.identity, result, input.sourcePosition,
          result.status === 'receipt-conflict',
        );
        staged.push({
          statements, kind: 'disposition', receiptKey: key,
          ...(input.sourcePosition ? { sourcePosition: input.sourcePosition } : {}),
        });
        return result;
      },
      recordReplayPosition: async input => {
        ensureNoMutation();
        const key = savedReceiptKey(input.identity);
        const current = await this.database.prepare(`
          SELECT receipt_id, payload_digest FROM match_import_receipts WHERE receipt_key = ?`)
          .bind(key)
          .first<{ receipt_id: string; payload_digest: string }>();
        if (!current || current.receipt_id !== input.receiptId || current.payload_digest !== input.identity.payloadDigest) {
          throw new Error('replay receipt no longer matches source input');
        }
        const statements: D1PreparedStatement[] = [];
        await stagePosition(statements, input.identity, input.result, input.sourcePosition, true);
        staged.push({ statements, kind: 'replay-position', receiptKey: key, sourcePosition: input.sourcePosition });
        return input.result;
      },
      commitImport: async input => {
        ensureNoMutation();
        if (input.association.status === 'quarantine') {
          return transaction.recordDisposition({ identity: input.identity, receiptId: input.receiptId, processingKey: input.processingKey,
            result: { status: 'quarantined', receiptId: input.receiptId, processingKey: input.processingKey, reason: input.association.reason }, sourcePosition: input.sourcePosition });
        }
        const record = input.canonicalReadRecord;
        if (!record) throw new Error('D1 canonical write is not enabled: ImportCommitInput lacks canonicalReadRecord required by match_canonical_records and match_participations');
        const matchId = input.association.canonicalMatchId;
        if (record.matchId !== matchId || record.revision !== input.canonicalRevision) {
          throw new Error('canonical read record must match the approved match association and revision');
        }
        const associations = record.sourceAssociations.filter(item => item.sourceId === input.identity.sourceId && item.sourceRecordId === input.identity.sourceRecordId);
        const sourceAssociation = associations[0];
        if (associations.length !== 1 || !sourceAssociation || sourceAssociation.sourceRecordVersion !== input.identity.sourceRecordVersion || sourceAssociation.payloadDigest !== input.identity.payloadDigest) {
          throw new Error('canonical read record must contain the exact imported source association');
        }
        const canonicalConfirmedPeople = record.participants
          .filter(item => item.identityStatus === 'confirmed' && item.personId !== null)
          .map(item => item.personId!);
        if (new Set(canonicalConfirmedPeople).size !== canonicalConfirmedPeople.length) throw new Error('canonical read record contains duplicate confirmed participation identities');
        const confirmedPeople = [...new Set([
          ...canonicalConfirmedPeople,
          ...input.observed.participants
            .filter(item => item.identity === 'confirmed' && item.personId !== null)
            .map(item => item.personId!),
        ])];

        const key = savedReceiptKey(input.identity);
        const association = await this.database.prepare(`
          SELECT match_id FROM match_source_associations WHERE source_id = ? AND source_record_id = ?`)
          .bind(input.identity.sourceId, input.identity.sourceRecordId)
          .first<{ match_id: string }>();
        if (association && association.match_id !== matchId) {
          return transaction.recordDisposition({ identity: input.identity, receiptId: input.receiptId, processingKey: input.processingKey,
            result: { status: 'quarantined', receiptId: input.receiptId, processingKey: input.processingKey, reason: 'source-association-conflict' }, sourcePosition: input.sourcePosition });
        }
        const current = await this.database.prepare('SELECT revision, record_json FROM match_canonical_records WHERE match_id = ?')
          .bind(matchId).first<{ revision: string; record_json: string }>();
        const actualRevision = current?.revision ?? null;
        if (actualRevision !== input.association.expectedRevision) {
          return transaction.recordDisposition({ identity: input.identity, receiptId: input.receiptId, processingKey: input.processingKey,
            result: { status: 'quarantined', receiptId: input.receiptId, processingKey: input.processingKey, reason: 'revision-conflict' }, sourcePosition: input.sourcePosition });
        }
        if (current && record._conservativeObservationFallback === true
          && fallbackWouldDowngrade(decode<CanonicalMatchReadRecord>(current.record_json), record)) {
          return transaction.recordDisposition({ identity: input.identity, receiptId: input.receiptId, processingKey: input.processingKey,
            result: { status: 'quarantined', receiptId: input.receiptId, processingKey: input.processingKey, reason: 'insufficient-match-evidence' }, sourcePosition: input.sourcePosition });
        }

        const disposition = input.observed.map.status !== 'confirmed' || input.observed.playedAt.status !== 'confirmed'
          || input.observed.outcome.status !== 'confirmed' || input.observed.participants.some(person => person.identity !== 'confirmed')
          ? 'incomplete' : 'accepted';
        const result: ImportDisposition = {
          status: disposition, observationId: input.observationId, receiptId: input.receiptId,
          processingKey: input.processingKey, canonicalMatchId: matchId, canonicalRevision: input.canonicalRevision,
        };
        // These private archive fields are repository data and are stripped by Application projection.
        const persistedRecord: CanonicalMatchReadRecord = {
          ...record,
          _archive: input.archiveReference === null ? null : { reference: input.archiveReference, digest: input.archiveDigest },
        };
        const json = JSON.stringify(persistedRecord);
        const dateSortKey = canonicalMatchRecencyKey(record);
        const scopeColumns = projectCanonicalScopeColumns(record);
        const hasScopeProjection = await this.hasCanonicalScopeProjection();
        const statements: D1PreparedStatement[] = [];
        if (input.recoveryGuard) {
          const expectedSuppressionJson = JSON.stringify(input.recoveryGuard.expectedSuppressionPairs);
          // This intentionally violates the receipt disposition CHECK when any recovery
          // precondition changed. It is the first statement in the same D1 batch as the
          // canonical revision, association, participation, outbox and new receipt writes.
          statements.push(this.database.prepare(`
            INSERT INTO match_import_receipts(
              receipt_key, source_key, receipt_id, source_id, source_record_id, source_record_version,
              reliable_version, payload_digest, processing_key, disposition, result_json, source_position
            )
            SELECT '__historical_recovery_guard__', '__historical_recovery_guard__',
              '__historical_recovery_guard__', '__historical_recovery_guard__',
              '__historical_recovery_guard__', NULL, 0, '__historical_recovery_guard__',
              '__historical_recovery_guard__', 'invalid-recovery-guard', '{}', NULL
            WHERE NOT (
              EXISTS (SELECT 1 FROM community_recovery_gate WHERE gate_id = 'primary' AND state = 'open')
              AND (SELECT COUNT(*) FROM match_import_receipts
                WHERE source_id = ? AND source_record_id = ? AND payload_digest = ? AND disposition = 'quarantined') = 1
              AND NOT EXISTS (SELECT 1 FROM match_source_associations WHERE source_id = ? AND source_record_id = ?)
              AND NOT EXISTS (SELECT 1 FROM match_canonical_records WHERE match_id = ?)
              AND (SELECT COUNT(*) FROM community_roster_import_suppressions) = json_array_length(?)
              AND NOT EXISTS (
                SELECT 1 FROM community_roster_import_suppressions AS current_suppression
                WHERE NOT EXISTS (
                  SELECT 1 FROM json_each(?) AS expected_suppression
                  WHERE json_extract(expected_suppression.value, '$[0]') = current_suppression.digest_kind
                    AND json_extract(expected_suppression.value, '$[1]') = current_suppression.subject_digest
                )
              )
            )`).bind(
            input.identity.sourceId, input.identity.sourceRecordId, input.recoveryGuard.priorQuarantinedPayloadDigest,
            input.identity.sourceId, input.identity.sourceRecordId, matchId,
            expectedSuppressionJson, expectedSuppressionJson,
          ));
        }
        if (confirmedPeople.length) {
          // community_processing_restrictions is the canonical Core policy table. Keep this
          // exact-subject check in the same D1 batch as the canonical write, receipt, outbox,
          // and source position. The deliberately invalid disposition violates the table CHECK
          // only when an active all_non_essential restriction matches; D1 then rolls back the
          // entire batch. That leaves no receipt or position to make a later replay look done.
          const placeholders = confirmedPeople.map(() => '?').join(', ');
          statements.push(this.database.prepare(`
            INSERT INTO match_import_receipts(
              receipt_key, source_key, receipt_id, source_id, source_record_id, source_record_version,
              reliable_version, payload_digest, processing_key, disposition, result_json, source_position
            )
            SELECT '__processing_restriction_guard__', '__processing_restriction_guard__',
              '__processing_restriction_guard__', '__processing_restriction_guard__',
              '__processing_restriction_guard__', NULL, 0, '__processing_restriction_guard__',
              '__processing_restriction_guard__', 'processing-restricted', '{}', NULL
            WHERE EXISTS (
              SELECT 1 FROM community_processing_restrictions
              WHERE status = 'active' AND scope = 'all_non_essential'
                AND subject_ref IN (${placeholders})
            )`).bind(...confirmedPeople));
        }
        statements.push(
          this.database.prepare(`INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref)
            VALUES(?, ?, ?, ?, ?)`).bind(matchId, input.canonicalRevision, input.association.expectedRevision, json, input.association.evidenceRef),
        );
        if (actualRevision === null) {
          statements.push(hasScopeProjection
            ? this.database.prepare(`INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json, statistical_scope, historical_eligibility) VALUES(?, ?, ?, ?, ?, ?)`)
              .bind(matchId, input.canonicalRevision, dateSortKey, json, scopeColumns.statisticalScope, scopeColumns.historicalEligibility)
            : this.database.prepare(`INSERT INTO match_canonical_records(match_id, revision, date_sort_key, record_json) VALUES(?, ?, ?, ?)`)
              .bind(matchId, input.canonicalRevision, dateSortKey, json));
        } else {
          statements.push(hasScopeProjection
            ? this.database.prepare(`UPDATE match_canonical_records
              SET revision = ?, date_sort_key = ?, record_json = ?, statistical_scope = ?, historical_eligibility = ?
              WHERE match_id = ? AND revision = ?`)
              .bind(input.canonicalRevision, dateSortKey, json, scopeColumns.statisticalScope, scopeColumns.historicalEligibility, matchId, actualRevision)
            : this.database.prepare(`UPDATE match_canonical_records SET revision = ?, date_sort_key = ?, record_json = ?
              WHERE match_id = ? AND revision = ?`)
              .bind(input.canonicalRevision, dateSortKey, json, matchId, actualRevision));
          // D1 treats a zero-row UPDATE as success. Force the entire batch to fail if a concurrent
          // writer won between the preflight read and this CAS update.
          statements.push(this.database.prepare(`INSERT INTO match_read_state(view_id, revision)
            SELECT 'canonical-match-list-v1', 0 WHERE NOT EXISTS
              (SELECT 1 FROM match_canonical_records WHERE match_id = ? AND revision = ?)`)
            .bind(matchId, input.canonicalRevision));
        }
        statements.push(this.database.prepare(`INSERT INTO match_source_associations(source_id, source_record_id, match_id, source_record_version, payload_digest)
          VALUES(?, ?, ?, ?, ?) ON CONFLICT(source_id, source_record_id) DO UPDATE SET
            match_id = CASE WHEN match_source_associations.match_id = excluded.match_id THEN excluded.match_id ELSE NULL END,
            source_record_version = excluded.source_record_version, payload_digest = excluded.payload_digest`)
          .bind(input.identity.sourceId, input.identity.sourceRecordId, matchId, input.identity.sourceRecordVersion, input.identity.payloadDigest));
        statements.push(this.database.prepare('DELETE FROM match_participations WHERE match_id = ?').bind(matchId));
        for (const personId of confirmedPeople) {
          statements.push(this.database.prepare('INSERT INTO match_participations(match_id, person_id) VALUES(?, ?)').bind(matchId, personId));
        }
        statements.push(this.database.prepare(`INSERT INTO match_outbox(task_key, match_id, revision, payload_json, state)
          VALUES(?, ?, ?, ?, 'pending')`)
          .bind(`statistics-rebuild:${matchId}:${input.canonicalRevision}`, matchId, input.canonicalRevision, JSON.stringify({ matchId, revision: input.canonicalRevision })));
        statements.push(this.database.prepare(`INSERT INTO match_import_receipts(
          receipt_key, source_key, receipt_id, source_id, source_record_id, source_record_version,
          reliable_version, payload_digest, processing_key, disposition, result_json, source_position
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(key, savedSourceKey(input.identity), input.receiptId, input.identity.sourceId, input.identity.sourceRecordId,
            input.identity.sourceRecordVersion, input.identity.reliableVersion ? 1 : 0, input.identity.payloadDigest,
            input.processingKey, disposition, JSON.stringify(result), input.sourcePosition?.sequence ?? null));
        await stagePosition(statements, input.identity, result, input.sourcePosition);
        staged.push({ statements, kind: 'canonical-write', receiptKey: key, ...(input.sourcePosition ? { sourcePosition: input.sourcePosition } : {}) });
        return result;
      },
    };

    const result = await work(transaction);
    const mutation = staged[0];
    if (!mutation?.statements.length) return result;
    // D1 batch is the single atomic boundary: any constraint/trigger error rolls back every statement.
    await this.database.batch(mutation.statements);
    return result;
  }
}
