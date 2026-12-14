// Ingestion retains ownership of admission, digest and receipts (Walking Skeleton T1).
export interface CollectorSource<T> {
  id: string;
  readAfter(cursor: string | null): Promise<readonly { cursor: string; input: T }[]>;
}

export interface IngestionPort<T> {
  allowed(sourceId: string): Promise<boolean>;
  checkpoint(sourceId: string): Promise<string | null>;
  // Resolve or replay the same receipt and commit its disposition with the checkpoint.
  submit(sourceId: string, previous: string | null, next: string, input: T):
    Promise<"recorded" | "unknown">;
}

export type SourceRun = { sourceId: string; status: "complete" | "blocked" | "pending" };

/** One explicit run. A source failure cannot advance its cursor or stop another source. */
export async function runCollector<T>(
  sources: readonly CollectorSource<T>[],
  ingestion: IngestionPort<T>,
): Promise<SourceRun[]> {
  if (new Set(sources.map(source => source.id)).size !== sources.length) {
    throw new Error("Collector sources must have distinct IDs");
  }
  const results: SourceRun[] = [];
  for (const source of sources) {
    let status: SourceRun["status"];
    try {
      status = await runSource(source, ingestion);
    } catch {
      status = "pending";
    }
    results.push({ sourceId: source.id, status });
  }
  return results;
}

async function runSource<T>(
  source: CollectorSource<T>,
  ingestion: IngestionPort<T>,
): Promise<SourceRun["status"]> {
  if (!await ingestion.allowed(source.id)) return "blocked";
  let cursor = await ingestion.checkpoint(source.id);
  const seen = new Set([cursor]);
  for (const record of await source.readAfter(cursor)) {
    if (seen.has(record.cursor)) return "pending";
    if (!await ingestion.allowed(source.id)) return "blocked";
    if (await ingestion.submit(source.id, cursor, record.cursor, record.input) !== "recorded") {
      return "pending";
    }
    seen.add(record.cursor);
    cursor = record.cursor;
  }
  return "complete";
}
