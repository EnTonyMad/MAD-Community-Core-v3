import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectCanonicalScopeColumns } from '../modules/matches/src/persistence/d1-historical-import-transaction.ts';

export const DEFAULT_TARGET_NAME = 'mad-30-data-isolated';
export const DEFAULT_TARGET_ID = '50d2ebda-2d58-4552-96c6-2dd7442fca1d';
export const MIGRATION_0023_FILE = 'migrations/0023_match_projection_typed_columns.sql';

const sha256Hex = value => createHash('sha256').update(value).digest('hex');

export function opaqueProfileRef(personRef) {
  return `preview-${sha256Hex(`mad-preview-roster:${personRef}`)}`;
}

export function opaqueMatchRef(matchId) {
  return `preview-match-${sha256Hex(`mad-preview-match:${matchId}`)}`;
}

function nonNegInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function nonNegReal(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function percentReal(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

function sqlLiteral(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'NULL';
    return String(value);
  }
  if (typeof value === 'boolean') return value ? '1' : '0';
  return `'${String(value).replaceAll("'", "''")}'`;
}

export function extractCanonicalColumns(record, fallbackDateSortKey) {
  const completeness = record?.completeness === 'complete' ? 'complete' : 'incomplete';
  const scopeProjection = projectCanonicalScopeColumns(record ?? {});
  const statistical_scope = scopeProjection.statisticalScope;
  const historical_eligibility = scopeProjection.historicalEligibility;
  const outcomeRaw = record?.outcome;
  const outcome = outcomeRaw === 'win' || outcomeRaw === 'draw' || outcomeRaw === 'loss' ? outcomeRaw : 'unknown';
  const opposing_results = record?.opposingResults === true ? 1 : 0;

  const mapRaw = typeof record?.map === 'string'
    ? record.map
    : (record?.map && typeof record.map.value === 'string' ? record.map.value : null);
  const map_name = mapRaw && mapRaw.trim() ? mapRaw.trim() : null;
  const mode = typeof record?.mode === 'string' && record.mode.trim() ? record.mode.trim().toLowerCase() : null;
  const platform = typeof record?.platform === 'string' && record.platform.trim() ? record.platform.trim() : null;
  const fmtRaw = typeof record?.matchFormat === 'string'
    ? record.matchFormat
    : (record?.format && typeof record.format.value === 'string' ? record.format.value : null);
  const match_format = fmtRaw && fmtRaw.trim() ? fmtRaw.trim() : null;
  const rounds_count = nonNegInt(record?.roundsCount);
  const duration_seconds = nonNegInt(record?.durationSeconds);

  let score_a = null;
  let score_b = null;
  if (record?.score?.status === 'confirmed' && Array.isArray(record.score.sides) && record.score.sides.length === 2) {
    const a = nonNegInt(record.score.sides[0]?.score);
    const b = nonNegInt(record.score.sides[1]?.score);
    if (a !== null && b !== null) {
      score_a = a;
      score_b = b;
    }
  }
  const date_sort_key = nonNegInt(record?.dateSortKey) ?? (typeof fallbackDateSortKey === 'number' && Number.isSafeInteger(fallbackDateSortKey) ? fallbackDateSortKey : null);

  return {
    completeness,
    statistical_scope,
    historical_eligibility,
    outcome,
    opposing_results,
    map_name,
    mode,
    platform,
    match_format,
    rounds_count,
    duration_seconds,
    score_a,
    score_b,
    date_sort_key,
  };
}

function hasConfirmedIndividualStats(stats) {
  if (!stats || typeof stats !== 'object') return false;
  return nonNegInt(stats.kills) !== null
    || nonNegInt(stats.deaths) !== null
    || nonNegInt(stats.assists) !== null
    || nonNegReal(stats.adr) !== null
    || percentReal(stats.hsPercent) !== null
    || percentReal(stats.kastPercent) !== null
    || nonNegReal(stats.rating?.value) !== null
    || percentReal(stats.sAccPercent) !== null;
}

export function projectCanonicalMatch(matchId, revision, record, fallbackDateSortKey, stats = null) {
  if (!record || typeof record !== 'object') return { status: 'unconfirmed', contributions: [] };
  if (record.statisticalScope === 'conflicted' || record.statistics === 'conflicted') {
    return { status: 'unconfirmed', contributions: [] };
  }
  if (record.statisticalScope === 'excluded' || record.statistics === 'excluded') {
    return { status: 'classified', contributions: [] };
  }

  const strictEligible = record.statisticalScope === 'eligible'
    && record.statistics === 'eligible'
    && record.completeness === 'complete'
    && ['win', 'draw', 'loss'].includes(record.outcome);

  const historicalEligible = strictEligible || record.historicalEligibility === 'eligible';
  const dateSortKey = nonNegInt(record.dateSortKey) ?? (typeof fallbackDateSortKey === 'number' && Number.isSafeInteger(fallbackDateSortKey) ? fallbackDateSortKey : null);
  const people = new Set();
  const contributions = [];

  for (const participant of Array.isArray(record.participants) ? record.participants : []) {
    if (stats) stats.seen += 1;
    if (!participant || participant.personId === null || typeof participant.personId !== 'string') {
      if (stats) stats.skipNoPersonId += 1;
      continue;
    }
    if (participant.identityStatus !== 'confirmed') {
      if (stats) {
        stats.skipIdentityNotConfirmed += 1;
        const k = String(participant.identityStatus ?? 'null');
        stats.identityValues[k] = (stats.identityValues[k] ?? 0) + 1;
      }
      continue;
    }
    if (participant.membershipAtMatch === 'not_member' || participant.membershipAtMatch === 'conflicted') {
      if (stats) stats.skipExternalOrConflictedMembership += 1;
      continue;
    }
    if (stats) {
      const mk = String(participant.membershipAtMatch ?? 'null');
      stats.membershipValues[mk] = (stats.membershipValues[mk] ?? 0) + 1;
    }
    if (people.has(participant.personId)) return { status: 'unconfirmed', contributions: [] };

    const participantStrictEligible = strictEligible && participant.membershipAtMatch === 'confirmed';
    const s = participant.statistics && typeof participant.statistics === 'object' ? participant.statistics : {};
    const hasStats = hasConfirmedIndividualStats(s);
    if (!participantStrictEligible && !historicalEligible && !hasStats) {
      if (stats) stats.skipNoEligibilityOrStats += 1;
      continue;
    }
    if (stats) stats.projected += 1;

    people.add(participant.personId);
    const individualResult = participant.result ?? (record.opposingResults ? 'unknown' : record.outcome);
    const outcomeForContribution = individualResult === 'win' || individualResult === 'draw' || individualResult === 'loss'
      ? individualResult
      : 'unknown';

    const kills = nonNegInt(s.kills);
    const deaths = nonNegInt(s.deaths);
    const assists = nonNegInt(s.assists);
    const damage = nonNegInt(s.damage);
    const roundsPlayed = nonNegInt(s.roundsPlayed);
    const adr = nonNegReal(s.adr) ?? (damage !== null && roundsPlayed !== null && roundsPlayed > 0 ? Number((damage / roundsPlayed).toFixed(2)) : null);
    const headshotKills = nonNegInt(s.headshotKills);
    const hsPercent = percentReal(s.hsPercent) ?? (headshotKills !== null && kills !== null && kills > 0 ? Number(((headshotKills / kills) * 100).toFixed(2)) : null);
    const kastNumerator = nonNegInt(s.kast?.numerator);
    const kastDenominator = nonNegInt(s.kast?.denominator);
    const kastPercent = percentReal(s.kastPercent) ?? (kastNumerator !== null && kastDenominator !== null && kastDenominator > 0 ? Number(((kastNumerator / kastDenominator) * 100).toFixed(2)) : null);
    const rating = nonNegReal(s.rating?.value);
    const ratingVersion = typeof s.ratingVersion === 'string' && s.ratingVersion.length > 0
      ? s.ratingVersion
      : (typeof s.rating?.version === 'string' && s.rating.version.length > 0 ? s.rating.version : null);
    const sAccProv = s.metricProvenance?.sAcc;
    const sAccAllowed = !sAccProv || (sAccProv.confidence !== 'unverified' && sAccProv.confidence !== 'ambiguous' && sAccProv.kind !== 'excluded');
    const sAccPercent = sAccAllowed ? percentReal(s.sAccPercent) : null;
    const shotsFired = nonNegInt(s.shotsFired) ?? nonNegInt(s.accuracy?.denominator);
    const shotsHit = nonNegInt(s.shotsHit) ?? nonNegInt(s.accuracy?.numerator);

    const hasAny = kills !== null || deaths !== null || assists !== null || adr !== null || hsPercent !== null || kastPercent !== null || rating !== null || sAccPercent !== null;
    const hasAllCore = kills !== null && deaths !== null && assists !== null && damage !== null && roundsPlayed !== null && headshotKills !== null;
    const metrics_coverage = hasAllCore ? 'complete' : (hasAny ? 'partial' : 'unknown');
    const result = individualResult === 'win' || individualResult === 'draw' || individualResult === 'loss' || individualResult === 'unknown'
      ? individualResult
      : null;

    const team_number = participant.teamNumber === 1 || participant.teamNumber === 2 ? participant.teamNumber : null;
    const stats_source = typeof s.statsSource === 'string' && s.statsSource.length > 0 ? s.statsSource : null;
    const calc_method = participantStrictEligible ? 'v1-strict-cs2' : 'v1-mad-compat';
    const source_evidence_ref = typeof s.sourceEvidenceRef === 'string' && s.sourceEvidenceRef.length > 0 ? s.sourceEvidenceRef : null;

    const contributionObj = {
      canonicalMatchId: matchId,
      revision,
      personId: participant.personId,
      outcome: outcomeForContribution,
      eligible: participantStrictEligible,
      completeness: record.completeness === 'complete' ? 'complete' : 'incomplete',
      statistics: s,
      ...(result ? { result } : {}),
      ...(team_number ? { teamNumber: team_number } : {}),
      historicalEligible,
      strictEligible: participantStrictEligible,
      ...(dateSortKey !== null ? { dateSortKey } : {}),
      calcMethod: calc_method,
    };

    contributions.push({
      match_id: matchId,
      revision,
      person_id: participant.personId,
      contribution_json: JSON.stringify(contributionObj),
      kills,
      deaths,
      assists,
      result,
      team_number,
      damage,
      rounds_played: roundsPlayed,
      adr,
      headshot_kills: headshotKills,
      hs_percent: hsPercent,
      kast_percent: kastPercent,
      kast_numerator: kastNumerator,
      kast_denominator: kastDenominator,
      rating,
      rating_version: ratingVersion,
      shots_fired: shotsFired,
      shots_hit: shotsHit,
      s_acc_percent: sAccPercent,
      historical_eligible: historicalEligible ? 1 : 0,
      strict_eligible: participantStrictEligible ? 1 : 0,
      date_sort_key: dateSortKey,
      stats_source,
      calc_method,
      source_evidence_ref,
      metrics_coverage,
    });
  }

  return { status: 'classified', contributions };
}

class D1RestClient {
  constructor(accountId, databaseId, apiToken) {
    this.url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
    this.apiToken = apiToken;
  }

  async query(sql, params = []) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(params.length > 0 ? { sql, params } : { sql }),
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`D1 HTTP ${res.status} non-JSON response`);
    }
    if (!res.ok || json?.success !== true || !Array.isArray(json?.result)) {
      const msg = json?.errors?.map(e => e.message).join('; ') || `HTTP ${res.status}`;
      throw new Error(`D1 query failed: ${msg}`);
    }
    return json.result;
  }

  async rows(sql, params = []) {
    const result = await this.query(sql, params);
    return result[0]?.results ?? [];
  }

  async execBatch(statements) {
    if (statements.length === 0) return;
    const joined = statements.join(';\n') + ';';
    await this.query(joined);
  }
}

async function applyMigration0023Idempotently(d1) {
  const checksumsRaw = JSON.parse(await readFile('migrations/checksums.json', 'utf8'));
  const sqlBytes = await readFile(MIGRATION_0023_FILE);
  const actualSha = sha256Hex(sqlBytes);
  const expectedSha = checksumsRaw['0023_match_projection_typed_columns.sql'];
  if (!expectedSha || actualSha !== expectedSha) {
    throw new Error(`migration_0023_sha256_mismatch:${actualSha}`);
  }

  const contribCols = new Set((await d1.rows('PRAGMA table_info(match_statistics_contributions)')).map(r => r.name));
  const canonCols = new Set((await d1.rows('PRAGMA table_info(match_canonical_records)')).map(r => r.name));

  const sqlText = sqlBytes.toString('utf8');
  const statements = sqlText
    .split('\n')
    .filter(line => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(';')
    .map(s => s.trim())
    .filter(Boolean);

  let applied = 0;
  let skipped = 0;
  for (const stmt of statements) {
    const alterMatch = /^ALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+(\w+)\s+/i.exec(stmt);
    if (alterMatch) {
      const [, table, col] = alterMatch;
      const existing = table === 'match_statistics_contributions' ? contribCols : table === 'match_canonical_records' ? canonCols : null;
      if (existing && existing.has(col)) {
        skipped += 1;
        continue;
      }
      await d1.query(`${stmt};`);
      applied += 1;
      if (existing) existing.add(col);
      continue;
    }
    await d1.query(`${stmt};`);
    applied += 1;
  }

  const ledgerRows = await d1.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('d1_migrations', 'schema_migrations')");
  const ledgerName = ledgerRows[0]?.name ?? null;
  if (ledgerName === 'd1_migrations') {
    await d1.query("INSERT OR IGNORE INTO d1_migrations (name) VALUES ('0023_match_projection_typed_columns.sql')");
  } else if (ledgerName === 'schema_migrations') {
    const cols = new Set((await d1.rows(`PRAGMA table_info(${ledgerName})`)).map(r => r.name));
    if (cols.has('name') && cols.has('checksum')) {
      await d1.query(`INSERT OR IGNORE INTO ${ledgerName} (name, checksum) VALUES (?, ?)`, ['0023_match_projection_typed_columns.sql', actualSha]);
    } else if (cols.has('version')) {
      await d1.query(`INSERT OR IGNORE INTO ${ledgerName} (version) VALUES (?)`, ['0023_match_projection_typed_columns.sql']);
    }
  }

  return { migrationSha256: actualSha, statementsApplied: applied, statementsSkipped: skipped, ledgerName };
}

async function main() {
  const mode = process.env.MAD_PROJECTION_MODE || 'dry-run';
  const isApply = mode === 'apply';
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || '';
  const apiToken = process.env.CLOUDFLARE_API_TOKEN || '';
  const databaseId = process.env.MAD_D1_DATABASE_ID || DEFAULT_TARGET_ID;

  if (!/^[0-9a-fA-F]{32}$/.test(accountId)) throw new Error('CLOUDFLARE_ACCOUNT_ID invalid');
  if (!apiToken) throw new Error('CLOUDFLARE_API_TOKEN missing');
  if (databaseId !== DEFAULT_TARGET_ID) throw new Error(`unauthorized_target_d1:${databaseId}`);

  const d1 = new D1RestClient(accountId, databaseId, apiToken);

  // Verify exact DB name & UUID via metadata before any write
  const metaRes = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}`, {
    headers: { Authorization: `Bearer ${apiToken}`, Accept: 'application/json' },
  });
  const metaJson = await metaRes.json();
  if (!metaRes.ok || metaJson?.success !== true || metaJson?.result?.name !== DEFAULT_TARGET_NAME || metaJson?.result?.uuid !== DEFAULT_TARGET_ID) {
    throw new Error('target_d1_identity_mismatch');
  }

  let migrationReport = { skipped: !isApply };
  if (isApply) {
    migrationReport = await applyMigration0023Idempotently(d1);
  }

  const totalMatchesRow = (await d1.rows('SELECT COUNT(*) AS cnt FROM match_canonical_records'))[0];
  const totalMatches = Number(totalMatchesRow?.cnt ?? 0);

  let lastMatchId = '';
  const pageSize = 50;
  let processedMatches = 0;
  let projectedContributions = 0;
  let unconfirmedMatches = 0;
  let canonicalUpdates = 0;
  const distinctPersonIds = new Set();
  const participantFilterStats = {
    seen: 0,
    projected: 0,
    skipNoPersonId: 0,
    skipIdentityNotConfirmed: 0,
    skipExternalOrConflictedMembership: 0,
    skipNoEligibilityOrStats: 0,
    identityValues: {},
    membershipValues: {},
  };
  const matchRefs = [];

  const canonicalStmts = [];
  const contribStmts = [];
  const opaqueStmts = [];

  const flushBatches = async () => {
    if (!isApply) {
      canonicalStmts.length = 0;
      contribStmts.length = 0;
      opaqueStmts.length = 0;
      return;
    }
    while (canonicalStmts.length > 0) {
      const chunk = canonicalStmts.splice(0, 25);
      await d1.execBatch(chunk);
    }
    while (contribStmts.length > 0) {
      const chunk = contribStmts.splice(0, 20);
      await d1.execBatch(chunk);
    }
    while (opaqueStmts.length > 0) {
      const chunk = opaqueStmts.splice(0, 40);
      await d1.execBatch(chunk);
    }
  };

  while (true) {
    const page = await d1.rows(
      'SELECT match_id, revision, date_sort_key, record_json FROM match_canonical_records WHERE match_id > ? ORDER BY match_id ASC LIMIT ?',
      [lastMatchId, pageSize],
    );
    if (page.length === 0) break;

    for (const row of page) {
      lastMatchId = row.match_id;
      processedMatches += 1;
      let record;
      try {
        record = JSON.parse(row.record_json);
      } catch {
        unconfirmedMatches += 1;
        continue;
      }

      const cols = extractCanonicalColumns(record, row.date_sort_key);
      canonicalStmts.push(
        `UPDATE match_canonical_records SET `
        + `completeness = ${sqlLiteral(cols.completeness)}, `
        + `statistical_scope = ${sqlLiteral(cols.statistical_scope)}, `
        + `historical_eligibility = ${sqlLiteral(cols.historical_eligibility)}, `
        + `outcome = ${sqlLiteral(cols.outcome)}, `
        + `opposing_results = ${sqlLiteral(cols.opposing_results)}, `
        + `map_name = ${sqlLiteral(cols.map_name)}, `
        + `mode = ${sqlLiteral(cols.mode)}, `
        + `platform = ${sqlLiteral(cols.platform)}, `
        + `match_format = ${sqlLiteral(cols.match_format)}, `
        + `rounds_count = ${sqlLiteral(cols.rounds_count)}, `
        + `duration_seconds = ${sqlLiteral(cols.duration_seconds)}, `
        + `score_a = ${sqlLiteral(cols.score_a)}, `
        + `score_b = ${sqlLiteral(cols.score_b)} `
        + `WHERE match_id = ${sqlLiteral(row.match_id)}`,
      );
      canonicalUpdates += 1;

      matchRefs.push({ id: row.match_id, ref: opaqueMatchRef(row.match_id) });
      opaqueStmts.push(
        `INSERT OR IGNORE INTO match_opaque_references (reference, reference_kind, entity_id) VALUES (${sqlLiteral(opaqueMatchRef(row.match_id))}, 'match', ${sqlLiteral(row.match_id)})`,
      );

      const proj = projectCanonicalMatch(row.match_id, row.revision, record, row.date_sort_key, participantFilterStats);
      if (proj.status === 'unconfirmed') {
        unconfirmedMatches += 1;
        continue;
      }

      // Delete any stale rows for this match_id before upserting current revision
      contribStmts.push(`DELETE FROM match_statistics_contributions WHERE match_id = ${sqlLiteral(row.match_id)}`);
      for (const c of proj.contributions) {
        projectedContributions += 1;
        distinctPersonIds.add(c.person_id);
        contribStmts.push(
          `INSERT INTO match_statistics_contributions (`
          + `match_id, revision, person_id, contribution_json, `
          + `kills, deaths, assists, result, team_number, damage, rounds_played, adr, `
          + `headshot_kills, hs_percent, kast_percent, kast_numerator, kast_denominator, `
          + `rating, rating_version, shots_fired, shots_hit, s_acc_percent, `
          + `historical_eligible, strict_eligible, date_sort_key, stats_source, calc_method, `
          + `source_evidence_ref, metrics_coverage`
          + `) VALUES (`
          + `${sqlLiteral(c.match_id)}, ${sqlLiteral(c.revision)}, ${sqlLiteral(c.person_id)}, ${sqlLiteral(c.contribution_json)}, `
          + `${sqlLiteral(c.kills)}, ${sqlLiteral(c.deaths)}, ${sqlLiteral(c.assists)}, ${sqlLiteral(c.result)}, ${sqlLiteral(c.team_number)}, `
          + `${sqlLiteral(c.damage)}, ${sqlLiteral(c.rounds_played)}, ${sqlLiteral(c.adr)}, `
          + `${sqlLiteral(c.headshot_kills)}, ${sqlLiteral(c.hs_percent)}, ${sqlLiteral(c.kast_percent)}, `
          + `${sqlLiteral(c.kast_numerator)}, ${sqlLiteral(c.kast_denominator)}, `
          + `${sqlLiteral(c.rating)}, ${sqlLiteral(c.rating_version)}, ${sqlLiteral(c.shots_fired)}, ${sqlLiteral(c.shots_hit)}, ${sqlLiteral(c.s_acc_percent)}, `
          + `${sqlLiteral(c.historical_eligible)}, ${sqlLiteral(c.strict_eligible)}, ${sqlLiteral(c.date_sort_key)}, `
          + `${sqlLiteral(c.stats_source)}, ${sqlLiteral(c.calc_method)}, ${sqlLiteral(c.source_evidence_ref)}, ${sqlLiteral(c.metrics_coverage)}`
          + `)`,
        );
      }
    }

    await flushBatches();
  }

  // Also backfill opaque profile references for all distinct participants
  const partPeopleRows = await d1.rows('SELECT DISTINCT person_id FROM match_participations');
  for (const r of partPeopleRows) {
    if (typeof r.person_id === 'string' && r.person_id) distinctPersonIds.add(r.person_id);
  }
  if (isApply) {
    const profileStmts = [...distinctPersonIds].map(pid =>
      `INSERT OR IGNORE INTO match_opaque_references (reference, reference_kind, entity_id) VALUES (${sqlLiteral(opaqueProfileRef(pid))}, 'profile', ${sqlLiteral(pid)})`,
    );
    while (profileStmts.length > 0) {
      await d1.execBatch(profileStmts.splice(0, 40));
    }

    // Drain match_outbox: current revision -> delivered, stale revisions -> superseded
    await d1.query(
      `UPDATE match_outbox SET state = 'delivered' `
      + `WHERE state = 'pending' AND EXISTS (`
      + `SELECT 1 FROM match_canonical_records c WHERE c.match_id = match_outbox.match_id AND c.revision = match_outbox.revision`
      + `)`,
    );
    await d1.query(
      `UPDATE match_outbox SET state = 'superseded' `
      + `WHERE state = 'pending' AND NOT EXISTS (`
      + `SELECT 1 FROM match_canonical_records c WHERE c.match_id = match_outbox.match_id AND c.revision = match_outbox.revision`
      + `)`,
    );
  }

  // Independent readback verification
  let verification = {};
  if (isApply) {
    const counts = (await d1.rows(`
      SELECT
        (SELECT COUNT(*) FROM match_canonical_records) AS canonical_matches,
        (SELECT COUNT(*) FROM match_canonical_revisions) AS canonical_revisions,
        (SELECT COUNT(*) FROM match_participations) AS participations,
        (SELECT COUNT(*) FROM match_import_receipts) AS receipts_total,
        (SELECT COUNT(*) FROM match_import_receipts WHERE disposition = 'quarantined') AS receipts_quarantined,
        (SELECT COUNT(*) FROM match_source_associations) AS source_associations,
        (SELECT COUNT(*) FROM match_statistics_contributions) AS contributions_total,
        (SELECT COUNT(*) FROM match_statistics_contributions WHERE historical_eligible = 1) AS contributions_historical_eligible,
        (SELECT COUNT(*) FROM match_statistics_contributions WHERE strict_eligible = 1) AS contributions_strict_eligible,
        (SELECT COUNT(*) FROM match_statistics_contributions WHERE adr IS NOT NULL) AS adr_count,
        (SELECT COUNT(*) FROM match_statistics_contributions WHERE hs_percent IS NOT NULL) AS hs_count,
        (SELECT COUNT(*) FROM match_statistics_contributions WHERE kast_percent IS NOT NULL) AS kast_count,
        (SELECT COUNT(*) FROM match_statistics_contributions WHERE rating IS NOT NULL) AS rating_count,
        (SELECT COUNT(*) FROM match_statistics_contributions WHERE s_acc_percent IS NOT NULL) AS s_acc_count,
        (SELECT COUNT(*) FROM match_statistics_contributions WHERE damage IS NOT NULL) AS damage_count,
        (SELECT COUNT(*) FROM match_statistics_contributions WHERE headshot_kills IS NOT NULL) AS headshot_kills_count,
        (SELECT COUNT(*) FROM match_statistics_contributions WHERE shots_fired IS NOT NULL) AS shots_fired_count,
        (SELECT COUNT(*) FROM match_canonical_records WHERE score_a IS NOT NULL AND score_b IS NOT NULL) AS canonical_score_confirmed,
        (SELECT COUNT(*) FROM match_canonical_records WHERE outcome IN ('win','draw','loss')) AS canonical_outcome_known,
        (SELECT COUNT(*) FROM match_canonical_records WHERE opposing_results = 1) AS canonical_opposing_results,
        (SELECT COUNT(*) FROM match_opaque_references WHERE reference_kind = 'match') AS opaque_match_refs,
        (SELECT COUNT(*) FROM match_opaque_references WHERE reference_kind = 'profile') AS opaque_profile_refs,
        (SELECT COUNT(*) FROM match_outbox WHERE state = 'pending') AS outbox_pending,
        (SELECT COUNT(*) FROM match_outbox WHERE state = 'delivered') AS outbox_delivered,
        (SELECT COUNT(*) FROM match_outbox WHERE state = 'superseded') AS outbox_superseded
    `))[0];

    const ctrlRows = await d1.rows(`
      SELECT
        c.match_id, c.score_a, c.score_b, c.outcome, c.match_format,
        (SELECT COUNT(*) FROM match_statistics_contributions s WHERE s.match_id = c.match_id) AS participants,
        (SELECT COUNT(*) FROM match_statistics_contributions s WHERE s.match_id = c.match_id AND s.adr IS NOT NULL) AS adr_present,
        (SELECT COUNT(*) FROM match_statistics_contributions s WHERE s.match_id = c.match_id AND s.hs_percent IS NOT NULL) AS hs_present,
        (SELECT COUNT(*) FROM match_statistics_contributions s WHERE s.match_id = c.match_id AND s.kast_percent IS NOT NULL) AS kast_present,
        (SELECT COUNT(*) FROM match_statistics_contributions s WHERE s.match_id = c.match_id AND s.rating IS NOT NULL) AS rating_present,
        (SELECT COUNT(*) FROM match_statistics_contributions s WHERE s.match_id = c.match_id AND s.s_acc_percent IS NOT NULL) AS s_acc_present
      FROM match_canonical_records c
      LEFT JOIN match_source_associations a ON a.match_id = c.match_id
      WHERE a.source_record_id LIKE '%73759741%' OR c.record_json LIKE '%73759741%'
      LIMIT 1
    `);

    const eqpRecent = await d1.rows(
      "EXPLAIN QUERY PLAN SELECT match_id FROM match_canonical_records WHERE statistical_scope = 'unknown' AND historical_eligibility = 'eligible' ORDER BY date_sort_key DESC LIMIT 20",
    );
    const eqpPerson = await d1.rows(
      "EXPLAIN QUERY PLAN SELECT adr, hs_percent, kast_percent, rating FROM match_statistics_contributions WHERE person_id = 'sample' ORDER BY date_sort_key DESC LIMIT 20",
    );

    verification = {
      counts,
      controlMatch: ctrlRows[0] ?? null,
      explainQueryPlan: {
        recentByScope: eqpRecent.map(r => r.detail),
        byPersonDate: eqpPerson.map(r => r.detail),
      },
    };
  }

  const counts = verification?.counts ?? {};
  const cm = verification?.controlMatch ?? null;
  const projectionOk = !isApply || (
    Number(counts.contributions_total ?? 0) > 0
    && cm !== null
    && Number(cm.participants ?? 0) === 4
    && Number(cm.adr_present ?? 0) === 4
    && Number(cm.hs_present ?? 0) === 4
    && Number(cm.kast_present ?? 0) === 4
    && Number(cm.rating_present ?? 0) === 4
  );

  process.stdout.write(`${JSON.stringify({
    status: !isApply ? 'dry_run_ok' : (projectionOk ? 'applied_and_verified' : 'projection_verification_failed'),
    target: { name: DEFAULT_TARGET_NAME, id: DEFAULT_TARGET_ID },
    totalCanonicalMatchesInD1: totalMatches,
    processedMatches,
    canonicalUpdatesPlannedOrApplied: canonicalUpdates,
    projectedContributions,
    distinctProfiles: distinctPersonIds.size,
    unconfirmedMatches,
    participantFilterStats,
    migrationReport,
    verification,
  }, null, 2)}\n`);

  if (!projectionOk) {
    throw new Error(`projection_verification_failed:contributions=${counts.contributions_total ?? 0},ctrl_participants=${cm?.participants ?? 0}`);
  }
}

const isCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  main().catch(err => {
    process.stderr.write(`d1_0023_backfill_failed=${err instanceof Error ? err.message.slice(0, 240) : 'unknown'}\n`);
    process.exitCode = 1;
  });
}
