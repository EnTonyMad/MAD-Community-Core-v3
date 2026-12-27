import { createHash } from 'node:crypto';
import { appendFile, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PINNED_SNAPSHOT_COMMIT = '11fa8732999ce740c31ab9695f6e232713368242';
export const PINNED_SNAPSHOT_PATH = 'snapshots/dev-d1/20261130T035922Z-46350353773/snapshot.json';
export const PINNED_SNAPSHOT_SHA256 = '282763eb15429e99c5f8ffd5639515580b1ebe1c20c426dda54023f7dd7a512e';
export const PINNED_SOURCE_ID = `EnTonyMad/MAD-Community-Core@${PINNED_SNAPSHOT_COMMIT}/${PINNED_SNAPSHOT_PATH}`;
export const MANDATORY_PROVIDER_SOURCES = Object.freeze([
  Object.freeze({
    path: 'data/cstracker/2026-11-26/normalized.json',
    sha256: '9a0d52825f1140ff5444f9bd40cd08a9a437d132e1537d58249a7bc244c9cddc',
    provider: 'cstracker',
  }),
]);

const sha256 = value => createHash('sha256').update(value).digest('hex');

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonNegInt(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  }
  return undefined;
}

function nonNegReal(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  }
  return undefined;
}

function percentReal(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100) return value;
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/%$/, '').trim();
    if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
      const n = Number(cleaned);
      return Number.isFinite(n) && n >= 0 && n <= 100 ? n : undefined;
    }
  }
  return undefined;
}

function inferPrecision(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'unknown';
  if (Number.isInteger(value)) return 'integer';
  const s = String(value);
  const dot = s.indexOf('.');
  if (dot === -1) return 'integer';
  return `decimal-${s.length - dot - 1}`;
}

function precisionDigits(precision) {
  if (precision === 'integer') return 0;
  const m = /^decimal-(\d+)$/.exec(String(precision));
  return m ? Number(m[1]) : null;
}

function areRoundingEquivalent(aVal, aPrec, bVal, bPrec) {
  if (typeof aVal !== 'number' || typeof bVal !== 'number' || !Number.isFinite(aVal) || !Number.isFinite(bVal)) return false;
  if (aVal === bVal) return true;
  const da = precisionDigits(aPrec);
  const db = precisionDigits(bPrec);
  if (da === null || db === null) return false;
  if (da !== db) {
    const coarse = Math.min(da, db);
    const fineVal = da > db ? aVal : bVal;
    const coarseVal = da > db ? bVal : aVal;
    const factor = 10 ** coarse;
    return Math.round((fineVal + Number.EPSILON) * factor) / factor === coarseVal;
  }
  return Math.abs(aVal - bVal) <= 1e-9;
}

function providerPrecedence(provider, matchPrimaryProvider) {
  const p = String(provider || '').toLowerCase();
  const primary = String(matchPrimaryProvider || '').toLowerCase();
  if (primary && p === primary) return 0;
  switch (p) {
    case 'cstracker': return 1;
    case 'scope': return 2;
    case 'csstats': return 3;
    case 'faceit': return 4;
    case 'leetify': return 5;
    default: return 9;
  }
}

function normalizeResult(value) {
  if (typeof value !== 'string') return undefined;
  const v = value.trim().toLowerCase();
  if (v === 'win' || v === 'won' || v === 'w' || v === 'victory') return 'win';
  if (v === 'loss' || v === 'lost' || v === 'l' || v === 'defeat') return 'loss';
  if (v === 'draw' || v === 'tie' || v === 'd') return 'draw';
  if (v === 'unknown') return 'unknown';
  return undefined;
}

function normalizeTeamNumber(value) {
  const n = nonNegInt(value);
  return n === 1 || n === 2 ? n : undefined;
}

function kdaKey(k, d, a) {
  const kn = nonNegInt(k);
  const dn = nonNegInt(d);
  const an = nonNegInt(a);
  if (kn === undefined || dn === undefined || an === undefined) return null;
  return `${kn}/${dn}/${an}`;
}

function parseKdaString(value) {
  if (typeof value !== 'string') return {};
  const match = value.trim().match(/^(\d+)\s*[/:|-]\s*(\d+)\s*[/:|-]\s*(\d+)$/);
  if (!match) return {};
  return { kills: Number(match[1]), deaths: Number(match[2]), assists: Number(match[3]) };
}

function collectRawPlayers(m) {
  const direct = m.players ?? m.participants ?? m.scoreboard ?? m.rows ?? m.player_stats ?? m.playerStats ?? m.members;
  if (Array.isArray(direct) && direct.length > 0) return direct;
  // Leetify *.matches.json stores player stat objects in array `m.stats`
  if (Array.isArray(m.stats) && m.stats.length > 0 && isPlainObject(m.stats[0])) return m.stats;
  const collected = [];
  const pushTeamPlayers = (arr, teamHint) => {
    if (!Array.isArray(arr)) return;
    for (const p of arr) {
      if (isPlainObject(p)) {
        collected.push(p.team_number === undefined && p.teamNumber === undefined && teamHint
          ? { ...p, team_number: teamHint }
          : p);
      }
    }
  };
  if (Array.isArray(m.teams)) {
    m.teams.forEach((team, idx) => {
      if (isPlainObject(team)) {
        const list = team.players ?? team.participants ?? team.roster ?? team.rows;
        pushTeamPlayers(list, idx === 0 ? 1 : idx === 1 ? 2 : undefined);
      }
    });
  } else if (isPlainObject(m.teams)) {
    const keys = Object.keys(m.teams);
    keys.forEach((k, idx) => {
      const val = m.teams[k];
      if (Array.isArray(val)) pushTeamPlayers(val, idx === 0 ? 1 : idx === 1 ? 2 : undefined);
      else if (isPlainObject(val)) pushTeamPlayers(val.players ?? val.participants ?? val.roster, idx === 0 ? 1 : idx === 1 ? 2 : undefined);
    });
  }
  if (Array.isArray(m.sides)) {
    m.sides.forEach((side, idx) => {
      if (isPlainObject(side)) pushTeamPlayers(side.players ?? side.participants ?? side.rows, idx === 0 ? 1 : idx === 1 ? 2 : undefined);
    });
  }
  pushTeamPlayers(m.team_a_players ?? m.team1_players ?? m.teamAPlayers ?? m.team1Players, 1);
  pushTeamPlayers(m.team_b_players ?? m.team2_players ?? m.teamBPlayers ?? m.team2Players, 2);
  if (isPlainObject(m.stats) && Array.isArray(m.stats.players)) pushTeamPlayers(m.stats.players);
  return collected;
}

function firstDefined(...vals) {
  for (const v of vals) if (v !== undefined && v !== null) return v;
  return undefined;
}

function shouldSkipSourcePath(sourcePath) {
  const lower = String(sourcePath || '').toLowerCase();
  return lower.endsWith('.meta.json')
    || lower.includes('excluded-not-mad')
    || lower.includes('incomplete-conflicts-held')
    || lower.includes('cstracker-unresolved')
    || lower.includes('roster-current.json')
    || lower.includes('checkpoint.json')
    || lower.includes('manifest.json')
    || lower.includes('baseline-verification')
    || lower.includes('reconciliation-output')
    || lower.includes('local-import-test')
    || lower.includes('-errors.json')
    || lower.includes('scope-checkpoint')
    || lower.includes('scope-faceit-gate')
    || lower.includes('scope-faceit-small-batch');
}

function unwrapPreservationEnvelope(doc) {
  if (!isPlainObject(doc)) return doc;
  // Many phase2/sources/*.json files wrap the payload inside { preservation_format, kind, original_sha256, data }
  if (doc.data !== undefined && (doc.preservation_format !== undefined || doc.original_sha256 !== undefined || doc.kind !== undefined)) {
    return doc.data;
  }
  return doc;
}

function parseEpochMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value.trim());
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function normalizeMapName(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  return v || null;
}

function parseSourceRefs(m) {
  const refs = [];
  const raw = m.source_refs ?? m.sourceRefs;
  if (Array.isArray(raw)) {
    for (const r of raw) {
      if (typeof r === 'string' && r.includes(':')) {
        const idx = r.indexOf(':');
        refs.push({ provider: r.slice(0, idx).trim().toLowerCase(), id: r.slice(idx + 1).trim() });
      } else if (isPlainObject(r) && r.provider && (r.provider_match_id ?? r.providerMatchId ?? r.id)) {
        refs.push({
          provider: String(r.provider).trim().toLowerCase(),
          id: String(r.provider_match_id ?? r.providerMatchId ?? r.id).trim(),
        });
      }
    }
  }
  if (m.data_source && m.data_source_match_id) {
    refs.push({
      provider: String(m.data_source).trim().toLowerCase(),
      id: String(m.data_source_match_id).trim(),
    });
  }
  return refs;
}

/**
 * Extracts normalized match objects from all real MAD 2.2 historical provider formats:
 * - CSTracker normalized.json & cstracker-mad-matches.jsonl
 * - phase2/*-detail-additions.jsonl & scope-match-details.jsonl (players[].additional)
 * - phase2/sources/*.json ({ preservation_format, data })
 * - data/leetify-sync/*.matches.json (m.stats[]) & *.json ({ rows: [...] })
 * - data/csstats-vlodymad-38-structured.json & checkpoints/exurew_full_checkpoint_backup.json (uppercase K/D/A/ADR/HS/SACC/KAST/RATING)
 */
export function extractProviderMatches(sourceDoc, sourcePath = 'unknown') {
  if (!sourceDoc || shouldSkipSourcePath(sourcePath)) return [];
  const unwrapped = unwrapPreservationEnvelope(sourceDoc);
  if (!unwrapped) return [];
  const defaultProvider = (isPlainObject(unwrapped) && typeof unwrapped.provider === 'string' && unwrapped.provider.trim())
    ? unwrapped.provider.trim().toLowerCase()
    : inferProviderFromPath(sourcePath);

  const rawList = Array.isArray(unwrapped)
    ? unwrapped
    : isPlainObject(unwrapped) && Array.isArray(unwrapped.matches)
      ? unwrapped.matches
      : isPlainObject(unwrapped) && Array.isArray(unwrapped.entries)
        ? unwrapped.entries
        : isPlainObject(unwrapped) && Array.isArray(unwrapped.items)
          ? unwrapped.items
          : isPlainObject(unwrapped) && Array.isArray(unwrapped.records)
            ? unwrapped.records
            : isPlainObject(unwrapped) && Array.isArray(unwrapped.rows)
              ? unwrapped.rows
              : isPlainObject(unwrapped) && Array.isArray(unwrapped.results)
                ? unwrapped.results
                : isPlainObject(unwrapped) && collectRawPlayers(unwrapped).length > 0
                  ? [unwrapped]
                  : [];

  const normalized = [];
  for (const m of rawList) {
    if (!isPlainObject(m)) continue;
    const provider = (typeof firstDefined(m.provider, m.source) === 'string' && String(firstDefined(m.provider, m.source)).trim()
      ? String(firstDefined(m.provider, m.source)).trim().toLowerCase()
      : defaultProvider) || 'unknown';
    const rawId = firstDefined(m.provider_match_id, m.providerMatchId, m.source_match_id, m.sourceMatchId, m.data_source_match_id, m.matchId, m.match_id, m.id);
    const providerMatchId = rawId !== undefined ? String(rawId).trim().replace(/^(cstracker|csstats|faceit|scope|leetify):/i, '') : '';
    const mapRaw = firstDefined(m.map, m.map_name, m.mapName);
    const mapName = normalizeMapName(mapRaw);
    const startedAtMs = parseEpochMs(firstDefined(m.started_at_epoch, m.started_at, m.startedAt, m.finished_at, m.date, m.played_on));
    const fmtRaw = firstDefined(m.format, m.matchFormat, m.match_format);
    const matchFormat = typeof fmtRaw === 'string' ? fmtRaw.trim() : null;
    const sourceRefs = parseSourceRefs(m);

    let score = null;
    const sA = nonNegInt(firstDefined(m.score_a, m.scoreA, m.team1Score, m.score?.sides?.[0]?.score, m.team_scores?.[0]?.score, m.team_scores?.[0], m.teams?.[0]?.score));
    const sB = nonNegInt(firstDefined(m.score_b, m.scoreB, m.team2Score, m.score?.sides?.[1]?.score, m.team_scores?.[1]?.score, m.team_scores?.[1], m.teams?.[1]?.score));
    if (sA !== undefined && sB !== undefined) {
      score = { status: 'confirmed', sides: [{ score: sA }, { score: sB }] };
    } else if (typeof m.score === 'string') {
      const pair = m.score.trim().match(/^(\d+)\s*[:-]\s*(\d+)$/);
      if (pair) score = { status: 'confirmed', sides: [{ score: Number(pair[1]) }, { score: Number(pair[2]) }] };
    }

    const rawPlayers = collectRawPlayers(m);
    const players = rawPlayers.filter(isPlainObject).map(p => {
      // Unwrap nested stat containers: statistics, stats, metrics, additional (phase2/scope/leetify), source_values
      const st = Object.assign(
        {},
        isPlainObject(p.source_values) ? p.source_values : {},
        isPlainObject(p.additional) ? p.additional : {},
        isPlainObject(p.metrics) ? p.metrics : {},
        isPlainObject(p.stats) ? p.stats : {},
        isPlainObject(p.statistics) ? p.statistics : {},
      );
      const steamRaw = firstDefined(p.steam_id64, p.steamId64, p.steam_id, p.steamId, p.steam64_id, p.player?.steam_id64, p.player?.steamId);
      const steamStr = steamRaw !== undefined ? String(steamRaw).trim() : '';
      const memberIdRaw = firstDefined(p.member_id, p.memberId);
      const memberId = typeof memberIdRaw === 'string' && memberIdRaw.trim() ? memberIdRaw.trim() : null;
      const nickRaw = firstDefined(p.observed_nick, p.canonical_nick, p.nickname, p.name, p.playerName, p.player_name, p.player?.nickname, p.player?.name);
      const nickname = typeof nickRaw === 'string' ? nickRaw.trim() : null;

      const kdaFromStr = parseKdaString(firstDefined(p.kda, st.kda, p.kda_cell_text));
      const kills = nonNegInt(firstDefined(p.kills, p.K, p.k, st.kills, st.total_kills, st.K, st.k, kdaFromStr.kills));
      const deaths = nonNegInt(firstDefined(p.deaths, p.D, p.d, st.deaths, st.total_deaths, st.D, st.d, kdaFromStr.deaths));
      const assists = nonNegInt(firstDefined(p.assists, p.A, p.a, st.assists, st.total_assists, st.A, st.a, kdaFromStr.assists));
      const damage = nonNegInt(firstDefined(p.damage, p.total_damage, st.damage, st.total_damage));
      const roundsPlayed = nonNegInt(firstDefined(p.rounds_played, p.roundsPlayed, p.rounds, st.rounds_played, st.roundsPlayed, st.rounds));
      const headshotKills = nonNegInt(firstDefined(p.headshot_kills, p.headshotKills, p.hs_kills, st.headshot_kills, st.headshotKills, st.hs_kills, st.total_hs_kills));
      const shotsFired = nonNegInt(firstDefined(p.shots_fired, p.shotsFired, st.shots_fired, st.shotsFired));
      const shotsHit = nonNegInt(firstDefined(p.shots_hit, p.shotsHit, st.shots_hit, st.shotsHit));

      const adr = nonNegReal(firstDefined(
        p.adr, p.ADR, p.avg_damage, p.avgDamage, p.damage_per_round,
        st.adr, st.ADR, st.avg_damage, st.avgDamage, st.damage_per_round, st.dpr,
      ));
      const hsPercent = percentReal(firstDefined(
        p.hs_percent, p.hsPercent, p.hs_pct, p.hsPct, p.hs_rate, p.hsRate, p.headshot_percent, p.headshotPercent, p.hs, p.HS,
        st.hs_percent, st.hsPercent, st.hs_pct, st.hsPct, st.hs_rate, st.hsRate, st.headshot_percent, st.headshotPercent, st.hs, st.HS,
      ));
      const kastPercent = percentReal(firstDefined(
        p.kast_percent, p.kastPercent, p.kast_pct, p.kastPct, p.kast, p.KAST,
        st.kast_percent, st.kastPercent, st.kast_pct, st.kastPct, st.kast, st.KAST,
      ));
      const ratingRawVal = firstDefined(
        isPlainObject(p.rating) ? p.rating.value : p.rating,
        isPlainObject(st.rating) ? st.rating.value : st.rating,
        p.RATING, p.hltv_rating, p.hltvRating, p.rating2, p.rating_2, p.hltv, p.leetify_rating,
        st.RATING, st.hltv_rating, st.hltvRating, st.rating2, st.rating_2, st.hltv, st.leetify_rating,
      );
      const ratingRaw = nonNegReal(ratingRawVal);
      const ratingVersionRaw = firstDefined(
        isPlainObject(p.rating) ? p.rating.version : undefined,
        isPlainObject(st.rating) ? st.rating.version : undefined,
        p.rating_version, p.ratingVersion, st.rating_version, st.ratingVersion,
      );
      const ratingVersion = typeof ratingVersionRaw === 'string' && ratingVersionRaw.trim() ? ratingVersionRaw.trim() : null;
      const ratingMethodRaw = firstDefined(
        isPlainObject(p.rating) ? p.rating.method : undefined,
        isPlainObject(st.rating) ? st.rating.method : undefined,
      );
      const ratingMethod = typeof ratingMethodRaw === 'string' && ratingMethodRaw.trim() ? ratingMethodRaw.trim() : `${provider}-rating`;
      const sAccRaw = firstDefined(
        p.s_acc, p.sAcc, p.s_acc_percent, p.sAccPercent, p.sacc, p.SACC,
        st.s_acc, st.sAcc, st.s_acc_percent, st.sAccPercent, st.sacc, st.SACC,
      );
      const sAccPercent = percentReal(sAccRaw);
      const result = normalizeResult(firstDefined(p.result, st.result));
      const teamNumber = normalizeTeamNumber(firstDefined(p.team_number, p.teamNumber, p.team, st.team_number));
      return {
        provider,
        sourcePath,
        providerMatchId,
        steamId: /^\d{17}$/.test(steamStr) ? steamStr : null,
        memberId,
        nickname,
        kills,
        deaths,
        assists,
        damage,
        roundsPlayed,
        headshotKills,
        shotsFired,
        shotsHit,
        adr,
        hsPercent,
        kastPercent,
        rating: ratingRaw !== undefined ? { value: ratingRaw, method: ratingMethod, version: ratingVersion } : null,
        sAccPercent,
        result,
        teamNumber,
      };
    });

    normalized.push({
      provider,
      sourcePath,
      providerMatchId,
      sourceRefs,
      startedAtMs,
      mapName,
      matchFormat,
      score,
      players,
    });
  }
  return normalized;
}

function inferProviderFromPath(path) {
  const lower = String(path || '').toLowerCase();
  if (lower.includes('cstracker')) return 'cstracker';
  if (lower.includes('csstats')) return 'csstats';
  if (lower.includes('faceit')) return 'faceit';
  if (lower.includes('scope')) return 'scope';
  if (lower.includes('leetify')) return 'leetify';
  return 'unknown';
}

function isConfirmedSteamForSAcc(player) {
  // Only allow S.ACC when SteamID64 is explicitly present and matches a confirmed roster binding.
  return Boolean(player?.steamId && player.steamVerified === true);
}

/**
 * Pure deterministic builder converting pinned MAD 2.2 snapshot + all confirmed provider files
 * into the exact `{ sourceId, entries: [...] }` contract expected by `mad22-extended-enrichment-once.mjs`.
 *
 * Guarantees:
 * - Resolves matches ONLY from existing snapshot matches / match_source_refs.
 * - Uses ONLY existing confirmed personId mappings (passed via `personRefByLegacyMemberId` / `personRefBySteamId`).
 * - Never fabricates primary components (damage, roundsPlayed, headshotKills, kast.numerator) from rounded percentages.
 * - Never guesses on ambiguous/duplicate K/D/A matches (fails closed).
 * - Preserves individual MAD-vs-MAD results via `opposingResults: true` + match `outcome: 'unknown'`.
 * - Tags unverified S.ACC with `confidence: 'unverified'` so the writer fails closed without blocking ADR/HS%/KAST/Rating.
 */
export function buildExtendedEnrichmentPayload({
  snapshotTables,
  providerSources = [],
  sourceId,
  personRefByLegacyMemberId = new Map(),
  personRefBySteamId = new Map(),
  suppressedDigests = new Set(),
}) {
  const matches = Array.isArray(snapshotTables?.matches) ? snapshotTables.matches : [];
  const participants = Array.isArray(snapshotTables?.match_participants) ? snapshotTables.match_participants : [];
  const sourceRefs = Array.isArray(snapshotTables?.match_source_refs) ? snapshotTables.match_source_refs : [];

  // Index participants by snapshot match_id
  const partsByMatchId = new Map();
  for (const part of participants) {
    if (!part || typeof part.match_id !== 'string') continue;
    const list = partsByMatchId.get(part.match_id) ?? [];
    list.push(part);
    partsByMatchId.set(part.match_id, list);
  }

  // Index provider_match_id -> snapshot match_id
  const snapshotMatchByProviderRef = new Map();
  for (const ref of sourceRefs) {
    if (!ref || typeof ref.provider !== 'string' || !ref.provider_match_id || !ref.match_id) continue;
    snapshotMatchByProviderRef.set(`${ref.provider.trim().toLowerCase()}\u0000${String(ref.provider_match_id).trim()}`, ref.match_id);
  }

  // Index snapshot matches by map for safe unique timestamp+SteamID64 cross-linking
  const snapByMap = new Map();
  for (const m of matches) {
    if (!m || typeof m.id !== 'string') continue;
    const mapKey = normalizeMapName(m.map_name ?? m.map);
    const ms = parseEpochMs(m.started_at);
    if (!mapKey || ms === null) continue;
    const steamSet = new Set(
      (partsByMatchId.get(m.id) ?? [])
        .map(p => (typeof p.steam_id64 === 'string' && /^\d{17}$/.test(p.steam_id64.trim()) ? p.steam_id64.trim() : null))
        .filter(Boolean),
    );
    const list = snapByMap.get(mapKey) ?? [];
    list.push({ id: m.id, ms, steamSet });
    snapByMap.set(mapKey, list);
  }

  // Extract provider matches and resolve to snapshot match_id
  const providerDocsBySnapshotMatch = new Map();
  const perSource = new Map();
  const ensureSrcStats = path => {
    let st = perSource.get(path);
    if (!st) {
      st = { extracted: 0, matchedByRef: 0, matchedByCrossLink: 0, unmatched: 0 };
      perSource.set(path, st);
    }
    return st;
  };
  const sourceStats = {
    providerFilesScanned: providerSources.length,
    providerMatchesExtracted: 0,
    providerMatchesMatched: 0,
    providerMatchesUnmatched: 0,
  };

  for (const src of providerSources) {
    const extracted = extractProviderMatches(src.data, src.path);
    if (extracted.length === 0) continue;
    const srcStat = ensureSrcStats(src.path);
    srcStat.extracted += extracted.length;
    sourceStats.providerMatchesExtracted += extracted.length;

    for (const pm of extracted) {
      let snapMatchId = pm.providerMatchId
        ? snapshotMatchByProviderRef.get(`${pm.provider}\u0000${pm.providerMatchId}`) ?? null
        : null;
      let matchMethod = snapMatchId ? 'ref' : null;

      if (!snapMatchId && Array.isArray(pm.sourceRefs)) {
        for (const sr of pm.sourceRefs) {
          const hit = snapshotMatchByProviderRef.get(`${sr.provider}\u0000${sr.id}`);
          if (hit) { snapMatchId = hit; matchMethod = 'ref'; break; }
        }
      }

      // Unique cross-link by map + timestamp (±10 min) + >=2 shared confirmed SteamID64s (never ambiguous!)
      if (!snapMatchId && pm.mapName && pm.startedAtMs !== null) {
        const pmSteams = new Set(pm.players.map(pl => pl.steamId).filter(Boolean));
        if (pmSteams.size >= 2) {
          const candidates = (snapByMap.get(pm.mapName) ?? []).filter(c => {
            if (Math.abs(c.ms - pm.startedAtMs) > 600_000) return false;
            let shared = 0;
            for (const s of pmSteams) if (c.steamSet.has(s)) shared += 1;
            return shared >= 2;
          });
          if (candidates.length === 1) {
            snapMatchId = candidates[0].id;
            matchMethod = 'crosslink';
          }
        }
      }

      if (!snapMatchId) {
        srcStat.unmatched += 1;
        sourceStats.providerMatchesUnmatched += 1;
        continue;
      }

      if (matchMethod === 'ref') srcStat.matchedByRef += 1;
      else srcStat.matchedByCrossLink += 1;
      sourceStats.providerMatchesMatched += 1;

      const existing = providerDocsBySnapshotMatch.get(snapMatchId) ?? [];
      existing.push(pm);
      providerDocsBySnapshotMatch.set(snapMatchId, existing);
    }
  }

  const isSuppressed = (memberId, steamId) => {
    if (memberId && suppressedDigests.has(`legacy-source-id:${sha256(memberId)}`)) return true;
    if (steamId && suppressedDigests.has(`steam-id64:${sha256(steamId)}`)) return true;
    return false;
  };

  const identityMethods = { bySteamId: 0, byMemberId: 0, rejectedNoIdentity: 0, rejectedSteamMismatch: 0 };
  const metricResolution = {
    exactMatch: { adr: 0, hsPercent: 0, kast: 0, rating: 0 },
    roundingEquivalent: { adr: 0, hsPercent: 0, kast: 0, rating: 0 },
    authoritativePreferred: { adr: 0, hsPercent: 0, kast: 0, rating: 0 },
    sameProviderConflict: { adr: 0, hsPercent: 0, kast: 0, rating: 0 },
  };
  const controlSnapMatchIdEarly = snapshotMatchByProviderRef.get('cstracker\u000073759741') ?? null;
  const controlObsDiag = {};
  const recordControlObs = (provKey, provider, method, precision, resolution) => {
    const slot = controlObsDiag[provKey] ?? {
      totalObservations: 0,
      exactMatch: 0,
      roundingEquivalent: 0,
      authoritativePreferred: 0,
      sameProviderConflict: 0,
      providers: new Set(),
      methods: new Set(),
      precisions: new Set(),
    };
    slot.totalObservations += 1;
    if (resolution && resolution in slot) slot[resolution] += 1;
    if (provider) slot.providers.add(provider);
    if (method) slot.methods.add(method);
    if (precision) slot.precisions.add(precision);
    controlObsDiag[provKey] = slot;
  };
  const controlEvidenceByOutParticipant = new WeakMap();
  const entries = [];
  let matchesWithScore = 0;
  let matchesWithExtendedMetrics = 0;
  let opposingMatches = 0;
  let sAccTaggedUnverified = 0;

  for (const m of matches) {
    if (!m || typeof m.id !== 'string') continue;
    const isControlMatch = controlSnapMatchIdEarly !== null && m.id === controlSnapMatchIdEarly;
    const matchPrimaryProvider = typeof m.data_source === 'string' && m.data_source.trim()
      ? m.data_source.trim().toLowerCase()
      : (isControlMatch ? 'cstracker' : '');
    const snapParts = partsByMatchId.get(m.id) ?? [];
    const providerDocs = [...(providerDocsBySnapshotMatch.get(m.id) ?? [])].sort((a, b) => {
      const pa = providerPrecedence(a.provider, matchPrimaryProvider);
      const pb = providerPrecedence(b.provider, matchPrimaryProvider);
      if (pa !== pb) return pa - pb;
      const aNorm = a.sourcePath === 'data/cstracker/2026-11-26/normalized.json' ? 0 : 1;
      const bNorm = b.sourcePath === 'data/cstracker/2026-11-26/normalized.json' ? 0 : 1;
      if (aNorm !== bNorm) return aNorm - bNorm;
      return String(a.sourcePath || '').localeCompare(String(b.sourcePath || ''));
    });

    const entry = {
      sourceId,
      sourceRecordId: m.id,
      evidenceRef: `mad22-ext:${m.id}`,
    };

    // Match-level score from pinned snapshot (fallback to confirmed provider score)
    const sA = nonNegInt(m.score_a);
    const sB = nonNegInt(m.score_b);
    if (sA !== undefined && sB !== undefined) {
      entry.score = { status: 'confirmed', sides: [{ score: sA }, { score: sB }] };
      matchesWithScore += 1;
    } else {
      const scoreDoc = providerDocs.find(d => d.score);
      if (scoreDoc) {
        entry.score = scoreDoc.score;
        matchesWithScore += 1;
      }
    }

    if (typeof m.mode === 'string' && m.mode.trim()) {
      entry.mode = m.mode.trim().toLowerCase();
    }
    const formatDoc = providerDocs.find(d => d.matchFormat);
    if (formatDoc) entry.matchFormat = formatDoc.matchFormat;

    // Build per-participant enrichment matched strictly to existing confirmed personId
    const participantResults = new Set();
    const outParticipants = [];
    const seenPerson = new Set();
    let matchHasExtended = false;

    for (const part of snapParts) {
      const memberId = typeof part.member_id === 'string' ? part.member_id : '';
      const steamId = typeof part.steam_id64 === 'string' ? part.steam_id64 : '';
      if (isSuppressed(memberId, steamId)) continue;
      const personId = (memberId && personRefByLegacyMemberId.get(memberId))
        || (steamId && personRefBySteamId.get(steamId))
        || null;
      const dedupeKey = personId || (steamId ? `steam:${steamId}` : memberId ? `legacy:${memberId}` : null);
      if (!dedupeKey || seenPerson.has(dedupeKey)) continue;
      seenPerson.add(dedupeKey);

      const pOut = personId
        ? { personId }
        : {
            ...(steamId ? { steamId } : {}),
            ...(memberId ? { legacyMemberId: memberId } : {}),
          };
      if (isControlMatch) {
        controlEvidenceByOutParticipant.set(pOut, {
          kills: nonNegInt(part.kills),
          deaths: nonNegInt(part.deaths),
          assists: nonNegInt(part.assists),
          hasExactSteam: false,
          cstrackerControlVerified: false,
          hasCanonicalPerson: Boolean(personId),
          snapNick: typeof firstDefined(part.observed_nick, part.nickname, part.name) === 'string'
            ? String(firstDefined(part.observed_nick, part.nickname, part.name)).trim().toLowerCase()
            : null,
        });
      }
      const pResult = normalizeResult(part.result);
      if (pResult) {
        pOut.result = pResult;
        if (pResult === 'win' || pResult === 'draw' || pResult === 'loss') participantResults.add(pResult);
      }
      const teamNum = normalizeTeamNumber(part.team_number);
      if (teamNum) pOut.teamNumber = teamNum;

      const statsOut = {};
      const provOut = {};

      for (const pDoc of providerDocs) {
        // Strict identity matching ONLY: confirmed SteamID64 or confirmed member_id (never K/D/A-only!).
        let matched = null;
        let steamVerified = false;

        if (steamId) {
          const bySteam = pDoc.players.filter(pl => pl.steamId === steamId);
          if (bySteam.length === 1) {
            matched = bySteam[0];
            steamVerified = true;
            identityMethods.bySteamId += 1;
          }
        }
        if (!matched && memberId) {
          const byMember = pDoc.players.filter(pl => pl.memberId === memberId);
          if (byMember.length === 1) {
            const candidate = byMember[0];
            if (candidate.steamId && steamId && candidate.steamId !== steamId) {
              identityMethods.rejectedSteamMismatch += 1;
              continue;
            }
            matched = candidate;
            steamVerified = Boolean(steamId && candidate.steamId && candidate.steamId === steamId);
            identityMethods.byMemberId += 1;
          }
        }
        if (!matched) {
          identityMethods.rejectedNoIdentity += 1;
          continue;
        }
        if (isControlMatch && steamVerified) {
          const ev = controlEvidenceByOutParticipant.get(pOut);
          if (ev) {
            ev.hasExactSteam = true;
            if (pDoc.provider === 'cstracker' && String(pDoc.providerMatchId) === '73759741') {
              ev.cstrackerControlVerified = true;
            }
          }
        }

        if (!pOut.matchNickname && matched.nickname) pOut.matchNickname = matched.nickname;
        if (!pOut.result && matched.result) {
          pOut.result = matched.result;
          if (matched.result === 'win' || matched.result === 'draw' || matched.result === 'loss') {
            participantResults.add(matched.result);
          }
        }
        if (!pOut.teamNumber && matched.teamNumber) pOut.teamNumber = matched.teamNumber;

        const baseProv = {
          source: pDoc.sourcePath,
          provider: pDoc.provider,
          sourceRecordId: pDoc.providerMatchId,
          evidenceRef: `${pDoc.provider}:${pDoc.providerMatchId}`,
          sourceReported: true,
        };

        // Primary exact components (only when explicitly present)
        for (const f of ['damage', 'roundsPlayed', 'headshotKills', 'shotsFired', 'shotsHit']) {
          if (matched[f] !== undefined && statsOut[f] === undefined) {
            statsOut[f] = matched[f];
            matchHasExtended = true;
          }
        }

        const recordRoundedMetric = (statKey, provKey, value) => {
          const precision = inferPrecision(value);
          const method = `${pDoc.provider}-${provKey}`;
          const obs = { ...baseProv, rawValue: value, kind: 'source-reported-rounded', precision, method, confidence: 'confirmed' };
          const existingProv = provOut[provKey];
          if (existingProv && existingProv.confidence === 'ambiguous') {
            existingProv.competingObservations = [...(existingProv.competingObservations ?? []), obs];
            if (isControlMatch) recordControlObs(provKey, obs.provider, method, precision, 'sameProviderConflict');
            return;
          }
          if (statsOut[statKey] === undefined) {
            statsOut[statKey] = value;
            provOut[provKey] = obs;
            matchHasExtended = true;
            if (isControlMatch) recordControlObs(provKey, obs.provider, method, precision, null);
            return;
          }
          const existingVal = statsOut[statKey];
          const existingPrec = existingProv?.precision ?? inferPrecision(existingVal);
          const existingProvider = existingProv?.provider ?? '';
          const existingMethod = existingProv?.method ?? `${existingProvider}-${provKey}`;

          if (existingVal === value) {
            metricResolution.exactMatch[provKey] += 1;
            if (isControlMatch) recordControlObs(provKey, obs.provider, method, precision, 'exactMatch');
            return;
          }
          if (areRoundingEquivalent(existingVal, existingPrec, value, precision)) {
            metricResolution.roundingEquivalent[provKey] += 1;
            if (existingProv) {
              existingProv.alternateObservations = [...(existingProv.alternateObservations ?? []), obs];
            }
            if (isControlMatch) recordControlObs(provKey, obs.provider, method, precision, 'roundingEquivalent');
            return;
          }
          if (existingProvider && existingProvider !== obs.provider) {
            // Different provider/method: providerDocs are sorted by authoritative precedence.
            // Preserve the authoritative scalar and record the alternate observation with full provenance.
            metricResolution.authoritativePreferred[provKey] += 1;
            if (existingProv) {
              existingProv.alternateObservations = [...(existingProv.alternateObservations ?? []), obs];
            }
            if (isControlMatch) recordControlObs(provKey, obs.provider, method, precision, 'authoritativePreferred');
            return;
          }
          // True same-provider/method conflict beyond rounding equivalence: fail closed!
          metricResolution.sameProviderConflict[provKey] += 1;
          const firstObs = existingProv ?? { ...baseProv, rawValue: existingVal, kind: 'source-reported-rounded', precision: existingPrec, method: existingMethod, confidence: 'confirmed' };
          delete statsOut[statKey];
          provOut[provKey] = {
            kind: 'unknown',
            confidence: 'ambiguous',
            competingObservations: [firstObs, obs],
          };
          if (isControlMatch) recordControlObs(provKey, obs.provider, method, precision, 'sameProviderConflict');
        };

        if (matched.adr !== undefined) recordRoundedMetric('adr', 'adr', matched.adr);
        if (matched.hsPercent !== undefined) recordRoundedMetric('hsPercent', 'hsPercent', matched.hsPercent);
        if (matched.kastPercent !== undefined) recordRoundedMetric('kastPercent', 'kast', matched.kastPercent);
        if (matched.rating) {
          const ratingPrecision = inferPrecision(matched.rating.value);
          const ratingObs = {
            ...baseProv,
            rawValue: matched.rating.value,
            kind: 'source-reported-rounded',
            precision: ratingPrecision,
            method: matched.rating.method,
            version: matched.rating.version ?? null,
            confidence: 'confirmed',
          };
          if (provOut.rating?.confidence === 'ambiguous') {
            provOut.rating.competingObservations = [...(provOut.rating.competingObservations ?? []), ratingObs];
            if (isControlMatch) recordControlObs('rating', ratingObs.provider, ratingObs.method, ratingPrecision, 'sameProviderConflict');
          } else if (!statsOut.rating) {
            statsOut.rating = matched.rating;
            provOut.rating = ratingObs;
            matchHasExtended = true;
            if (isControlMatch) recordControlObs('rating', ratingObs.provider, ratingObs.method, ratingPrecision, null);
          } else if (statsOut.rating.value === matched.rating.value && statsOut.rating.method === matched.rating.method) {
            metricResolution.exactMatch.rating += 1;
            if (isControlMatch) recordControlObs('rating', ratingObs.provider, ratingObs.method, ratingPrecision, 'exactMatch');
          } else if (statsOut.rating.method !== matched.rating.method || provOut.rating?.provider !== ratingObs.provider) {
            metricResolution.authoritativePreferred.rating += 1;
            if (provOut.rating) {
              provOut.rating.alternateObservations = [...(provOut.rating.alternateObservations ?? []), ratingObs];
            }
            if (isControlMatch) recordControlObs('rating', ratingObs.provider, ratingObs.method, ratingPrecision, 'authoritativePreferred');
          } else if (areRoundingEquivalent(statsOut.rating.value, provOut.rating?.precision ?? inferPrecision(statsOut.rating.value), matched.rating.value, ratingPrecision)) {
            metricResolution.roundingEquivalent.rating += 1;
            if (provOut.rating) {
              provOut.rating.alternateObservations = [...(provOut.rating.alternateObservations ?? []), ratingObs];
            }
            if (isControlMatch) recordControlObs('rating', ratingObs.provider, ratingObs.method, ratingPrecision, 'roundingEquivalent');
          } else {
            metricResolution.sameProviderConflict.rating += 1;
            const firstObs = provOut.rating;
            delete statsOut.rating;
            provOut.rating = {
              kind: 'unknown',
              confidence: 'ambiguous',
              competingObservations: [firstObs, ratingObs],
            };
            if (isControlMatch) recordControlObs('rating', ratingObs.provider, ratingObs.method, ratingPrecision, 'sameProviderConflict');
          }
        }
        // S.ACC: fail closed if SteamID64 is not verified for this row
        if (matched.sAccPercent !== undefined && statsOut.sAccPercent === undefined) {
          const verified = isConfirmedSteamForSAcc({ steamId: matched.steamId, steamVerified });
          const sAccPrecision = inferPrecision(matched.sAccPercent);
          const sAccMethod = `${pDoc.provider}-sAcc`;
          if (verified) {
            statsOut.sAccPercent = matched.sAccPercent;
            provOut.sAcc = { ...baseProv, rawValue: matched.sAccPercent, kind: 'source-reported-rounded', method: sAccMethod, precision: sAccPrecision, confidence: 'confirmed' };
            matchHasExtended = true;
          } else {
            sAccTaggedUnverified += 1;
            provOut.sAcc = { ...baseProv, rawValue: matched.sAccPercent, kind: 'source-reported-rounded', method: sAccMethod, precision: sAccPrecision, confidence: 'unverified' };
          }
        }
      }

      if (Object.keys(provOut).length > 0) {
        statsOut.metricProvenance = Object.fromEntries(Object.entries(provOut).filter(([, v]) => v !== undefined));
      }
      if (Object.keys(statsOut).length > 0) {
        pOut.statistics = statsOut;
      }

      if (pOut.result || pOut.teamNumber || pOut.matchNickname || pOut.statistics) {
        outParticipants.push(pOut);
      }
    }

    if (matchHasExtended) matchesWithExtendedMetrics += 1;

    // Never collapse MAD-vs-MAD opposing results into a single global win/loss
    if (participantResults.has('win') && participantResults.has('loss')) {
      entry.opposingResults = true;
      entry.outcome = 'unknown';
      opposingMatches += 1;
    } else if (participantResults.size === 1) {
      entry.outcome = [...participantResults][0];
    } else {
      entry.outcome = 'unknown';
    }

    const confirmedWithResult = outParticipants.filter(p => p.result === 'win' || p.result === 'draw' || p.result === 'loss').length;
    entry.historicalEligibility = confirmedWithResult >= 2 ? 'eligible' : 'unknown';

    if (outParticipants.length > 0) {
      const sortKey = p => String(p.personId ?? p.steamId ?? p.legacyMemberId ?? '');
      outParticipants.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
      entry.participants = outParticipants;
    }

    if (entry.score || entry.outcome !== 'unknown' || entry.historicalEligibility === 'eligible' || (entry.participants && entry.participants.length > 0)) {
      entries.push(entry);
    }
  }

  entries.sort((a, b) => `${a.sourceId}\0${a.sourceRecordId}`.localeCompare(`${b.sourceId}\0${b.sourceRecordId}`));

  const payload = { sourceId, entries };
  const jsonBytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const payloadSha256 = sha256(jsonBytes);

  let adrCount = 0;
  let hsCount = 0;
  let kastCount = 0;
  let ratingCount = 0;
  let sAccConfirmedCount = 0;
  for (const e of entries) {
    for (const p of e.participants ?? []) {
      const s = p.statistics;
      if (!s) continue;
      if (typeof s.adr === 'number') adrCount += 1;
      if (typeof s.hsPercent === 'number') hsCount += 1;
      if (typeof s.kastPercent === 'number') kastCount += 1;
      if (s.rating && typeof s.rating.value === 'number') ratingCount += 1;
      if (typeof s.sAccPercent === 'number') sAccConfirmedCount += 1;
    }
  }

  const EXPECTED_CONTROL = [
    { nick: 'dd', kills: 12, deaths: 10, assists: 6, adr: 76.5, hs: 50, kast: 76, rating: 1.20 },
    { nick: 'en_tony', kills: 14, deaths: 8, assists: 6, adr: 92.7, hs: 36, kast: 71, rating: 1.37 },
    { nick: 'koval', kills: 12, deaths: 6, assists: 1, adr: 62.3, hs: 42, kast: 94, rating: 1.38 },
    { nick: 'thrillz', kills: 11, deaths: 11, assists: 6, adr: 83.3, hs: 73, kast: 76, rating: 1.15 },
  ];
  const controlSnapMatchId = snapshotMatchByProviderRef.get('cstracker\u000073759741') ?? null;
  const controlEntry = controlSnapMatchId ? entries.find(e => e.sourceRecordId === controlSnapMatchId) ?? null : null;
  const controlParts = controlEntry?.participants ?? [];
  const usedControlIndices = new Set();
  const controlGateDiagnostics = {
    expectedParticipantCount: EXPECTED_CONTROL.length,
    perMetricMatched: { adr: 0, hsPercent: 0, kast: 0, rating: 0 },
    exactValuesMatched: 0,
    reasonCounts: {
      exactFullMatch: 0,
      aliasDisagreement: 0,
      identityMissingOrMismatch: 0,
      numericMismatch: 0,
      evidenceMissing: 0,
    },
  };
  let allControlTuplesVerified = Boolean(controlEntry && controlParts.length === EXPECTED_CONTROL.length);
  if (controlEntry) {
    for (const exp of EXPECTED_CONTROL) {
      // Bind privately by exact Steam/CSTracker-verified participant row + pinned snapshot K/D/A.
      // Never use nickname or K/D/A alone as identity; nickname differences are recorded only as aliasDisagreement.
      const boundIdx = controlParts.findIndex((p, i) => {
        if (usedControlIndices.has(i)) return false;
        const ev = controlEvidenceByOutParticipant.get(p);
        if (!ev) return false;
        return ev.kills === exp.kills && ev.deaths === exp.deaths && ev.assists === exp.assists;
      });
      if (boundIdx === -1) {
        controlGateDiagnostics.reasonCounts.evidenceMissing += 1;
        allControlTuplesVerified = false;
        continue;
      }
      usedControlIndices.add(boundIdx);
      const p = controlParts[boundIdx];
      const ev = controlEvidenceByOutParticipant.get(p);
      const identityOk = Boolean(ev && ev.hasExactSteam && ev.cstrackerControlVerified);
      if (!identityOk) {
        controlGateDiagnostics.reasonCounts.identityMissingOrMismatch += 1;
        allControlTuplesVerified = false;
      }
      const nickSource = ev?.snapNick || (typeof p.matchNickname === 'string' ? p.matchNickname.trim().toLowerCase() : null);
      if (nickSource && nickSource !== exp.nick) {
        controlGateDiagnostics.reasonCounts.aliasDisagreement += 1;
      }
      const adrOk = p.statistics?.adr === exp.adr;
      const hsOk = p.statistics?.hsPercent === exp.hs;
      const kastOk = p.statistics?.kastPercent === exp.kast;
      const ratingOk = p.statistics?.rating?.value === exp.rating;
      if (adrOk) { controlGateDiagnostics.perMetricMatched.adr += 1; controlGateDiagnostics.exactValuesMatched += 1; }
      if (hsOk) { controlGateDiagnostics.perMetricMatched.hsPercent += 1; controlGateDiagnostics.exactValuesMatched += 1; }
      if (kastOk) { controlGateDiagnostics.perMetricMatched.kast += 1; controlGateDiagnostics.exactValuesMatched += 1; }
      if (ratingOk) { controlGateDiagnostics.perMetricMatched.rating += 1; controlGateDiagnostics.exactValuesMatched += 1; }
      if (!(adrOk && hsOk && kastOk && ratingOk)) {
        controlGateDiagnostics.reasonCounts.numericMismatch += 1;
        allControlTuplesVerified = false;
      } else if (identityOk) {
        controlGateDiagnostics.reasonCounts.exactFullMatch += 1;
      }
    }
  } else {
    controlGateDiagnostics.reasonCounts.evidenceMissing = EXPECTED_CONTROL.length;
    allControlTuplesVerified = false;
  }
  const expectedValuesVerified = allControlTuplesVerified;
  const observationDiagnostics = Object.fromEntries(
    Object.entries(controlObsDiag).map(([k, v]) => [k, {
      totalObservations: v.totalObservations,
      exactMatch: v.exactMatch,
      roundingEquivalent: v.roundingEquivalent,
      authoritativePreferred: v.authoritativePreferred,
      sameProviderConflict: v.sameProviderConflict,
      providers: [...v.providers].sort(),
      methods: [...v.methods].sort(),
      precisions: [...v.precisions].sort(),
    }]),
  );
  const controlMatch = controlEntry
    ? {
        found: true,
        score: controlEntry.score ? `${controlEntry.score.sides[0].score}:${controlEntry.score.sides[1].score}` : null,
        format: controlEntry.matchFormat ?? null,
        outcome: controlEntry.outcome ?? null,
        participants: controlParts.length,
        adrPresent: controlParts.filter(p => typeof p.statistics?.adr === 'number').length,
        hsPresent: controlParts.filter(p => typeof p.statistics?.hsPercent === 'number').length,
        kastPresent: controlParts.filter(p => typeof p.statistics?.kastPercent === 'number').length,
        ratingPresent: controlParts.filter(p => typeof p.statistics?.rating?.value === 'number').length,
        sAccPresent: controlParts.filter(p => typeof p.statistics?.sAccPercent === 'number').length,
        expectedValuesVerified,
        controlGateDiagnostics,
        observationDiagnostics,
      }
    : { found: false, expectedValuesVerified: false, controlGateDiagnostics, observationDiagnostics };

  return {
    payload,
    jsonBytes,
    payloadSha256,
    summary: {
      ...sourceStats,
      sourceId,
      snapshotMatches: matches.length,
      entriesBuilt: entries.length,
      matchesWithScore,
      matchesWithExtendedMetrics,
      opposingMatches,
      identityMethods,
      metricResolution,
      perSource: Object.fromEntries(perSource.entries()),
      coverage: {
        adr: adrCount,
        hsPercent: hsCount,
        kastPercent: kastCount,
        rating: ratingCount,
        sAccConfirmed: sAccConfirmedCount,
        sAccUnverified: sAccTaggedUnverified,
      },
      sAccTaggedUnverified,
      controlMatch,
      payloadSha256,
    },
  };
}

async function listJsonFiles(dir, baseDir = dir) {
  const results = [];
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return results; }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      results.push(...await listJsonFiles(full, baseDir));
    } else if (e.isFile() && /\.(json|jsonl|ndjson)$/i.test(e.name)) {
      results.push({ full, rel: full.slice(baseDir.length + 1) });
    }
  }
  return results.sort((a, b) => a.rel.localeCompare(b.rel));
}

function parseSourceFileText(raw, relPath) {
  if (/\.(jsonl|ndjson)$/i.test(relPath)) {
    const rows = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try { rows.push(JSON.parse(trimmed)); } catch { /* skip malformed line */ }
    }
    return rows;
  }
  return JSON.parse(raw);
}

function inspectSchemaKeys(providerSources) {
  const shapes = [];
  for (const src of providerSources) {
    const list = Array.isArray(src.data)
      ? src.data
      : isPlainObject(src.data) && Array.isArray(src.data.matches)
        ? src.data.matches
        : isPlainObject(src.data) && Array.isArray(src.data.items)
          ? src.data.items
          : [];
    const sampleMatch = list.find(isPlainObject);
    const samplePlayers = sampleMatch ? collectRawPlayers(sampleMatch) : [];
    const samplePlayer = samplePlayers.find(isPlainObject);
    const sampleStats = samplePlayer && (isPlainObject(samplePlayer.statistics) ? samplePlayer.statistics : isPlainObject(samplePlayer.stats) ? samplePlayer.stats : isPlainObject(samplePlayer.metrics) ? samplePlayer.metrics : null);
    shapes.push({
      path: src.path,
      topKeys: isPlainObject(src.data) ? Object.keys(src.data).slice(0, 12) : ['<array>'],
      matchKeys: sampleMatch ? Object.keys(sampleMatch).slice(0, 16) : [],
      playerCountInSample: samplePlayers.length,
      playerKeys: samplePlayer ? Object.keys(samplePlayer).slice(0, 20) : [],
      statsKeys: sampleStats ? Object.keys(sampleStats).slice(0, 20) : [],
    });
  }
  return shapes;
}

async function main() {
  const snapshotPath = process.env.MAD22_SNAPSHOT_FILE;
  const sourcesDir = process.env.MAD22_SOURCES_DIR;
  const outputDir = process.env.RUNNER_TEMP || tmpdir();
  const sourceId = process.env.MAD22_SOURCE_ID || PINNED_SOURCE_ID;
  if (!snapshotPath) throw new Error('MAD22_SNAPSHOT_FILE missing');

  const snapshotBytes = await readFile(snapshotPath);
  const snapshotSha = sha256(snapshotBytes);
  const enforceSnapshotPin = process.env.MAD22_SKIP_SNAPSHOT_PIN !== '1';
  if (enforceSnapshotPin && snapshotSha !== PINNED_SNAPSHOT_SHA256) {
    throw new Error('snapshot_sha256_mismatch');
  }
  const snapshotDoc = JSON.parse(snapshotBytes.toString('utf8'));
  const snapshotTables = snapshotDoc?.tables;
  if (!snapshotTables || !Array.isArray(snapshotTables.matches) || !Array.isArray(snapshotTables.match_participants)) {
    throw new Error('snapshot tables invalid');
  }

  const providerSources = [];
  if (sourcesDir) {
    const files = await listJsonFiles(sourcesDir);
    for (const f of files) {
      const info = await stat(f.full);
      if (!info.isFile()) continue;
      try {
        const raw = await readFile(f.full, 'utf8');
        providerSources.push({ path: f.rel, data: parseSourceFileText(raw, f.rel) });
      } catch {
        // Ignore unparseable non-match JSON files safely
      }
    }
  }

  // Enforce mandatory provider sources when running with pinned snapshot
  if (enforceSnapshotPin) {
    for (const req of MANDATORY_PROVIDER_SOURCES) {
      if (!providerSources.some(s => s.path === req.path)) {
        throw new Error(`missing_mandatory_source:${req.path}`);
      }
    }
  }

  // Optional crosswalk maps provided via private RUNNER_TEMP JSON file (never committed to Git)
  const personRefByLegacyMemberId = new Map();
  const personRefBySteamId = new Map();
  const suppressedDigests = new Set();
  if (process.env.MAD_CROSSWALK_FILE) {
    const cw = JSON.parse(await readFile(process.env.MAD_CROSSWALK_FILE, 'utf8'));
    if (isPlainObject(cw.byLegacyMemberId)) {
      for (const [k, v] of Object.entries(cw.byLegacyMemberId)) if (typeof v === 'string') personRefByLegacyMemberId.set(k, v);
    }
    if (isPlainObject(cw.bySteamId)) {
      for (const [k, v] of Object.entries(cw.bySteamId)) if (typeof v === 'string') personRefBySteamId.set(k, v);
    }
    if (Array.isArray(cw.suppressedDigests)) {
      for (const d of cw.suppressedDigests) if (typeof d === 'string') suppressedDigests.add(d);
    }
  }

  const built = buildExtendedEnrichmentPayload({
    snapshotTables,
    providerSources,
    sourceId,
    personRefByLegacyMemberId,
    personRefBySteamId,
    suppressedDigests,
  });

  const schemaShapes = inspectSchemaKeys(providerSources);
  const cm = built.summary.controlMatch;
  const controlGateOk = Boolean(
    cm?.found
    && cm.participants >= 4
    && cm.adrPresent >= 4
    && cm.hsPresent >= 4
    && cm.kastPresent >= 4
    && cm.ratingPresent >= 4
    && cm.expectedValuesVerified === true,
  );

  process.stdout.write(`${JSON.stringify({
    status: controlGateOk ? 'payload_built' : 'payload_rejected_control_gate',
    ...built.summary,
    controlGateOk,
    ...(controlGateOk ? {} : { schemaShapes }),
  }, null, 2)}\n`);

  if (process.env.MAD22_SKIP_CONTROL_GATE !== '1' && !controlGateOk) {
    throw new Error('control_match_missing_required_extended_metrics');
  }

  const expectedSha = (process.env.MAD_EXPECTED_PAYLOAD_SHA256 || '').trim().toLowerCase();
  if (expectedSha) {
    if (!/^[a-f0-9]{64}$/.test(expectedSha)) throw new Error('expected_payload_sha256_invalid');
    if (built.payloadSha256 !== expectedSha) throw new Error('generated_payload_sha256_mismatch');
  }

  const dir = await mkdtemp(join(outputDir, 'mad-ext-built-'));
  const file = join(dir, 'entries-payload.json');
  try {
    await writeFile(file, built.jsonBytes, { flag: 'wx', mode: 0o600 });
    if (process.env.GITHUB_OUTPUT) {
      await appendFile(process.env.GITHUB_OUTPUT, `dir=${dir}\nfile=${file}\nsha256=${built.payloadSha256}\n`);
    }
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
}

const isCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  main().catch(error => {
    process.stderr.write(`payload_build_failed=${error instanceof Error ? error.message.slice(0, 140) : 'unknown'}\n`);
    process.exitCode = 1;
  });
}
