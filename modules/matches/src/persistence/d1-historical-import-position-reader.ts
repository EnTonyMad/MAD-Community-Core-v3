type SourcePositionRow = { sequence: number };

/** Owner-side read port for the exact contiguous terminal prefix stored by the D1 import boundary. */
export class D1HistoricalImportPositionReader {
  private readonly database: D1Database;

  constructor(database: D1Database) {
    this.database = database;
  }

  async readContiguousPosition(sourceId: string): Promise<number> {
    if (!sourceId) throw new TypeError('sourceId is required');
    const row = await this.database.prepare(`
      WITH RECURSIVE contiguous(sequence) AS (
        SELECT 0
        UNION ALL
        SELECT contiguous.sequence + 1
        FROM contiguous
        WHERE EXISTS (
          SELECT 1
          FROM match_source_positions
          WHERE source_id = ?
            AND sequence = contiguous.sequence + 1
            AND disposition IN ('accepted', 'incomplete', 'rejected', 'quarantined', 'receipt-conflict', 'replay')
        )
      )
      SELECT MAX(sequence) AS sequence FROM contiguous`)
      .bind(sourceId)
      .first<SourcePositionRow>();

    const sequence = row?.sequence ?? 0;
    if (!Number.isSafeInteger(sequence) || sequence < 0) throw new TypeError('invalid contiguous source position');
    return sequence;
  }
}
