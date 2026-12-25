import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { OPERATOR_PIN, verifyPinnedSourceBytes } from './historical-archive-owner-guard.mjs';

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

function summarizeTableColumns(rows) {
  const counts = {};
  const types = {};
  let nonEmptyRows = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    nonEmptyRows += 1;
    for (const [key, value] of Object.entries(row)) {
      if (!counts[key]) counts[key] = { present: 0, nonNull: 0, nonEmpty: 0 };
      counts[key].present += 1;
      if (value !== null && value !== undefined) {
        counts[key].nonNull += 1;
        const isNonEmpty = typeof value === 'string'
          ? value.trim().length > 0
          : Array.isArray(value)
            ? value.length > 0
            : typeof value === 'object'
              ? Object.keys(value).length > 0
              : true;
        if (isNonEmpty) counts[key].nonEmpty += 1;
        const kind = Array.isArray(value) ? 'array' : typeof value;
        if (!types[key]) types[key] = {};
        types[key][kind] = (types[key][kind] ?? 0) + 1;
      }
    }
  }
  const columns = {};
  for (const key of Object.keys(counts).sort()) {
    columns[key] = { ...counts[key], types: types[key] ?? {} };
  }
  return { rowCount: nonEmptyRows, columns };
}

function summarizeLowCardinalityEnum(rows, columnName) {
  const values = new Map();
  let missing = 0;
  let overflow = false;
  for (const row of rows) {
    const val = row?.[columnName];
    if (val === null || val === undefined || (typeof val === 'string' && !val.trim())) {
      missing += 1;
      continue;
    }
    const key = typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean' ? String(val) : '<complex>';
    if (key.length > 40) { overflow = true; break; }
    if (!values.has(key) && values.size >= 16) { overflow = true; break; }
    values.set(key, (values.get(key) ?? 0) + 1);
  }
  if (overflow) return { highCardinality: true };
  const dist = Object.fromEntries([...values.entries()].sort((a, b) => b[1] - a[1]));
  return { missing, distribution: dist };
}

async function readAndSummarizeSnapshot(filePath) {
  ensure(typeof filePath === 'string' && basename(filePath) === 'snapshot.json', 'snapshot path invalid');
  const resolvedFilePath = resolve(filePath);
  const tempRoot = resolve(process.env.RUNNER_TEMP || tmpdir());
  const relativePath = relative(tempRoot, resolvedFilePath);
  const relativeDirectory = dirname(relativePath);
  ensure(relativeDirectory.startsWith('mad22-pinned-source-') && !relativeDirectory.includes(sep)
    && basename(relativePath) === 'snapshot.json' && !relativePath.startsWith('..') && !isAbsolute(relativePath),
    'snapshot location outside runner temp');
  const fileInfo = await stat(resolvedFilePath);
  ensure(fileInfo.isFile() && (fileInfo.mode & 0o077) === 0, 'snapshot permissions invalid');
  const bytes = await readFile(resolvedFilePath);
  ensure(await verifyPinnedSourceBytes(bytes), 'snapshot digest mismatch');
  const snapshot = JSON.parse(bytes.toString('utf8'));
  const tables = snapshot?.tables && typeof snapshot.tables === 'object' ? snapshot.tables : {};
  const topLevelKeys = Object.keys(snapshot ?? {}).sort();
  const tableSummaries = {};
  for (const [name, rows] of Object.entries(tables).sort(([a], [b]) => a.localeCompare(b))) {
    if (Array.isArray(rows)) {
      tableSummaries[name] = summarizeTableColumns(rows);
    } else {
      tableSummaries[name] = { type: rows === null ? 'null' : typeof rows };
    }
  }
  // Safe low-cardinality distributions only for outcome/status/format-like columns on matches.
  const matchRows = Array.isArray(tables.matches) ? tables.matches : [];
  const candidateEnumCols = Object.keys(tableSummaries.matches?.columns ?? {})
    .filter(k => /(outcome|result|winner|status|format|mode|type|score|team|side|concess|forfeit|complete|valid|eligib)/i.test(k));
  const matchEnums = {};
  for (const col of candidateEnumCols) {
    matchEnums[col] = summarizeLowCardinalityEnum(matchRows, col);
  }
  return {
    sourceSha256: OPERATOR_PIN.sourceSha256,
    topLevelKeys,
    tables: tableSummaries,
    matchEnumDistributions: matchEnums,
  };
}

async function auditD1ReadOnly() {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  ensure(typeof token === 'string' && token.length > 0 && /^[a-f0-9]{32}$/i.test(accountId ?? ''), 'cloudflare env missing');
  const directory = await mkdtemp(join(tmpdir(), 'mad-readonly-audit-'));
  let platform;
  try {
    await writeFile(join(directory, 'operator-stub.mjs'), 'export default { fetch: () => new Response("disabled", { status: 404 }) };\n', { mode: 0o600 });
    await writeFile(join(directory, 'wrangler.toml'),
      `name = "mad-readonly-audit-local"\nmain = "operator-stub.mjs"\ncompatibility_date = "2026-12-01"\naccount_id = "${accountId}"\n\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "${OPERATOR_PIN.targetName}"\ndatabase_id = "${OPERATOR_PIN.targetId}"\nremote = true\n`,
      { mode: 0o600 });
    const require = createRequire(new URL('../package.json', import.meta.url));
    const wrangler = require('wrangler');
    platform = await wrangler.getPlatformProxy({ configPath: join(directory, 'wrangler.toml'), remoteBindings: true, envFiles: [] });
    const db = platform?.env?.DB;
    ensure(db && typeof db.prepare === 'function', 'd1 binding unavailable');

    const receiptsByDisposition = await db.prepare(`
      SELECT disposition, COUNT(*) AS count
        FROM match_import_receipts
       GROUP BY disposition
       ORDER BY disposition
    `).all();
    const quarantineReasons = await db.prepare(`
      SELECT COALESCE(json_extract(result_json, '$.reason'), '<none>') AS reason, COUNT(*) AS count
        FROM match_import_receipts
       WHERE disposition = 'quarantined'
       GROUP BY reason
       ORDER BY count DESC
    `).all();
    const positions = await db.prepare(`
      SELECT COUNT(*) AS count, MAX(sequence) AS maxSequence
        FROM match_source_positions
    `).first();
    const rosterActive = await db.prepare(`
      SELECT COUNT(*) AS activeCount
        FROM community_roster_members
       WHERE membership_status = 'active'
    `).first();
    const canonicalStats = await db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN json_extract(record_json, '$._conservativeObservationFallback') = 1 THEN 1 ELSE 0 END) AS fallbackTrue,
        SUM(CASE WHEN json_extract(record_json, '$.completeness') = 'incomplete' THEN 1 ELSE 0 END) AS incomplete,
        SUM(CASE WHEN json_extract(record_json, '$.completeness') = 'complete' THEN 1 ELSE 0 END) AS complete,
        SUM(CASE WHEN json_extract(record_json, '$.statisticalScope') = 'unknown' THEN 1 ELSE 0 END) AS scopeUnknown,
        SUM(CASE WHEN json_extract(record_json, '$.statisticalScope') = 'eligible' THEN 1 ELSE 0 END) AS scopeEligible,
        SUM(CASE WHEN json_extract(record_json, '$.statistics') = 'unknown' THEN 1 ELSE 0 END) AS statsUnknown,
        SUM(CASE WHEN json_extract(record_json, '$.outcome') = 'unknown' THEN 1 ELSE 0 END) AS outcomeUnknown,
        SUM(CASE WHEN json_extract(record_json, '$.outcome') IN ('win','draw','loss') THEN 1 ELSE 0 END) AS outcomeConfirmed,
        SUM(CASE WHEN json_extract(record_json, '$.map.status') = 'confirmed' THEN 1 ELSE 0 END) AS mapConfirmed,
        SUM(CASE WHEN json_extract(record_json, '$.matchDate.status') = 'confirmed' THEN 1 ELSE 0 END) AS matchDateConfirmed,
        SUM(CASE WHEN json_extract(record_json, '$.playedAt.status') = 'confirmed' THEN 1 ELSE 0 END) AS playedAtConfirmed,
        SUM(CASE WHEN json_extract(record_json, '$.format.status') = 'confirmed' THEN 1 ELSE 0 END) AS formatConfirmed,
        SUM(CASE WHEN json_extract(record_json, '$.teams.status') = 'confirmed' THEN 1 ELSE 0 END) AS teamsConfirmed,
        SUM(CASE WHEN json_extract(record_json, '$.score.status') = 'confirmed' THEN 1 ELSE 0 END) AS scoreConfirmed,
        SUM(CASE WHEN json_extract(record_json, '$.concession.status') = 'confirmed' THEN 1 ELSE 0 END) AS concessionConfirmed
      FROM match_canonical_records
    `).first();
    const participantRows = await db.prepare(`SELECT record_json FROM match_canonical_records`).all();
    const participants = {
      total: 0,
      identityConfirmed: 0,
      identityUnknown: 0,
      identityConflicted: 0,
      teamAssignmentConfirmed: 0,
      membershipConfirmed: 0,
      matchNicknameConfirmed: 0,
      withStatistics: 0,
    };
    for (const row of participantRows?.results ?? []) {
      const rec = JSON.parse(row.record_json);
      for (const p of rec?.participants ?? []) {
        participants.total += 1;
        if (p?.identityStatus === 'confirmed') participants.identityConfirmed += 1;
        else if (p?.identityStatus === 'conflicted') participants.identityConflicted += 1;
        else participants.identityUnknown += 1;
        if (p?.teamAssignment === 'confirmed') participants.teamAssignmentConfirmed += 1;
        if (p?.membershipAtMatch === 'confirmed') participants.membershipConfirmed += 1;
        if (p?.matchNickname?.status === 'confirmed') participants.matchNicknameConfirmed += 1;
        if (p?.statistics && typeof p.statistics === 'object' && Object.keys(p.statistics).length > 0) participants.withStatistics += 1;
      }
    }
    return {
      receiptsByDisposition: Object.fromEntries((receiptsByDisposition?.results ?? []).map(r => [r.disposition, r.count])),
      quarantineReasons: Object.fromEntries((quarantineReasons?.results ?? []).map(r => [r.reason, r.count])),
      positions: { count: Number(positions?.count ?? 0), maxSequence: Number(positions?.maxSequence ?? 0) },
      rosterActive: Number(rosterActive?.activeCount ?? 0),
      canonical: canonicalStats,
      participants,
    };
  } finally {
    try { await platform?.dispose(); } finally { await rm(directory, { recursive: true, force: true }); }
  }
}

async function main() {
  const snapshotAudit = await readAndSummarizeSnapshot(process.env.MAD22_SNAPSHOT_FILE);
  const d1Audit = await auditD1ReadOnly();
  process.stdout.write(`${JSON.stringify({ mode: 'read-only-audit', writes: 0, snapshot: snapshotAudit, d1: d1Audit }, null, 2)}\n`);
}

main().catch(error => {
  process.stderr.write(`readonly_audit_failed=${error instanceof Error ? error.message.slice(0, 120) : 'unknown'}\n`);
  process.exitCode = 1;
});
