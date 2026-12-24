import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { filterHistoricalParticipants, OPERATOR_PIN, verifyPinnedSourceBytes, verifyTrustedRunnerBundle } from './historical-archive-owner-guard.mjs';
import { buildOwnerApprovedHistoricalAliasCrosswalk } from './approved-historical-alias-crosswalk.mjs';

const sourceId = `EnTonyMad/MAD-Community-Core@${OPERATOR_PIN.sourceCommit}/${OPERATOR_PIN.sourcePath}`;
const runnerRoot = resolve(process.cwd(), 'tools/trusted-historical-runner/bundle');
const sha256 = value => createHash('sha256').update(value).digest('hex');

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

function nonNegativeInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function extractConfirmedKda(row) {
  const kills = nonNegativeInt(row?.kills);
  const deaths = nonNegativeInt(row?.deaths);
  const assists = nonNegativeInt(row?.assists);
  if (kills === undefined && deaths === undefined && assists === undefined) return undefined;
  return {
    ...(kills !== undefined ? { kills } : {}),
    ...(deaths !== undefined ? { deaths } : {}),
    ...(assists !== undefined ? { assists } : {}),
  };
}

async function loadPinnedSnapshot(filePath) {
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
  const tables = snapshot?.tables;
  ensure(tables && Array.isArray(tables.mad_roster) && Array.isArray(tables.matches)
    && Array.isArray(tables.match_participants), 'snapshot tables invalid');
  ensure(tables.matches.length === 2433 && tables.match_participants.length === 6003, 'snapshot counts mismatch');
  return tables;
}

async function main() {
  ensure(await verifyTrustedRunnerBundle(process.cwd()), 'trusted runner bundle mismatch');
  const tables = await loadPinnedSnapshot(process.env.MAD22_SNAPSHOT_FILE);
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  ensure(typeof token === 'string' && token.length > 0 && /^[a-f0-9]{32}$/i.test(accountId ?? ''), 'cloudflare env missing');

  const targetResponse = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database?name=${OPERATOR_PIN.targetName}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  ensure(targetResponse.ok, 'cloudflare target verification failed');
  const targetBody = await targetResponse.json();
  const targets = Array.isArray(targetBody?.result) ? targetBody.result.filter(row => row?.name === OPERATOR_PIN.targetName) : [];
  ensure(targetBody?.success === true && targets.length === 1 && targets[0]?.uuid === OPERATOR_PIN.targetId, 'cloudflare target mismatch');

  const directory = await mkdtemp(join(tmpdir(), 'mad-kda-enrichment-'));
  let platform;
  try {
    await writeFile(join(directory, 'operator-stub.mjs'), 'export default { fetch: () => new Response("disabled", { status: 404 }) };\n', { mode: 0o600 });
    await writeFile(join(directory, 'wrangler.toml'),
      `name = "mad-kda-enrichment-local"\nmain = "operator-stub.mjs"\ncompatibility_date = "2026-12-01"\naccount_id = "${accountId}"\n\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "${OPERATOR_PIN.targetName}"\ndatabase_id = "${OPERATOR_PIN.targetId}"\nremote = true\n`,
      { mode: 0o600 });
    const require = createRequire(new URL('../package.json', import.meta.url));
    const wrangler = require('wrangler');
    platform = await wrangler.getPlatformProxy({ configPath: join(directory, 'wrangler.toml'), remoteBindings: true, envFiles: [] });
    const db = platform?.env?.DB;
    ensure(db && typeof db.prepare === 'function' && typeof db.batch === 'function', 'd1 binding unavailable');

    const importURL = path => pathToFileURL(join(runnerRoot, path)).href;
    const [crosswalkOps, communityReaders] = await Promise.all([
      import(importURL('apps/api/src/ops/legacy-target-crosswalk.ts')),
      import(importURL('modules/community/src/persistence/d1-steam-readers.ts')),
    ]);

    const gate = await crosswalkOps.readD1HistoricalRecoveryGate(db);
    ensure(gate === 'open', 'recovery gate closed');
    const confirmed = communityReaders.createD1SteamCommunityReaders(db);
    const suppressions = await crosswalkOps.readD1HistoricalSuppressionDigests(db);
    ensure(suppressions.length === 6, 'suppression count mismatch');

    const roster = tables.mad_roster.filter(row => row?.status === 'active')
      .map(row => ({ member_id: row.member_id, steam_id64: row.steam_id64 }));
    const steamSubjects = new Set();
    for (const row of roster) {
      if (!row.member_id || !row.steam_id64) continue;
      const suppressed = suppressions.some(item =>
        (item.digestKind === 'legacy-source-id' && item.subjectDigest === sha256(row.member_id))
        || (item.digestKind === 'steam-id64' && item.subjectDigest === sha256(row.steam_id64)));
      if (!suppressed) steamSubjects.add(row.steam_id64);
    }
    const confirmedLinks = [];
    for (const subject of steamSubjects) {
      const link = await confirmed.accountLinks.resolveConfirmed({ provider: 'steam', subject, at: Date.now() });
      if (link.status === 'confirmed') confirmedLinks.push({ subject, personRef: link.personRef, evidenceRef: link.evidenceRef });
    }
    const { safeParticipants, conflicts } = filterHistoricalParticipants(tables.match_participants, roster, suppressions);
    ensure(conflicts === 0, 'participant suppression conflict');
    const baseCrosswalk = await crosswalkOps.deriveTargetConfirmedCrosswalk({
      sourceSha256: OPERATOR_PIN.sourceSha256,
      roster,
      participants: tables.match_participants.map(row => ({ match_id: row.match_id, member_id: row.member_id, steam_id64: row.steam_id64 })),
      confirmedTargetLinks: confirmedLinks,
      suppressions,
    });
    const crosswalk = buildOwnerApprovedHistoricalAliasCrosswalk({
      base: baseCrosswalk.crosswalk,
      baseCounts: baseCrosswalk.counts,
      roster,
      participants: tables.match_participants,
      confirmedTargetLinks: confirmedLinks,
      suppressions,
    });
    const personRefs = new Map(crosswalk.crosswalk.crosswalk.map(row => [row.legacyMemberId, row.currentPersonRef]));

    // Map source_record_id -> Map<currentPersonRef, { kills, deaths, assists }>
    const kdaBySourceMatch = new Map();
    for (const part of safeParticipants) {
      const memberId = typeof part.member_id === 'string' ? part.member_id : '';
      const personId = memberId ? personRefs.get(memberId) : undefined;
      if (!personId) continue;
      const stats = extractConfirmedKda(part);
      if (!stats) continue;
      let perPerson = kdaBySourceMatch.get(part.match_id);
      if (!perPerson) { perPerson = new Map(); kdaBySourceMatch.set(part.match_id, perPerson); }
      // If duplicate personId appears for the same match, refuse to guess.
      if (perPerson.has(personId)) { perPerson.set(personId, null); continue; }
      perPerson.set(personId, stats);
    }

    const associationsRes = await db.prepare(`
      SELECT match_id, source_record_id
        FROM match_source_associations
       WHERE source_id = ?
    `).bind(sourceId).all();
    const sourceRecordByMatchId = new Map((associationsRes?.results ?? []).map(r => [r.match_id, r.source_record_id]));

    const canonicalRes = await db.prepare(`
      SELECT match_id, revision, record_json
        FROM match_canonical_records
       ORDER BY match_id ASC
    `).all();
    const rows = canonicalRes?.results ?? [];

    const summary = {
      canonicalScanned: rows.length,
      updatedMatches: 0,
      alreadyUpToDate: 0,
      skippedNoSourceAssociation: 0,
      skippedNoKdaDelta: 0,
      participantsEnriched: 0,
      ambiguousDuplicateSkipped: 0,
    };

    const BATCH_PAIRS = 25;
    let pendingStatements = [];
    let pendingUpdated = 0;

    const flush = async () => {
      if (!pendingStatements.length) return;
      const results = await db.batch(pendingStatements);
      for (let i = 2; i < results.length; i += 4) {
        if (Number(results[i]?.meta?.changes ?? 0) === 1) summary.updatedMatches += 1;
      }
      pendingStatements = [];
      pendingUpdated = 0;
    };

    for (const row of rows) {
      const sourceRecordId = sourceRecordByMatchId.get(row.match_id);
      if (!sourceRecordId) { summary.skippedNoSourceAssociation += 1; continue; }
      const perPerson = kdaBySourceMatch.get(sourceRecordId);
      if (!perPerson) { summary.skippedNoKdaDelta += 1; continue; }

      const record = JSON.parse(row.record_json);
      let changed = false;
      const nextParticipants = (record.participants ?? []).map(participant => {
        if (participant?.identityStatus !== 'confirmed' || !participant?.personId) return participant;
        const stats = perPerson.get(participant.personId);
        if (stats === null) { summary.ambiguousDuplicateSkipped += 1; return participant; }
        if (!stats) return participant;
        const current = participant.statistics;
        if (current && current.kills === stats.kills && current.deaths === stats.deaths && current.assists === stats.assists) {
          return participant;
        }
        changed = true;
        summary.participantsEnriched += 1;
        return { ...participant, statistics: { ...current, ...stats } };
      });

      if (!changed) { summary.alreadyUpToDate += 1; continue; }

      const kdaDigest = sha256(JSON.stringify(
        nextParticipants
          .filter(p => p?.identityStatus === 'confirmed' && p?.personId && p?.statistics)
          .map(p => [p.personId, p.statistics.kills ?? null, p.statistics.deaths ?? null, p.statistics.assists ?? null])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
      ));
      const newRevision = `sha256:kda-v1:${kdaDigest}`;
      if (row.revision === newRevision) { summary.alreadyUpToDate += 1; continue; }

      const nextRecord = { ...record, revision: newRevision, participants: nextParticipants };
      const nextJson = JSON.stringify(nextRecord);
      const evidenceRef = `mad22:${OPERATOR_PIN.sourceSha256.slice(0, 12)}:kda-v1:${sourceRecordId}`;

      const confirmedPeople = nextParticipants.filter(p => p?.identityStatus === 'confirmed' && p?.personId).map(p => p.personId);
      const placeholders = confirmedPeople.map(() => '?').join(', ');
      pendingStatements.push(
        db.prepare(`
          INSERT INTO match_import_receipts(
            receipt_key, source_key, receipt_id, source_id, source_record_id, source_record_version,
            reliable_version, payload_digest, processing_key, disposition, result_json, source_position
          )
          SELECT '__processing_restriction_guard__', '__processing_restriction_guard__',
            '__processing_restriction_guard__', '__processing_restriction_guard__',
            '__processing_restriction_guard__', NULL, 0, '__processing_restriction_guard__',
            '__processing_restriction_guard__', 'processing-restricted', '{}', NULL
          WHERE EXISTS (
            SELECT 1 FROM community_processing_restrictions
            WHERE status = 'active' AND scope = 'all_non_essential'
              AND subject_ref IN (${placeholders})
          )
        `).bind(...confirmedPeople),
        db.prepare(`
          INSERT INTO match_canonical_revisions(match_id, revision, expected_revision, record_json, evidence_ref)
          VALUES (?, ?, ?, ?, ?)
        `).bind(row.match_id, newRevision, row.revision, nextJson, evidenceRef),
        db.prepare(`
          UPDATE match_canonical_records
             SET revision = ?, record_json = ?
           WHERE match_id = ? AND revision = ?
        `).bind(newRevision, nextJson, row.match_id, row.revision),
        db.prepare(`
          INSERT INTO match_read_state(view_id, revision)
          SELECT 'canonical-match-list-v1', 0 WHERE NOT EXISTS
            (SELECT 1 FROM match_canonical_records WHERE match_id = ? AND revision = ?)
        `).bind(row.match_id, newRevision),
      );
      pendingUpdated += 1;
      if (pendingUpdated >= BATCH_PAIRS) await flush();
    }
    await flush();

    // Post-write read-only verification
    const receiptsRes = await db.prepare(`
      SELECT disposition, COUNT(*) AS count
        FROM match_import_receipts
       GROUP BY disposition
       ORDER BY disposition
    `).all();
    const postCanonical = await db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN json_extract(record_json, '$.completeness') = 'incomplete' THEN 1 ELSE 0 END) AS incomplete,
        SUM(CASE WHEN json_extract(record_json, '$.statisticalScope') = 'unknown' THEN 1 ELSE 0 END) AS scopeUnknown,
        SUM(CASE WHEN json_extract(record_json, '$.outcome') = 'unknown' THEN 1 ELSE 0 END) AS outcomeUnknown
      FROM match_canonical_records
    `).first();
    const postPartsRes = await db.prepare(`SELECT record_json FROM match_canonical_records`).all();
    let participantsWithStats = 0;
    let totalParticipants = 0;
    for (const r of postPartsRes?.results ?? []) {
      const rec = JSON.parse(r.record_json);
      for (const p of rec?.participants ?? []) {
        totalParticipants += 1;
        if (p?.statistics && Object.keys(p.statistics).length > 0) participantsWithStats += 1;
      }
    }

    process.stdout.write(`${JSON.stringify({
      status: 'complete',
      mode: 'one-shot-kda-v1',
      sourceSha256: OPERATOR_PIN.sourceSha256,
      enrichment: summary,
      postVerify: {
        receiptsByDisposition: Object.fromEntries((receiptsRes?.results ?? []).map(r => [r.disposition, r.count])),
        canonical: postCanonical,
        totalParticipants,
        participantsWithStats,
      },
    }, null, 2)}\n`);
  } finally {
    try { await platform?.dispose(); } finally { await rm(directory, { recursive: true, force: true }); }
  }
}

main().catch(error => {
  process.stderr.write(`kda_enrichment_failed=${error instanceof Error ? error.message.slice(0, 120) : 'unknown'}\n`);
  process.exitCode = 1;
});
