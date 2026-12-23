const PROVIDERS = new Set(["D1", "TURSO", "NEON"]);
const MAX_STATEMENTS_PER_INVOCATION = 30;

function requireValue(value, name) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is required`);
  return value;
}

function placeholders(provider, count) {
  return Array.from({ length: count }, (_, i) => provider === "NEON" ? `$${i + 1}` : "?");
}

function normalizeD1(result) {
  if (result?.success === false) throw new Error("D1 statement failed");
  return {
    rows: Array.isArray(result?.results) ? result.results : [],
    rowsRead: Number.isFinite(result?.meta?.rows_read) ? result.meta.rows_read : null,
    rowsWritten: Number.isFinite(result?.meta?.rows_written) ? result.meta.rows_written : null,
  };
}

function normalizeLibsql(result) {
  // The libSQL ResultSet contract exposes rowsAffected, not rowsRead or billed reads.
  return { rows: result?.rows ?? [], rowsRead: null,
    rowsWritten: Number.isFinite(result?.rowsAffected) ? result.rowsAffected : null };
}

function normalizeNeon(rows) {
  // Neon/Postgres query rows and rowCount are result cardinality, not physical rows scanned/read.
  return { rows: Array.isArray(rows) ? rows : [], rowsRead: null, rowsWritten: null };
}

export async function createRepository(provider, env, injected = {}) {
  if (!PROVIDERS.has(provider)) throw new Error("unsupported benchmark provider");
  if (provider === "D1") {
    const binding = env.BENCHMARK_DB;
    if (!binding || typeof binding.prepare !== "function" || typeof binding.batch !== "function") {
      throw new Error("D1 binding unavailable");
    }
    return new SqlRepository(provider, {
      query: async (text, args) => normalizeD1(await binding.prepare(text).bind(...args).all()),
      batch: async (statements) => (await binding.batch(statements.map(({ text, args }) =>
        binding.prepare(text).bind(...args)))).map(normalizeD1),
    });
  }
  if (provider === "TURSO") {
    const url = requireValue(env.TURSO_DATABASE_URL, "TURSO_DATABASE_URL");
    const authToken = requireValue(env.TURSO_AUTH_TOKEN, "TURSO_AUTH_TOKEN");
    const createClient = injected.createLibsqlClient ?? (await import("@libsql/client/web")).createClient;
    const client = createClient({ url, authToken });
    return new SqlRepository(provider, {
      query: async (text, args) => normalizeLibsql(await client.execute({ sql: text, args })),
      batch: async (statements) => (await client.batch(statements.map(({ text, args }) => ({ sql: text, args })), "write")).map(normalizeLibsql),
      close: () => client.close(),
    });
  }

  const connectionString = requireValue(env.NEON_DATABASE_URL, "NEON_DATABASE_URL");
  const neon = injected.neon ?? (await import("@neondatabase/serverless")).neon;
  const sql = neon(connectionString);
  return new SqlRepository(provider, {
    query: async (text, args) => normalizeNeon(await sql.query(text, args)),
    batch: async (statements) => (await sql.transaction(tx =>
      statements.map(({ text, args }) => tx.query(text, args)))).map(normalizeNeon),
  });
}

class SqlRepository {
  constructor(provider, executor) {
    this.provider = provider;
    this.executor = executor;
  }

  insert(table, idColumn, seriesId, id, body) {
    const p = placeholders(this.provider, 3);
    const conflict = this.provider === "NEON"
      ? `ON CONFLICT (series_id, ${idColumn}) DO UPDATE SET body = EXCLUDED.body`
      : `ON CONFLICT(series_id, ${idColumn}) DO UPDATE SET body=excluded.body`;
    const returning = ` RETURNING ${idColumn} AS item_id`;
    return { text: `INSERT INTO ${table}(series_id, ${idColumn}, body) VALUES (${p.join(", ")}) ${conflict}${returning}`,
      args: [seriesId, id, JSON.stringify(body)] };
  }

  async execute(statement) {
    const result = await this.executor.query(statement.text, statement.args);
    return this.usage(result);
  }

  async claimSeries(seriesId, manifestSha256, repetition, claimedAtUtc) {
    const p = placeholders(this.provider, 4);
    const result = await this.execute({
      text: `INSERT INTO mad213_series_locks(series_id,manifest_sha256,repetition,claimed_at_utc) VALUES (${p.join(",")}) ON CONFLICT(series_id) DO NOTHING RETURNING series_id`,
      args: [seriesId, manifestSha256, repetition, claimedAtUtc],
    });
    return { ...result, claimed: result.rows.length === 1 };
  }

  usage(result) {
    return { rows: result.rows, statements: 1, rows_read: result.rowsRead,
      rows_written: result.rowsWritten };
  }

  async batch(statements) {
    if (!Array.isArray(statements) || statements.length === 0 || statements.length > MAX_STATEMENTS_PER_INVOCATION) {
      throw new Error(`batch must contain 1..${MAX_STATEMENTS_PER_INVOCATION} statements`);
    }
    const results = await this.executor.batch(statements);
    return { rows: results.flatMap(result => result.rows), statements: statements.length,
      rows_read: results.some(result => result.rowsRead === null) ? null : results.reduce((n, r) => n + r.rowsRead, 0),
      rows_written: results.some(result => result.rowsWritten === null) ? null : results.reduce((n, r) => n + r.rowsWritten, 0) };
  }

  async load(seriesId, records) {
    const maxRows = this.provider === "NEON" ? MAX_STATEMENTS_PER_INVOCATION : Math.floor(MAX_STATEMENTS_PER_INVOCATION / 3);
    if (!Array.isArray(records) || records.length > maxRows) {
      throw new Error(`load is limited to ${maxRows} rows per Worker invocation`);
    }
    if (this.provider === "NEON") {
      return this.batch(records.map(record => {
        const [s, id, body] = placeholders(this.provider, 3);
        return { text: `WITH inserted AS (INSERT INTO mad213_records(series_id, record_id, body) VALUES (${s}, ${id}, ${body}) ON CONFLICT (series_id, record_id) DO NOTHING RETURNING 1) INSERT INTO mad213_record_counts(series_id, record_count) SELECT ${s}, count(*) FROM inserted WHERE true ON CONFLICT (series_id) DO UPDATE SET record_count=mad213_record_counts.record_count+EXCLUDED.record_count`,
          args: [seriesId, `${record._collection}/${record.id}`, JSON.stringify(record)] };
      }));
    }
    const statements = records.flatMap(record => {
      const id = `${record._collection}/${record.id}`;
      return [
        { text: "INSERT INTO mad213_records(series_id,record_id,body) VALUES (?,?,?) ON CONFLICT(series_id,record_id) DO NOTHING", args: [seriesId, id, JSON.stringify(record)] },
        { text: "INSERT INTO mad213_record_counts(series_id,record_count) VALUES (?,changes()) ON CONFLICT(series_id) DO UPDATE SET record_count=mad213_record_counts.record_count+changes()", args: [seriesId] },
        { text: "UPDATE mad213_records SET body=? WHERE series_id=? AND record_id=?", args: [JSON.stringify(record), seriesId, id] },
      ];
    });
    return this.batch(statements);
  }

  async put(seriesId, recordId, body) {
    if (this.provider === "NEON") {
      const [s, id, value] = placeholders(this.provider, 3);
      return this.execute({ text: `WITH inserted AS (INSERT INTO mad213_records(series_id,record_id,body) VALUES (${s},${id},${value}) ON CONFLICT (series_id,record_id) DO NOTHING RETURNING 1), updated AS (UPDATE mad213_records SET body=${value} WHERE series_id=${s} AND record_id=${id} AND NOT EXISTS (SELECT 1 FROM inserted) RETURNING 1) INSERT INTO mad213_record_counts(series_id,record_count) SELECT ${s},count(*) FROM inserted WHERE true ON CONFLICT (series_id) DO UPDATE SET record_count=mad213_record_counts.record_count+EXCLUDED.record_count`,
        args: [seriesId, recordId, JSON.stringify(body)] });
    }
    return this.batch([
      { text: "INSERT INTO mad213_records(series_id,record_id,body) VALUES (?,?,?) ON CONFLICT(series_id,record_id) DO NOTHING", args: [seriesId, recordId, JSON.stringify(body)] },
      { text: "INSERT INTO mad213_record_counts(series_id,record_count) VALUES (?,changes()) ON CONFLICT(series_id) DO UPDATE SET record_count=mad213_record_counts.record_count+changes()", args: [seriesId] },
      { text: "UPDATE mad213_records SET body=? WHERE series_id=? AND record_id=?", args: [JSON.stringify(body), seriesId, recordId] },
    ]);
  }

  async deliver(seriesId, recordId, body) {
    // The provider batch is atomic for D1 batch(), libSQL write batch(), and
    // Neon transaction(). Competing deliveries serialize on the unique key.
    const encoded = JSON.stringify(body);
    let statements;
    if (this.provider === "NEON") {
      const p = placeholders(this.provider, 6);
      statements = [
        { text: `WITH inserted AS (INSERT INTO mad213_records(series_id,record_id,body) VALUES (${p[0]},${p[1]},${p[2]}) ON CONFLICT (series_id,record_id) DO NOTHING RETURNING 1), counted AS (INSERT INTO mad213_record_counts(series_id,record_count) SELECT ${p[3]},count(*) FROM inserted WHERE true ON CONFLICT (series_id) DO UPDATE SET record_count=mad213_record_counts.record_count+EXCLUDED.record_count RETURNING 1) SELECT EXISTS(SELECT 1 FROM inserted) AS inserted`,
          args: [seriesId, recordId, encoded, seriesId] },
        { text: `INSERT INTO mad213_conflicts(series_id,conflict_id,body) SELECT ${p[0]},${p[1]},${p[2]} WHERE EXISTS (SELECT 1 FROM mad213_records WHERE series_id=${p[3]} AND record_id=${p[4]} AND body<>${p[5]}) ON CONFLICT (series_id,conflict_id) DO UPDATE SET body=EXCLUDED.body RETURNING conflict_id`,
          args: [seriesId, recordId, JSON.stringify({ ...body, outcome: "quarantined" }), seriesId, recordId, encoded] },
        { text: `SELECT body FROM mad213_records WHERE series_id=${p[0]} AND record_id=${p[1]}`,
          args: [seriesId, recordId] },
      ];
    } else {
      statements = [
        { text: "INSERT INTO mad213_records(series_id,record_id,body) VALUES (?,?,?) ON CONFLICT(series_id,record_id) DO NOTHING RETURNING record_id",
          args: [seriesId, recordId, encoded] },
        { text: "INSERT INTO mad213_record_counts(series_id,record_count) VALUES (?,changes()) ON CONFLICT(series_id) DO UPDATE SET record_count=mad213_record_counts.record_count+changes()",
          args: [seriesId] },
        { text: "INSERT INTO mad213_conflicts(series_id,conflict_id,body) SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM mad213_records WHERE series_id=? AND record_id=? AND body<>?) ON CONFLICT(series_id,conflict_id) DO UPDATE SET body=excluded.body RETURNING conflict_id",
          args: [seriesId, recordId, JSON.stringify({ ...body, outcome: "quarantined" }), seriesId, recordId, encoded] },
        { text: "SELECT body FROM mad213_records WHERE series_id=? AND record_id=?",
          args: [seriesId, recordId] },
      ];
    }
    const results = await this.executor.batch(statements);
    const inserted = this.provider === "NEON"
      ? results[0].rows[0]?.inserted === true || results[0].rows[0]?.inserted === "t"
      : results[0].rows.length === 1;
    const currentBody = results.at(-1).rows[0]?.body;
    const status = inserted ? "inserted" : currentBody === encoded ? "duplicate" : "conflict";
    const counters = results.map(r => r);
    return { status, statements: statements.length,
      rows: results.flatMap(r => r.rows),
      rows_read: counters.some(r => r.rowsRead === null) ? null : counters.reduce((n, r) => n + r.rowsRead, 0),
      rows_written: counters.some(r => r.rowsWritten === null) ? null : counters.reduce((n, r) => n + r.rowsWritten, 0) };
  }

  async get(seriesId, recordId) {
    const p = placeholders(this.provider, 2);
    const result = await this.execute({ text: `SELECT body FROM mad213_records WHERE series_id=${p[0]} AND record_id=${p[1]}`,
      args: [seriesId, recordId] });
    return { ...result, value: result.rows[0] ? JSON.parse(result.rows[0].body) : null };
  }

  async page(seriesId, afterId = "", limit = MAX_STATEMENTS_PER_INVOCATION) {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_STATEMENTS_PER_INVOCATION) throw new Error("invalid page size");
    const p = placeholders(this.provider, 3);
    const result = await this.execute({ text: `SELECT record_id, body FROM mad213_records WHERE series_id=${p[0]} AND record_id>${p[1]} ORDER BY record_id LIMIT ${p[2]}`,
      args: [seriesId, afterId, limit] });
    return { ...result, value: result.rows.map(row => ({ id: row.record_id, body: JSON.parse(row.body) })) };
  }

  async list(seriesId, collection) {
    const prefix = `${collection}/`;
    const p = placeholders(this.provider, 2);
    const result = await this.execute({ text: `SELECT body FROM mad213_records WHERE series_id=${p[0]} AND substr(record_id, 1, length(${p[1]}))=${p[1]} ORDER BY record_id`,
      args: [seriesId, prefix] });
    return { ...result, value: result.rows.map(row => JSON.parse(row.body)) };
  }

  async aggregate(seriesId) {
    const p = placeholders(this.provider, 1);
    const result = await this.execute({ text: `SELECT record_count AS n FROM mad213_record_counts WHERE series_id=${p[0]}`,
      args: [seriesId] });
    return { ...result, value: Number(result.rows[0]?.n ?? 0) };
  }

  async setMeta(table, idColumn, seriesId, id, body) {
    return this.execute(this.insert(table, idColumn, seriesId, id, body));
  }

  async metaRows(seriesId) {
    const p = placeholders(this.provider, 1);
    const conflicts = await this.execute({ text: `SELECT conflict_id AS item_id, body FROM mad213_conflicts WHERE series_id=${p[0]} ORDER BY conflict_id`, args: [seriesId] });
    const authority = await this.execute({ text: `SELECT role AS item_id, body FROM mad213_authority WHERE series_id=${p[0]} ORDER BY role`, args: [seriesId] });
    return { rows: { conflicts: conflicts.rows.map(row => [row.item_id, JSON.parse(row.body)]),
      authority: authority.rows.map(row => [row.item_id, JSON.parse(row.body)]) },
      statements: conflicts.statements + authority.statements,
      rows_read: conflicts.rows_read === null || authority.rows_read === null ? null : conflicts.rows_read + authority.rows_read,
      rows_written: null };
  }
}

export { MAX_STATEMENTS_PER_INVOCATION };
