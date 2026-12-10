import { createRepository, MAX_STATEMENTS_PER_INVOCATION } from "./repositories.mjs";

const SERIES_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
const SCREEN_SCENARIOS = new Set(["load_l", "accelerated_day_replay", "peak_concurrency",
  "dedupe_conflict", "recompute", "recovery"]);
const REPOSITORIES = new WeakMap();

function sameSecret(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  let mismatch = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) mismatch |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return mismatch === 0;
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

function requireSeries(value) {
  if (typeof value !== "string" || !SERIES_ID.test(value)) throw new Error("invalid series id");
  return value;
}

function requireBody(value, maxBytes = 256 * 1024) {
  if (!(value instanceof ArrayBuffer) || value.byteLength > maxBytes) throw new Error("request body too large");
  return JSON.parse(new TextDecoder().decode(value));
}

async function repository(provider, target, env, dependencies) {
  let cache = REPOSITORIES.get(env);
  if (!cache) { cache = new Map(); REPOSITORIES.set(env, cache); }
  if (!cache.has(target)) {
    const selected = target === "primary" ? env : restoreEnvironment(provider, env);
    cache.set(target, createRepository(provider, selected, dependencies));
  }
  return cache.get(target);
}

function restoreEnvironment(provider, env) {
  if (provider === "D1") {
    if (!env.BENCHMARK_RESTORE_DB) throw new Error("isolated restore D1 binding unavailable");
    return { BENCHMARK_DB: env.BENCHMARK_RESTORE_DB };
  }
  if (provider === "TURSO") return { TURSO_DATABASE_URL: env.TURSO_RESTORE_DATABASE_URL, TURSO_AUTH_TOKEN: env.TURSO_RESTORE_AUTH_TOKEN };
  return { NEON_DATABASE_URL: env.NEON_RESTORE_DATABASE_URL };
}

async function invoke(repo, operation, payload, seriesId, input) {
  let usage = { statements: 0, rows_read: null, rows_written: null };
  let result;
  const take = (r) => { usage = r; return r; };
  switch (operation) {
    case "claim_series": {
      const r = await repo.claimSeries(seriesId, input.manifest_sha256, input.repetition, input.claimed_at_utc);
      take(r); result = r.claimed; break;
    }
    case "load": {
      if (!Array.isArray(payload.records) || payload.records.length > MAX_STATEMENTS_PER_INVOCATION) throw new Error("invalid load batch");
      result = take(await repo.load(seriesId, payload.records));
      break;
    }
    case "get": {
      const r = await repo.get(seriesId, payload.key); take(r); result = r.value; break;
    }
    case "list": {
      const r = await repo.list(seriesId, payload.collection); take(r); result = r.value; break;
    }
    case "aggregate": {
      const r = await repo.aggregate(seriesId); take(r); result = r.value; break;
    }
    case "put":
      result = take(await repo.put(seriesId, payload.key, payload.value)); break;
    case "record_conflict":
      result = take(await repo.setMeta("mad213_conflicts", "conflict_id", seriesId, payload.key, payload.value)); break;
    case "deliver": {
      const r = await repo.deliver(seriesId, payload.key, payload.value);
      take(r); result = r.status; break;
    }
    case "set_authority":
      result = take(await repo.setMeta("mad213_authority", "role", seriesId, payload.role, payload.grants)); break;
    case "get_authority": {
      const p = repo.provider === "NEON" ? ["$1", "$2"] : ["?", "?"];
      const r = await repo.execute({ text: `SELECT body FROM mad213_authority WHERE series_id=${p[0]} AND role=${p[1]}`, args: [seriesId, payload.role] });
      take(r); result = r.rows[0] ? JSON.parse(r.rows[0].body) : null; break;
    }
    case "metadata": {
      const r = await repo.metaRows(seriesId); take(r); result = r.rows; break;
    }
    case "export_page": {
      const r = await repo.page(seriesId, payload.after_id ?? "", Math.min(payload.limit ?? 30, MAX_STATEMENTS_PER_INVOCATION));
      take(r); result = r.value; break;
    }
    case "export_metadata": {
      const r = await repo.metaRows(seriesId); take(r); result = r.rows; break;
    }
    case "restore_records": {
      const maxRows = repo.provider === "NEON" ? MAX_STATEMENTS_PER_INVOCATION : Math.floor(MAX_STATEMENTS_PER_INVOCATION / 3);
      if (!Array.isArray(payload.records) || payload.records.length > maxRows) throw new Error("invalid restore batch");
      // Restore uses the same insert-if-absent/count transaction as fixture load.
      result = take(await repo.load(seriesId, payload.records)); break;
    }
    case "restore_metadata": {
      if (!Array.isArray(payload.conflicts) || !Array.isArray(payload.authority)
          || payload.conflicts.length + payload.authority.length > MAX_STATEMENTS_PER_INVOCATION) throw new Error("invalid restore metadata batch");
      const statements = [
        ...payload.conflicts.map(([id, body]) => repo.insert("mad213_conflicts", "conflict_id", seriesId, id, body)),
        ...payload.authority.map(([role, grants]) => repo.insert("mad213_authority", "role", seriesId, role, grants)),
      ];
      result = take(await repo.batch(statements)); break;
    }
    default: throw new Error("unsupported operation");
  }
  return { result, usage };
}

export function createWorker(dependencies = {}) {
  return {
    async fetch(request, env) {
      const path = new URL(request.url).pathname;
      const route = path === "/mad213/p" ? "p" : path === "/mad213/screen" ? "screen" : null;
      if (request.method !== "POST" || !route) return json({ error: "not found" }, 404);
      if (env.MAD213_CLOUD_MEASUREMENT_ENABLED !== "1") return json({ error: "cloud measurement is disabled" }, 503);
      if (route === "screen" && env.MAD213_CLOUD_SCREEN_ENABLED !== "1") return json({ error: "cloud screening is disabled" }, 503);
      const token = env.MAD213_BENCHMARK_TOKEN;
      if (!token || !sameSecret(request.headers.get("authorization")?.replace(/^Bearer /, ""), token)) return json({ error: "unauthorized" }, 401);
      const provider = env.MAD213_PROVIDER;
      if (!["D1", "TURSO", "NEON"].includes(provider)) return json({ error: "provider is not configured" }, 503);
      let input;
      try {
        const bytes = await request.arrayBuffer();
        input = requireBody(bytes);
        const seriesId = requireSeries(input.series_id);
        const allowedSeries = typeof env.MAD213_ALLOWED_SERIES_IDS === "string"
          ? env.MAD213_ALLOWED_SERIES_IDS.split(",").map(value => value.trim()).filter(Boolean)
          : [];
        if (!allowedSeries.includes(seriesId)) return json({ error: "series id is not allowlisted" }, 403);
        const expectedScenario = route === "p" ? input.scenario === "P" && input.scale === "S"
          && [1, 2, 3].includes(input.repetition)
          : SCREEN_SCENARIOS.has(input.scenario) && input.scale === "L" && input.repetition === 1;
        if (input.baseline !== "ca8959c112b356a60b83f644268b470789654e09"
            || !expectedScenario
            || typeof input.manifest_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(input.manifest_sha256)) {
          return json({ error: "unsupported benchmark identity" }, 400);
        }
        const target = input.target === "restore" ? "restore" : input.target === "primary" || input.target === undefined ? "primary" : null;
        if (!target) return json({ error: "invalid target" }, 400);
        const resourceId = target === "primary" ? env.MAD213_PRIMARY_RESOURCE_ID : env.MAD213_RESTORE_RESOURCE_ID;
        if (typeof resourceId !== "string" || !resourceId || input.resource_id !== resourceId) {
          return json({ error: "resource binding identity mismatch" }, 403);
        }
        if (input.scenario === "recovery" && (!env.MAD213_PRIMARY_RESOURCE_ID
            || !env.MAD213_RESTORE_RESOURCE_ID
            || env.MAD213_PRIMARY_RESOURCE_ID === env.MAD213_RESTORE_RESOURCE_ID)) {
          return json({ error: "independent restore resource unavailable" }, 503);
        }
        if (input.operation === "claim_series"
            && (typeof input.claimed_at_utc !== "string" || !Number.isFinite(Date.parse(input.claimed_at_utc)))) {
          return json({ error: "claim timestamp is invalid" }, 400);
        }
        const repo = await repository(provider, target, env, dependencies);
        const outcome = await invoke(repo, input.operation, input.payload ?? {}, seriesId, input);
        return json({ provider, runtime: `WORKERS_${provider}`, resource_id: resourceId, ...outcome });
      } catch {
        // Never echo URLs, SDK errors, SQL, request fields, or secret-bearing environment values.
        return json({ error: "adapter operation failed" }, 502);
      }
    },
  };
}

export default createWorker();
