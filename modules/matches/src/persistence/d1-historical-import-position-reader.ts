type SourcePositionRow = { sequence: number; disposition: string };

const terminalDispositions = new Set([
  'accepted', 'incomplete', 'rejected', 'quarantined', 'receipt-conflict', 'replay',
]);

/** Owner-side read port for the exact contiguous terminal prefix stored by the D1 import boundary. */
export class D1HistoricalImportPositionReader {
  private readonly database: D1Database;

  constructor(database: D1Database) {
    this.database = database;
  }

  async readContiguousPosition(sourceId: string): Promise<number> {
    if (!sourceId) throw new TypeError('sourceId is required');
    const statement = this.database.prepare(`
      SELECT sequence, disposition
      FROM match_source_positions
      WHERE source_id = ? AND sequence = ?`);

    let contiguous = 0;
    while (true) {
      const row = await statement.bind(sourceId, contiguous + 1).first<SourcePositionRow>();
      if (!row || !Number.isSafeInteger(row.sequence) || row.sequence !== contiguous + 1 || !terminalDispositions.has(row.disposition)) break;
      contiguous = row.sequence;
    }
    return contiguous;
  }
}
