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

test("screen route binds an L-profile request to the exact primary D1 resource before repository work", async () => {
  const calls = [];
  const binding = {
    prepare(text) { return { bind(...args) { return { async all() {
      calls.push({ text, args });
      return { success: true, results: [{ series_id: args[0] }], meta: { rows_read: 0, rows_written: 1 } };
    } }; } }; },
    async batch(statements) { calls.push({ batch: statements.length }); return statements.map(() => ({
      success: true, results: [], meta: { rows_read: 0, rows_written: 1 },
    })); },
  };
  const worker = createWorker();
  const env = { MAD213_CLOUD_MEASUREMENT_ENABLED: "1", MAD213_CLOUD_SCREEN_ENABLED: "1",
    MAD213_BENCHMARK_TOKEN: "synthetic-token-value-only", MAD213_PROVIDER: "D1",
    MAD213_ALLOWED_SERIES_IDS: "L-screen-load-001", MAD213_PRIMARY_RESOURCE_ID: "test-primary-001",
    MAD213_RESTORE_RESOURCE_ID: "test-restore-001", BENCHMARK_DB: binding };
  const request = (resourceId) => new Request("https://worker.invalid/mad213/screen", { method: "POST",
    headers: { authorization: "Bearer synthetic-token-value-only", "content-type": "application/json" },
    body: JSON.stringify({ baseline: "ca8959c112b356a60b83f644268b470789654e09",
      scenario: "load_l", scale: "L", repetition: 1, series_id: "L-screen-load-001",
      manifest_sha256: "a".repeat(64), resource_id: resourceId, target: "primary", operation: "claim_series",
      claimed_at_utc: "2026-12-09T00:00:00Z", payload: {} }) });
  const accepted = await worker.fetch(request("test-primary-001"), env);
  assert.equal(accepted.status, 200);
  const payload = await accepted.json();
  assert.equal(payload.provider, "D1");
  assert.equal(payload.resource_id, "test-primary-001");
  assert.equal(payload.result, true);
  assert.equal(calls.length, 1);

  const mismatch = await worker.fetch(request("wrong-resource"), env);
  assert.equal(mismatch.status, 403);
  assert.deepEqual(await mismatch.json(), { error: "resource binding identity mismatch" });
  assert.equal(calls.length, 1, "misbound resource must fail before repository access");
});

test("screen recovery refuses a missing or aliased restore resource before provider access", async () => {
  let touches = 0;
  const worker = createWorker();
  const env = { MAD213_CLOUD_MEASUREMENT_ENABLED: "1", MAD213_CLOUD_SCREEN_ENABLED: "1",
    MAD213_BENCHMARK_TOKEN: "synthetic-token-value-only", MAD213_PROVIDER: "D1",
    MAD213_ALLOWED_SERIES_IDS: "L-screen-recovery-001", MAD213_PRIMARY_RESOURCE_ID: "same-resource",
    MAD213_RESTORE_RESOURCE_ID: "same-resource",
    BENCHMARK_DB: { prepare() { touches++; throw new Error("must not touch"); }, batch() { touches++; } } };
  const response = await worker.fetch(new Request("https://worker.invalid/mad213/screen", { method: "POST",
    headers: { authorization: "Bearer synthetic-token-value-only", "content-type": "application/json" },
    body: JSON.stringify({ baseline: "ca8959c112b356a60b83f644268b470789654e09",
      scenario: "recovery", scale: "L", repetition: 1, series_id: "L-screen-recovery-001",
      manifest_sha256: "b".repeat(64), resource_id: "same-resource", target: "primary",
      operation: "claim_series", claimed_at_utc: "2026-12-09T00:00:00Z", payload: {} }) }), env);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "independent restore resource unavailable" });
  assert.equal(touches, 0);
});

test("screen recovery restore_records reaches only the separately bound restore D1 resource", async () => {
  const touched = { primary: 0, restore: 0 };
  const sql = { primary: [], restore: [] };
  const binding = (name) => ({
    prepare(text) { return { bind(...args) { return { text, args }; } }; },
    async batch(statements) {
      touched[name] += statements.length;
      sql[name].push(...statements.map(statement => statement.text));
      return statements.map(() => ({ success: true, results: [], meta: { rows_read: 0, rows_written: 1 } }));
    },
  });
  const worker = createWorker();
  const env = { MAD213_CLOUD_MEASUREMENT_ENABLED: "1", MAD213_CLOUD_SCREEN_ENABLED: "1",
    MAD213_BENCHMARK_TOKEN: "synthetic-token-value-only", MAD213_PROVIDER: "D1",
    MAD213_ALLOWED_SERIES_IDS: "L-screen-recovery-002", MAD213_PRIMARY_RESOURCE_ID: "primary-id",
    MAD213_RESTORE_RESOURCE_ID: "restore-id", BENCHMARK_DB: binding("primary"),
    BENCHMARK_RESTORE_DB: binding("restore") };
  const response = await worker.fetch(new Request("https://worker.invalid/mad213/screen", { method: "POST",
    headers: { authorization: "Bearer synthetic-token-value-only", "content-type": "application/json" },
    body: JSON.stringify({ baseline: "ca8959c112b356a60b83f644268b470789654e09",
      scenario: "recovery", scale: "L", repetition: 1, series_id: "L-screen-recovery-002",
      manifest_sha256: "c".repeat(64), resource_id: "restore-id", target: "restore",
      operation: "restore_records", payload: { records: [{ id: "synthetic-record-001",
        body: { id: "synthetic-record-001", _collection: "synthetic" } }] } }) }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).resource_id, "restore-id");
  assert.deepEqual(touched, { primary: 0, restore: 3 });
  assert.ok(sql.restore.some(text => text.includes("mad213_record_counts")),
    "restored canonical rows must also restore the aggregate counter in the same batch");
});

test("screen route reaches the injected Turso libSQL transport and reports unavailable row telemetry", async () => {
  const calls = [];
  const worker = createWorker({ createLibsqlClient() { return {
    async execute(query) { calls.push(query); return { rows: [{ series_id: "L-screen-turso-001" }], rowsAffected: 1 }; },
    async batch() { throw new Error("unexpected synthetic operation"); }, close() {},
  }; } });
  const env = { MAD213_CLOUD_MEASUREMENT_ENABLED: "1", MAD213_CLOUD_SCREEN_ENABLED: "1",
    MAD213_BENCHMARK_TOKEN: "synthetic-token-value-only", MAD213_PROVIDER: "TURSO",
    MAD213_ALLOWED_SERIES_IDS: "L-screen-turso-001", MAD213_PRIMARY_RESOURCE_ID: "turso-resource-001",
    TURSO_DATABASE_URL: "libsql://synthetic.invalid", TURSO_AUTH_TOKEN: "synthetic-token" };
  const response = await worker.fetch(new Request("https://worker.invalid/mad213/screen", { method: "POST",
    headers: { authorization: "Bearer synthetic-token-value-only", "content-type": "application/json" },
    body: JSON.stringify({ baseline: "ca8959c112b356a60b83f644268b470789654e09",
      scenario: "load_l", scale: "L", repetition: 1, series_id: "L-screen-turso-001",
      manifest_sha256: "d".repeat(64), resource_id: "turso-resource-001", target: "primary",
      operation: "claim_series", claimed_at_utc: "2026-12-09T00:00:00Z", payload: {} }) }), env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.provider, "TURSO");
  assert.equal(result.usage.rows_read, null);
  assert.equal(result.usage.rows_written, 1);
  assert.equal(calls.length, 1);
});

test("screen route reaches the injected Neon HTTP transport and reports unavailable row telemetry", async () => {
  const calls = [];
  const worker = createWorker({ neon(url) { assert.equal(url, "postgres://synthetic.invalid/db"); return {
    async query(text, args) { calls.push({ text, args }); return [{ series_id: "L-screen-neon-001" }]; },
    async transaction() { throw new Error("unexpected synthetic operation"); },
  }; } });
  const env = { MAD213_CLOUD_MEASUREMENT_ENABLED: "1", MAD213_CLOUD_SCREEN_ENABLED: "1",
    MAD213_BENCHMARK_TOKEN: "synthetic-token-value-only", MAD213_PROVIDER: "NEON",
    MAD213_ALLOWED_SERIES_IDS: "L-screen-neon-001", MAD213_PRIMARY_RESOURCE_ID: "neon-resource-001",
    NEON_DATABASE_URL: "postgres://synthetic.invalid/db" };
  const response = await worker.fetch(new Request("https://worker.invalid/mad213/screen", { method: "POST",
    headers: { authorization: "Bearer synthetic-token-value-only", "content-type": "application/json" },
    body: JSON.stringify({ baseline: "ca8959c112b356a60b83f644268b470789654e09",
      scenario: "load_l", scale: "L", repetition: 1, series_id: "L-screen-neon-001",
      manifest_sha256: "e".repeat(64), resource_id: "neon-resource-001", target: "primary",
      operation: "claim_series", claimed_at_utc: "2026-12-09T00:00:00Z", payload: {} }) }), env);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.provider, "NEON");
  assert.equal(result.usage.rows_read, null);
  assert.equal(result.usage.rows_written, null);
  assert.equal(calls.length, 1);
});

test("Turso D2 delivery uses one atomic write batch for insert, duplicate, and quarantine", async () => {
  let stored;
  const batches = [];
  const repo = await createRepository("TURSO", { TURSO_DATABASE_URL: "libsql://synthetic.invalid",
    TURSO_AUTH_TOKEN: "synthetic-token" }, { createLibsqlClient() { return {
      async execute() { throw new Error("deliver must use its atomic batch"); },
      async batch(statements, mode) {
        batches.push({ statements, mode });
        const args = statements[0].args;
        const [, id, encoded] = args;
        const inserted = stored === undefined;
        if (inserted) stored = encoded;
        const conflict = stored !== encoded;
        return [
          { rows: inserted ? [{ record_id: id }] : [], rowsAffected: inserted ? 1 : 0 },
          { rows: [], rowsAffected: 0 },
          { rows: conflict ? [{ conflict_id: id }] : [], rowsAffected: conflict ? 1 : 0 },
          { rows: [{ body: stored }], rowsAffected: 0 },
        ];
      }, close() {},
    }; } });
  const first = { id: "evt-1", _collection: "events", payload: "alpha" };
  const changed = { ...first, payload: "changed" };
  assert.equal((await repo.deliver("series-1", "events/evt-1", first)).status, "inserted");
  assert.equal((await repo.deliver("series-1", "events/evt-1", first)).status, "duplicate");
  assert.equal((await repo.deliver("series-1", "events/evt-1", changed)).status, "conflict");
  assert.equal(batches.length, 3);
  assert.ok(batches.every(batch => batch.mode === "write" && batch.statements.length === 4));
  assert.match(batches[0].statements[2].sql, /body<>\?/);
});

test("Neon D2 delivery uses one SQL transaction for insert, duplicate, and quarantine", async () => {
  let stored;
  const transactions = [];
  const repo = await createRepository("NEON", { NEON_DATABASE_URL: "postgres://synthetic.invalid/db" }, {
    neon() { return {
      async query() { throw new Error("deliver must use its transaction"); },
      async transaction(build) {
        const statements = build({ query: (text, args) => ({ text, args }) });
        transactions.push(statements);
        const first = statements[0].args;
        const inserted = stored === undefined;
        if (inserted) stored = first[2];
        const conflict = stored !== first[2];
        return [
          [{ inserted }],
          conflict ? [{ conflict_id: first[1] }] : [],
          [{ body: stored }],
        ];
      },
    }; },
  });
  const first = { id: "evt-2", _collection: "events", payload: "alpha" };
  const changed = { ...first, payload: "changed" };
  assert.equal((await repo.deliver("series-2", "events/evt-2", first)).status, "inserted");
  assert.equal((await repo.deliver("series-2", "events/evt-2", first)).status, "duplicate");
  assert.equal((await repo.deliver("series-2", "events/evt-2", changed)).status, "conflict");
  assert.equal(transactions.length, 3);
  assert.ok(transactions.every(statements => statements.length === 3));
  assert.match(transactions[0][0].text, /WITH inserted AS/);
  assert.match(transactions[0][1].text, /body<>\$6/);
});
