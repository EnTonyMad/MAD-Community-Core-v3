import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { sourceRecordKey } from '../../../modules/matches/src/domain.ts';

const json = value => JSON.stringify(value);
const decode = value => JSON.parse(value);

/**
 * Temporary-file SQLite contract subject for synthetic tests only. It is not a product provider,
 * migration baseline, D1 compatibility claim, or durable-service implementation.
 */
export class SqlitePersistenceTestAdapter {
  constructor(path, { busyTimeoutMs = 3000 } = {}) {
    this.path = path;
    this.db = new DatabaseSync(path);
    this.tail = Promise.resolve();
    this.failBeforeCommit = false;
    this.failAfterCommit = false;
    this.beforeCommitHook = null;
    if (!Number.isInteger(busyTimeoutMs) || busyTimeoutMs < 0 || busyTimeoutMs > 60000) throw new TypeError('busyTimeoutMs must be an integer between 0 and 60000');
    this.db.exec(`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = ${busyTimeoutMs};`);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS receipts (
        receipt_key TEXT PRIMARY KEY,
        source_key TEXT NOT NULL,
        receipt_id TEXT NOT NULL UNIQUE,
        payload_digest TEXT NOT NULL,
        disposition TEXT NOT NULL,
        processing_key TEXT NOT NULL,
        result_json TEXT NOT NULL,
        source_position INTEGER
      );
      CREATE TABLE IF NOT EXISTS import_positions (
        source_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        receipt_key TEXT NOT NULL,
        disposition TEXT NOT NULL,
        result_json TEXT NOT NULL,
        PRIMARY KEY (source_id, sequence)
      );
      CREATE INDEX IF NOT EXISTS receipts_by_source ON receipts(source_key);
      CREATE TABLE IF NOT EXISTS canonical_matches (
        match_id TEXT PRIMARY KEY,
        revision TEXT NOT NULL,
        observation_json TEXT NOT NULL,
        archive_reference TEXT,
        archive_digest TEXT,
        source_associations_json TEXT NOT NULL,
        revision_evidence_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS source_associations (
        source_id TEXT NOT NULL,
        source_record_id TEXT NOT NULL,
        match_id TEXT NOT NULL,
        PRIMARY KEY (source_id, source_record_id)
      );
      CREATE TABLE IF NOT EXISTS outbox (
        task_key TEXT PRIMARY KEY,
        match_id TEXT NOT NULL,
        revision TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending', 'delivered', 'superseded'))
      );
      CREATE TABLE IF NOT EXISTS contributions (
        match_id TEXT NOT NULL,
        person_id TEXT NOT NULL,
        revision TEXT NOT NULL,
        content_json TEXT NOT NULL,
        PRIMARY KEY (match_id, person_id)
      );
      CREATE TABLE IF NOT EXISTS handler_receipts (
        task_key TEXT NOT NULL,
        handler_id TEXT NOT NULL,
        PRIMARY KEY (task_key, handler_id)
      );
      CREATE TABLE IF NOT EXISTS suppressed_contributions (
        person_id TEXT NOT NULL,
        match_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        PRIMARY KEY (person_id, match_id)
      );
    `);
  }

  failBeforeCommitOnce() { this.failBeforeCommit = true; }
  failAfterCommitOnce() { this.failAfterCommit = true; }
  holdBeforeCommitOnce(hook) { this.beforeCommitHook = hook; }

  /** Match-statistics test seam: import commit has already established this revision. */
  setCanonicalRevision(matchId, revision) {
    if (this.db.prepare('SELECT revision FROM canonical_matches WHERE match_id = ?').get(matchId)?.revision !== revision) {
      throw new Error('statistics projection revision is not the current canonical revision');
    }
  }

  async run(work) {
    let unlock;
    const prior = this.tail;
    this.tail = new Promise(resolve => { unlock = resolve; });
    await prior;
    let began = false;
    let committed = false;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      began = true;
      const transaction = this.#transaction();
      const result = await work(transaction);
      if (this.beforeCommitHook) {
        const hook = this.beforeCommitHook;
        this.beforeCommitHook = null;
        await hook();
      }
      if (this.failBeforeCommit) {
        this.failBeforeCommit = false;
        throw new Error('synthetic interruption before commit');
      }
      this.db.exec('COMMIT');
      committed = true;
      began = false;
      if (this.failAfterCommit) {
        this.failAfterCommit = false;
        throw new Error('synthetic lost acknowledgement after commit');
      }
      return result;
    } catch (error) {
      if (began && !committed) {
        try { this.db.exec('ROLLBACK'); } catch { /* Preserve the original transaction failure. */ }
      }
      throw error;
    } finally {
      unlock();
    }
  }

  #transaction() {
    const db = this.db;
    const canonicalRow = matchId => {
      const row = db.prepare('SELECT * FROM canonical_matches WHERE match_id = ?').get(matchId);
      return row ? {
        revision: row.revision,
        observation: decode(row.observation_json),
        archiveReference: row.archive_reference,
        archiveDigest: row.archive_digest,
        sourceAssociations: decode(row.source_associations_json),
        revisionEvidence: decode(row.revision_evidence_json),
      } : null;
    };
    const recordResult = (identity, receiptId, processingKey, result, sourcePosition) => {
      const key = JSON.stringify([
        identity.sourceId, identity.sourceRecordId,
        identity.reliableVersion && identity.sourceRecordVersion !== null ? 'version' : 'digest',
        identity.reliableVersion && identity.sourceRecordVersion !== null ? identity.sourceRecordVersion : identity.payloadDigest,
      ]);
      const prior = db.prepare('SELECT receipt_id, payload_digest FROM receipts WHERE receipt_key = ?').get(key);
      if (sourcePosition) {
        const occupied = db.prepare('SELECT receipt_key FROM import_positions WHERE source_id = ? AND sequence = ?').get(sourcePosition.sourceId, sourcePosition.sequence);
        if (occupied && occupied.receipt_key !== key) throw new Error('source position already has a different receipt');
      }
      if (prior && prior.payload_digest !== identity.payloadDigest) {
        const conflict = { status: 'receipt-conflict', receiptId: prior.receipt_id, processingKey, acceptedDigest: prior.payload_digest, incomingDigest: identity.payloadDigest };
        if (sourcePosition) db.prepare(`INSERT INTO import_positions(source_id, sequence, receipt_key, disposition, result_json)
          VALUES(?, ?, ?, ?, ?) ON CONFLICT(source_id, sequence) DO NOTHING`)
          .run(sourcePosition.sourceId, sourcePosition.sequence, key, conflict.status, json(conflict));
        return conflict;
      }
      db.prepare(`INSERT INTO receipts(receipt_key, source_key, receipt_id, payload_digest, disposition, processing_key, result_json, source_position)
        VALUES(?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(receipt_key) DO UPDATE SET disposition = excluded.disposition, processing_key = excluded.processing_key, result_json = excluded.result_json,
        source_position = COALESCE(receipts.source_position, excluded.source_position)`)
        .run(key, String(sourceRecordKey(identity)), prior?.receipt_id ?? receiptId, identity.payloadDigest, result.status, String(processingKey), json(result), sourcePosition?.sequence ?? null);
      if (sourcePosition) db.prepare(`INSERT INTO import_positions(source_id, sequence, receipt_key, disposition, result_json)
        VALUES(?, ?, ?, ?, ?) ON CONFLICT(source_id, sequence) DO UPDATE SET disposition = excluded.disposition, result_json = excluded.result_json`)
        .run(sourcePosition.sourceId, sourcePosition.sequence, key, result.status, json(result));
      return result;
    };
    const replaceContributions = (matchId, expectedRevision, rows) => {
      if (canonicalRow(matchId)?.revision !== expectedRevision) return 'conflict';
      const unique = new Set();
      for (const item of rows) {
        if (item.canonicalMatchId !== matchId || item.revision !== expectedRevision || !item.personId || unique.has(item.personId)) return 'invalid';
        unique.add(item.personId);
      }
      db.prepare('DELETE FROM contributions WHERE match_id = ?').run(matchId);
      const insert = db.prepare('INSERT INTO contributions(match_id, person_id, revision, content_json) VALUES(?, ?, ?, ?)');
      for (const item of rows) {
        const suppressed = db.prepare('SELECT 1 FROM suppressed_contributions WHERE person_id = ? AND match_id = ?').get(item.personId, matchId);
        if (!suppressed) insert.run(matchId, item.personId, expectedRevision, json(item));
      }
      return 'replaced';
    };
    return {
      receiptsForRecord: async key => db.prepare('SELECT receipt_key AS key, receipt_id AS receiptId, payload_digest AS payloadDigest, disposition FROM receipts WHERE source_key = ?').all(String(key)),
      previousResult: async key => {
        const row = db.prepare('SELECT result_json FROM receipts WHERE receipt_key = ?').get(key);
        return row ? decode(row.result_json) : null;
      },
      recordDisposition: async ({ identity, receiptId, processingKey, result, sourcePosition }) => recordResult(identity, receiptId, processingKey, result, sourcePosition),
      recordReplayPosition: async ({ identity, result, sourcePosition }) => {
        const key = JSON.stringify([
          identity.sourceId, identity.sourceRecordId,
          identity.reliableVersion && identity.sourceRecordVersion !== null ? 'version' : 'digest',
          identity.reliableVersion && identity.sourceRecordVersion !== null ? identity.sourceRecordVersion : identity.payloadDigest,
        ]);
        const current = db.prepare('SELECT payload_digest FROM receipts WHERE receipt_key = ?').get(key);
        if (!current || current.payload_digest !== identity.payloadDigest) throw new Error('replay receipt no longer matches source input');
        const occupied = db.prepare('SELECT receipt_key FROM import_positions WHERE source_id = ? AND sequence = ?').get(sourcePosition.sourceId, sourcePosition.sequence);
        if (occupied && occupied.receipt_key !== key) throw new Error('source position already has a different receipt');
        db.prepare(`INSERT INTO import_positions(source_id, sequence, receipt_key, disposition, result_json)
          VALUES(?, ?, ?, 'replay', ?) ON CONFLICT(source_id, sequence) DO NOTHING`)
          .run(sourcePosition.sourceId, sourcePosition.sequence, key, json(result));
        return result;
      },
      commitImport: async input => {
        const { identity, observation: _observation, ...values } = input;
        const matchId = values.association.canonicalMatchId;
        const prior = canonicalRow(matchId);
        if ((prior?.revision ?? null) !== values.association.expectedRevision) {
          const result = { status: 'quarantined', receiptId: input.receiptId, processingKey: input.processingKey, reason: 'revision-conflict' };
          return recordResult(identity, input.receiptId, input.processingKey, result, input.sourcePosition);
        }
        const existingMatch = db.prepare('SELECT match_id FROM source_associations WHERE source_id = ? AND source_record_id = ?').get(identity.sourceId, identity.sourceRecordId);
        if (existingMatch && existingMatch.match_id !== matchId) {
          const result = { status: 'quarantined', receiptId: input.receiptId, processingKey: input.processingKey, reason: 'source-association-conflict' };
          return recordResult(identity, input.receiptId, input.processingKey, result);
        }
        const sourceAssociation = { sourceId: identity.sourceId, sourceRecordId: identity.sourceRecordId, sourceRecordVersion: identity.sourceRecordVersion, payloadDigest: identity.payloadDigest };
        const associations = prior?.sourceAssociations ?? [];
        const hasAssociation = associations.some(row => row.sourceId === identity.sourceId && row.sourceRecordId === identity.sourceRecordId);
        const canonicalRevision = values.canonicalRevision;
        const disposition = values.observed.map.status !== 'confirmed' || values.observed.playedAt.status !== 'confirmed'
          || values.observed.outcome.status !== 'confirmed'
          || values.observed.participants.some(person => person.identity !== 'confirmed') ? 'incomplete' : 'accepted';
        const result = {
          status: disposition,
          observationId: input.observationId,
          receiptId: input.receiptId,
          processingKey: input.processingKey,
          canonicalMatchId: matchId,
          canonicalRevision,
        };
        db.prepare(`INSERT INTO canonical_matches(match_id, revision, observation_json, archive_reference, archive_digest, source_associations_json, revision_evidence_json)
          VALUES(?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(match_id) DO UPDATE SET revision=excluded.revision, observation_json=excluded.observation_json,
            archive_reference=excluded.archive_reference, archive_digest=excluded.archive_digest,
            source_associations_json=excluded.source_associations_json, revision_evidence_json=excluded.revision_evidence_json`)
          .run(matchId, canonicalRevision, json(values.observed), values.archiveReference, values.archiveDigest,
            json(hasAssociation ? associations : [...associations, sourceAssociation]),
            json([...(prior?.revisionEvidence ?? []), { revision: canonicalRevision, evidenceRef: values.association.evidenceRef }]));
        db.prepare('INSERT OR IGNORE INTO source_associations(source_id, source_record_id, match_id) VALUES(?, ?, ?)')
          .run(identity.sourceId, identity.sourceRecordId, matchId);
        const taskKey = `statistics-rebuild:${matchId}:${canonicalRevision}`;
        db.prepare('INSERT OR IGNORE INTO outbox(task_key, match_id, revision, payload_json, state) VALUES(?, ?, ?, ?, \'pending\')')
          .run(taskKey, matchId, canonicalRevision, json({ matchId, revision: canonicalRevision }));
        return recordResult(identity, input.receiptId, input.processingKey, result, input.sourcePosition);
      },
      canonicalRevision: async matchId => canonicalRow(matchId)?.revision ?? null,
      contributionsForMatch: async matchId => db.prepare('SELECT content_json FROM contributions WHERE match_id = ? ORDER BY person_id').all(matchId).map(row => decode(row.content_json)),
      contributionsForPerson: async personId => db.prepare('SELECT content_json FROM contributions WHERE person_id = ? ORDER BY match_id').all(personId).map(row => decode(row.content_json)),
      replaceContributionsForMatch: async (matchId, revision, rows) => {
        const result = replaceContributions(matchId, revision, rows);
        return result === 'replaced' ? 'replaced' : 'conflict';
      },
      handlerReceiptExists: async (taskKey, handlerId) => !!db.prepare('SELECT 1 AS yes FROM handler_receipts WHERE task_key = ? AND handler_id = ?').get(taskKey, handlerId),
      recordHandlerReceipt: async (taskKey, handlerId) => { db.prepare('INSERT OR IGNORE INTO handler_receipts(task_key, handler_id) VALUES(?, ?)').run(taskKey, handlerId); },
      markOutbox: async (taskKey, state) => { db.prepare('UPDATE outbox SET state = ? WHERE task_key = ?').run(state, taskKey); },
      canonicalRow,
    };
  }

  async snapshot() {
    const receipts = this.db.prepare('SELECT receipt_key AS key, receipt_id AS receiptId, payload_digest AS payloadDigest, disposition FROM receipts ORDER BY receipt_key').all();
    const canonical = new Map(this.db.prepare('SELECT * FROM canonical_matches ORDER BY match_id').all().map(row => [row.match_id, {
      revision: row.revision,
      observation: decode(row.observation_json),
      archiveReference: row.archive_reference,
      archiveDigest: row.archive_digest,
      sourceAssociations: decode(row.source_associations_json),
      revisionEvidence: decode(row.revision_evidence_json),
    }]));
    const results = this.db.prepare('SELECT result_json FROM receipts ORDER BY receipt_key').all().map(row => decode(row.result_json));
    return { receipts, results, canonical };
  }

  async drainOutbox(handlerId, projectContributions) {
    const pending = this.db.prepare("SELECT task_key, match_id, revision FROM outbox WHERE state = 'pending' ORDER BY rowid").all();
    const outcomes = [];
    for (const task of pending) {
      try {
        const outcome = await this.run(async tx => {
          if (await tx.handlerReceiptExists(task.task_key, handlerId)) {
            await tx.markOutbox(task.task_key, 'delivered');
            return 'already-delivered';
          }
          const row = tx.canonicalRow(task.match_id);
          if (!row || row.revision !== task.revision) {
            await tx.markOutbox(task.task_key, 'superseded');
            return 'superseded';
          }
          const contributions = await projectContributions(task.match_id, row);
          const replacement = await tx.replaceContributionsForMatch(task.match_id, task.revision, contributions);
          if (replacement !== 'replaced') throw new Error(`current revision changed before consumer commit: ${replacement}`);
          await tx.recordHandlerReceipt(task.task_key, handlerId);
          await tx.markOutbox(task.task_key, 'delivered');
          return 'delivered';
        });
        outcomes.push({ taskKey: task.task_key, outcome });
      } catch (error) {
        outcomes.push({ taskKey: task.task_key, outcome: 'interrupted', error: String(error?.message ?? error) });
        break;
      }
    }
    return outcomes;
  }

  outboxState() { return this.db.prepare('SELECT task_key, match_id, revision, state FROM outbox ORDER BY rowid').all(); }
  allContributions(matchId) { return this.db.prepare('SELECT content_json FROM contributions WHERE match_id = ? ORDER BY person_id').all(matchId).map(row => decode(row.content_json)); }

  /** Synthetic DP-06 seam. Suppression survives backup/restore and filters later projection attempts. */
  async suppressContribution({ personId, matchId, reason }) {
    await this.run(async () => {
      this.db.prepare('INSERT INTO suppressed_contributions(person_id, match_id, reason) VALUES(?, ?, ?) ON CONFLICT(person_id, match_id) DO NOTHING')
        .run(personId, matchId, reason);
      this.db.prepare('DELETE FROM contributions WHERE person_id = ? AND match_id = ?').run(personId, matchId);
    });
  }

  suppressionState() {
    return this.db.prepare('SELECT person_id AS personId, match_id AS matchId, reason FROM suppressed_contributions ORDER BY person_id, match_id').all();
  }

  sourcePosition(sourceId) {
    const rows = this.db.prepare('SELECT sequence FROM import_positions WHERE source_id = ? AND disposition IN (\'accepted\', \'incomplete\', \'rejected\', \'quarantined\', \'receipt-conflict\', \'replay\') ORDER BY sequence').all(sourceId);
    let sequence = 0;
    for (const row of rows) {
      if (row.sequence !== sequence + 1) break;
      sequence = row.sequence;
    }
    return sequence;
  }

  sourcePositionRows(sourceId) { return this.db.prepare('SELECT * FROM import_positions WHERE source_id = ? ORDER BY sequence').all(sourceId).map(row => ({ ...row })); }

  manifest() {
    return {
      receipts: this.db.prepare('SELECT COUNT(*) AS count FROM receipts').get().count,
      canonical: this.db.prepare('SELECT COUNT(*) AS count FROM canonical_matches').get().count,
      outbox: this.db.prepare('SELECT COUNT(*) AS count FROM outbox').get().count,
      contributions: this.db.prepare('SELECT COUNT(*) AS count FROM contributions').get().count,
      suppressedContributions: this.db.prepare('SELECT COUNT(*) AS count FROM suppressed_contributions').get().count,
      revisions: this.db.prepare('SELECT match_id, revision FROM canonical_matches ORDER BY match_id').all(),
    };
  }

  backupTo(destination) {
    if (existsSync(destination)) throw new Error('backup destination already exists');
    this.db.prepare('VACUUM INTO ?').run(destination);
    const fileHash = createHash('sha256').update(readFileSync(destination)).digest('hex');
    const reopened = new SqlitePersistenceTestAdapter(destination);
    const manifest = reopened.manifest();
    reopened.close();
    return { sha256: fileHash, manifest };
  }

  static verifyBackup(path, expected) {
    const digest = createHash('sha256').update(readFileSync(path)).digest('hex');
    if (digest !== expected.sha256) return { status: 'invalid', reason: 'checksum-mismatch' };
    const reopened = new SqlitePersistenceTestAdapter(path);
    const integrity = reopened.db.prepare('PRAGMA integrity_check').all().map(row => row.integrity_check);
    const actual = reopened.manifest();
    reopened.close();
    if (integrity.length !== 1 || integrity[0] !== 'ok') return { status: 'invalid', reason: 'integrity-check-failed' };
    return json(actual) === json(expected.manifest)
      ? { status: 'verified', manifest: actual }
      : { status: 'invalid', reason: 'manifest-mismatch' };
  }

  close() { this.db.close(); }
}
