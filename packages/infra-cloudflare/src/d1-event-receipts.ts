import type { EventReceiptStore } from "../../kernel/src/events.js";

export interface D1DatabaseLike {
  prepare(query: string): { bind(...values: unknown[]): { first<T>(): Promise<T | null>; run(): Promise<unknown> } };
}

export class D1EventReceiptStore implements EventReceiptStore {
  private readonly db: D1DatabaseLike;
  constructor(db: D1DatabaseLike) { this.db = db; }
  async has(eventId: string, handlerId: string): Promise<boolean> {
    const row = await this.db.prepare("SELECT 1 AS found FROM event_receipts WHERE event_id = ? AND handler_id = ?")
      .bind(eventId, handlerId).first<{ found: number }>();
    return row !== null;
  }
  async record(eventId: string, handlerId: string): Promise<void> {
    await this.db.prepare("INSERT INTO event_receipts (event_id, handler_id, payload_checksum, completed_at) VALUES (?, ?, '', CURRENT_TIMESTAMP) ON CONFLICT(event_id, handler_id) DO NOTHING")
      .bind(eventId, handlerId).run();
  }
}
