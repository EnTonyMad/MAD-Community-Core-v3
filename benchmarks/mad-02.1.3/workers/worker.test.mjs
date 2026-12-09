import test from "node:test";
import assert from "node:assert/strict";
import { createRepository } from "./repositories.mjs";
import { createWorker } from "./worker.mjs";

const body = JSON.stringify({ id: "synthetic-row", value: "synthetic-only" });

test("D1 uses only the supplied binding and reports D1 meta counters", async () => {
  const calls = [];
  const binding = {
    prepare(text) {
      return { bind(...args) { return { async all() {
        calls.push({ text, args });
        return { success: true, results: [{ body }], meta: { rows_read: 1, rows_written: 0 } };
      } }; } };
    },
    async batch(statements) { return statements.map(() => ({ success: true, results: [], meta: { rows_read: 0, rows_written: 1 } })); },
  };
  const repo = await createRepository("D1", { BENCHMARK_DB: binding });
  const result = await repo.get("test-series-001", "matches/synthetic-row");
  assert.deepEqual(result.rows[0], { body });
  assert.equal(result.rows_read, 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0].text, /series_id=\?/);
  assert.deepEqual(calls[0].args, ["test-series-001", "matches/synthetic-row"]);
});

test("D1 seed batching keeps the three-statement counter update within 30 statements", async () => {
  const captured = [];
  const binding = {
    prepare(text) { return { bind(...args) { return { text, args }; } }; },
    async batch(statements) {
      captured.push(...statements);
      return statements.map(() => ({ success: true, results: [], meta: { rows_read: 0, rows_written: 1 } }));
    },
  };
  const repo = await createRepository("D1", { BENCHMARK_DB: binding });
  const records = Array.from({ length: 10 }, (_, i) => ({ id: `synthetic-${i}`, _collection: "fixture" }));
  const usage = await repo.load("test-series-001", records);
  assert.equal(captured.length, 30);
  assert.equal(usage.statements, 30);
  assert.match(captured[0].text, /DO NOTHING/);
  assert.match(captured[1].text, /mad213_record_counts.*changes\(\)/);
  assert.match(captured[2].text, /UPDATE mad213_records/);
  await assert.rejects(() => repo.load("test-series-001", [...records, { id: "too-many", _collection: "fixture" }]), /limited to 10 rows/);
  assert.equal(captured.length, 30);
});

test("series claim binds repetition/manifest and only a newly inserted lock claims it", async () => {
  const statements = [];
  const binding = { prepare(text) { return { bind(...args) { return { async all() {
    statements.push({ text, args });
    return { success: true, results: [{ series_id: "test-series-001" }], meta: { rows_read: 0, rows_written: 1 } };
  } }; } }; }, batch: async () => [] };
  const repo = await createRepository("D1", { BENCHMARK_DB: binding });
  const result = await repo.claimSeries("test-series-001", "b".repeat(64), 2, "2026-12-09T00:00:00Z");
  assert.equal(result.claimed, true);
  assert.match(statements[0].text, /mad213_series_locks/);
  assert.deepEqual(statements[0].args, ["test-series-001", "b".repeat(64), 2, "2026-12-09T00:00:00Z"]);
});

test("Turso uses the Web SDK URL/token and a write batch", async () => {
  const captured = { config: null, executed: [], batches: [] };
  const repo = await createRepository("TURSO", {
    TURSO_DATABASE_URL: "libsql://synthetic.invalid", TURSO_AUTH_TOKEN: "synthetic-test-token-only",
  }, { createLibsqlClient(config) {
    captured.config = config;
    return { async execute(statement) { captured.executed.push(statement); return { rows: [], rowsAffected: 1 }; },
      async batch(statements, mode) { captured.batches.push({ statements, mode }); return statements.map(() => ({ rows: [], rowsAffected: 1 })); },
      close() {},
    };
  } });
  const result = await repo.load("test-series-001", [{ id: "synthetic-row", _collection: "matches" }]);
  assert.deepEqual(captured.config, { url: "libsql://synthetic.invalid", authToken: "synthetic-test-token-only" });
  assert.equal(captured.batches[0].mode, "write");
  assert.equal(captured.batches[0].statements.length, 3);
  assert.equal(result.rows_written, 3);
  assert.equal(captured.batches[0].statements[0].args[0], "test-series-001");
});

test("Neon uses the documented HTTP query and non-interactive transaction APIs", async () => {
  const captured = { url: null, queries: [], tx: [] };
  const sql = {
    async query(text, args) { captured.queries.push({ text, args }); return [{ body }]; },
    async transaction(build) {
      const statements = build({ query: (text, args) => ({ text, args }) });
      captured.tx = statements;
      return statements.map(() => []);
    },
  };
  const repo = await createRepository("NEON", { NEON_DATABASE_URL: "postgres://synthetic.invalid/db" }, {
    neon(url) { captured.url = url; return sql; },
  });
  const found = await repo.get("test-series-001", "matches/synthetic-row");
  const loaded = await repo.load("test-series-001", [{ id: "synthetic-row", _collection: "matches" }]);
  assert.equal(captured.url, "postgres://synthetic.invalid/db");
  assert.equal(captured.queries[0].args[0], "test-series-001");
  assert.equal(captured.queries[0].args[1], "matches/synthetic-row");
  assert.equal(found.rows[0].body, body);
  assert.equal(captured.tx.length, 1);
  assert.match(captured.tx[0].text, /\$1/);
  assert.match(captured.tx[0].text, /mad213_record_counts/);
  assert.match(captured.tx[0].text, /WHERE true ON CONFLICT/);
  assert.equal(loaded.rows_read, null);
  assert.equal(loaded.rows_written, null);
});

test("aggregate reads the indexed per-series counter instead of scanning the canonical rows", async () => {
  let query = "";
  const binding = { prepare(text) { query = text; return { bind() { return { async all() {
    return { success: true, results: [{ n: 3965 }], meta: { rows_read: 1, rows_written: 0 } };
  } }; } }; }, batch: async () => [] };
  const repo = await createRepository("D1", { BENCHMARK_DB: binding });
  const result = await repo.aggregate("test-series-001");
  assert.equal(result.value, 3965);
  assert.match(query, /mad213_record_counts/);
  assert.doesNotMatch(query, /mad213_records/);
});

test("Worker fails closed before touching a provider when disabled or unauthorized", async () => {
  let bindingTouches = 0;
  const worker = createWorker({ createLibsqlClient() { throw new Error("must not initialize"); } });
  const request = (token) => new Request("https://worker.invalid/mad213/p", {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ baseline: "ca8959c112b356a60b83f644268b470789654e09", scenario: "P", scale: "S",
      repetition: 1, series_id: "test-series-001", manifest_sha256: "a".repeat(64), operation: "get",
      payload: { key: "matches/synthetic-row" } }),
  });
  const env = { MAD213_PROVIDER: "D1", MAD213_BENCHMARK_TOKEN: "synthetic-token-value-only",
    MAD213_ALLOWED_SERIES_IDS: "test-series-001",
    BENCHMARK_DB: { prepare() { bindingTouches++; throw new Error("must not touch binding"); } } };
  const disabled = await worker.fetch(request("synthetic-token-value-only"), env);
  assert.equal(disabled.status, 503);
  assert.equal(bindingTouches, 0);
  const unauthorized = await worker.fetch(request("wrong-synthetic-token"), { ...env, MAD213_CLOUD_MEASUREMENT_ENABLED: "1" });
  assert.equal(unauthorized.status, 401);
  assert.equal(bindingTouches, 0);
});

test("Worker rejects an unconfigured provider before adapter initialization", async () => {
  const worker = createWorker();
  const response = await worker.fetch(new Request("https://worker.invalid/mad213/p", { method: "POST",
    headers: { authorization: "Bearer synthetic-token-value-only" }, body: "{}" }), {
    MAD213_CLOUD_MEASUREMENT_ENABLED: "1", MAD213_BENCHMARK_TOKEN: "synthetic-token-value-only", MAD213_PROVIDER: "" });
  assert.equal(response.status, 503);
});

test("Worker rejects a non-allowlisted series before provider initialization", async () => {
  let touches = 0;
  const worker = createWorker();
  const response = await worker.fetch(new Request("https://worker.invalid/mad213/p", { method: "POST",
    headers: { authorization: "Bearer synthetic-token-value-only" }, body: JSON.stringify({
      baseline: "ca8959c112b356a60b83f644268b470789654e09", scenario: "P", scale: "S", repetition: 1,
      series_id: "not-allowlisted", manifest_sha256: "a".repeat(64), operation: "get", payload: { key: "synthetic" },
    }) }), { MAD213_CLOUD_MEASUREMENT_ENABLED: "1", MAD213_BENCHMARK_TOKEN: "synthetic-token-value-only",
    MAD213_ALLOWED_SERIES_IDS: "test-series-001", MAD213_PROVIDER: "D1",
    BENCHMARK_DB: { prepare() { touches++; } } });
  assert.equal(response.status, 403);
  assert.equal(touches, 0);
});
