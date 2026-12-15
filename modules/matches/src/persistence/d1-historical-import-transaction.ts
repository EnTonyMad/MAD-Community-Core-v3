import {
  receiptKey,
  sourceRecordKey,
  type ExistingReceipt,
  type ProcessingKey,
  type SourceReceiptIdentity,
} from '../domain.ts';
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
  kind: 'disposition' | 'replay-position';
  receiptKey: string;
  sourcePosition?: { sourceId: string; sequence: number };
};

const decode = <T>(value: string): T => JSON.parse(value) as T;
const savedReceiptKey = (identity: SourceReceiptIdentity): string => String(receiptKey(identity));
const savedSourceKey = (identity: SourceReceiptIdentity): string => String(sourceRecordKey(identity));

/**
 * D1 implementation of the existing historical-import transaction port.
 * Terminal dispositions and replay positions are one batch; canonical commit fails closed until
 * Application supplies its canonical read record as part of the import contract.
 */
export class D1HistoricalImportTransactionBoundary implements HistoricalImportTransactionBoundaryPort {
  private readonly database: D1Database;

  constructor(database: D1Database) {
    this.database = database;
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
      commitImport: async (_input: ImportCommitInput & { receiptId: string; observationId: string; processingKey: ProcessingKey }) => {
        throw new Error('D1 canonical import is not enabled: ImportCommitInput lacks canonicalReadRecord required by match_canonical_records and match_participations');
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
