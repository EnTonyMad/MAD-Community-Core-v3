import { createHash } from 'node:crypto';
import { appendFile, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PINNED_SNAPSHOT_COMMIT = '11fa8732999ce740c31ab9695f6e232713368242';
export const PINNED_SNAPSHOT_PATH = 'snapshots/dev-d1/20261130T035922Z-46350353773/snapshot.json';
export const PINNED_SNAPSHOT_SHA256 = '282763eb15429e99c5f8ffd5639515580b1ebe1c20c426dda54023f7dd7a512e';
export const PINNED_SOURCE_ID = `EnTonyMad/MAD-Community-Core@${PINNED_SNAPSHOT_COMMIT}/${PINNED_SNAPSHOT_PATH}`;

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

/**
 * Extracts normalized match objects from diverse historical provider files
 * (CSTracker { provider, matches: [...] }, CSStats, FACEIT, SCOPE, Leetify, arrays).
 */
export function extractProviderMatches(sourceDoc, sourcePath = 'unknown') {
  if (!sourceDoc) return [];
  const defaultProvider = (isPlainObject(sourceDoc) && typeof sourceDoc.provider === 'string' && sourceDoc.provider.trim())
    ? sourceDoc.provider.trim().toLowerCase()
    : inferProviderFromPath(sourcePath);

  const rawList = Array.isArray(sourceDoc)
    ? sourceDoc
    : isPlainObject(sourceDoc) && Array.isArray(sourceDoc.matches)
      ? sourceDoc.matches
      : isPlainObject(sourceDoc) && Array.isArray(sourceDoc.entries)
        ? sourceDoc.entries
        : isPlainObject(sourceDoc) && Array.isArray(sourceDoc.items)
          ? sourceDoc.items
          : [];

  const normalized = [];
  for (const m of rawList) {
    if (!isPlainObject(m)) continue;
    const provider = (typeof m.provider === 'string' && m.provider.trim() ? m.provider.trim().toLowerCase() : defaultProvider) || 'unknown';
    const providerMatchId = String(m.provider_match_id ?? m.providerMatchId ?? m.matchId ?? m.match_id ?? m.id ?? '').trim();
    const mapName = typeof (m.map ?? m.map_name ?? m.mapName) === 'string'
      ? String(m.map ?? m.map_name ?? m.mapName).trim()
      : null;
    const matchFormat = typeof (m.format ?? m.matchFormat ?? m.match_format) === 'string'
      ? String(m.format ?? m.matchFormat ?? m.match_format).trim()
      : null;

    let score = null;
    const sA = nonNegInt(m.score_a ?? m.scoreA ?? m.team1Score ?? m.score?.sides?.[0]?.score);
    const sB = nonNegInt(m.score_b ?? m.scoreB ?? m.team2Score ?? m.score?.sides?.[1]?.score);
    if (sA !== undefined && sB !== undefined) {
      score = { status: 'confirmed', sides: [{ score: sA }, { score: sB }] };
    } else if (typeof m.score === 'string') {
      const pair = m.score.trim().match(/^(\d+)\s*[:-]\s*(\d+)$/);
      if (pair) score = { status: 'confirmed', sides: [{ score: Number(pair[1]) }, { score: Number(pair[2]) }] };
    }

    const rawPlayers = Array.isArray(m.players)
      ? m.players
      : Array.isArray(m.participants)
        ? m.participants
        : Array.isArray(m.scoreboard)
          ? m.scoreboard
          : Array.isArray(m.rows)
            ? m.rows
            : [];

    const players = rawPlayers.filter(isPlainObject).map(p => {
      const steamId = typeof (p.steam_id64 ?? p.steamId64 ?? p.steam_id ?? p.steamId) === 'string'
        ? String(p.steam_id64 ?? p.steamId64 ?? p.steam_id ?? p.steamId).trim()
        : null;
      const nickname = typeof (p.nickname ?? p.name ?? p.playerName ?? p.player_name) === 'string'
        ? String(p.nickname ?? p.name ?? p.playerName ?? p.player_name).trim()
        : null;
      const kills = nonNegInt(p.kills ?? p.k ?? p.statistics?.kills);
      const deaths = nonNegInt(p.deaths ?? p.d ?? p.statistics?.deaths);
      const assists = nonNegInt(p.assists ?? p.a ?? p.statistics?.assists);
      const damage = nonNegInt(p.damage ?? p.total_damage ?? p.statistics?.damage);
      const roundsPlayed = nonNegInt(p.rounds_played ?? p.roundsPlayed ?? p.rounds ?? p.statistics?.roundsPlayed);
      const headshotKills = nonNegInt(p.headshot_kills ?? p.headshotKills ?? p.hs_kills ?? p.statistics?.headshotKills);
      const shotsFired = nonNegInt(p.shots_fired ?? p.shotsFired ?? p.statistics?.shotsFired);
      const shotsHit = nonNegInt(p.shots_hit ?? p.shotsHit ?? p.statistics?.shotsHit);
      const adr = nonNegReal(p.adr ?? p.ADR ?? p.statistics?.adr);
      const hsPercent = percentReal(p.hs_percent ?? p.hsPercent ?? p.hs_pct ?? p.hs ?? p.HS ?? p.statistics?.hsPercent);
      const kastPercent = percentReal(p.kast_percent ?? p.kastPercent ?? p.kast_pct ?? p.kast ?? p.KAST ?? p.statistics?.kastPercent);
      const ratingRaw = isPlainObject(p.rating) ? nonNegReal(p.rating.value) : nonNegReal(p.rating ?? p.hltv_rating ?? p.hltvRating ?? p.statistics?.rating?.value);
      const ratingVersion = isPlainObject(p.rating) && typeof p.rating.version === 'string' && p.rating.version.trim()
        ? p.rating.version.trim()
        : typeof (p.rating_version ?? p.ratingVersion) === 'string' && String(p.rating_version ?? p.ratingVersion).trim()
          ? String(p.rating_version ?? p.ratingVersion).trim()
          : null;
      const ratingMethod = isPlainObject(p.rating) && typeof p.rating.method === 'string' && p.rating.method.trim()
        ? p.rating.method.trim()
        : `${provider}-rating`;
      const sAccRaw = p.s_acc ?? p.sAcc ?? p.s_acc_percent ?? p.sAccPercent ?? p.statistics?.sAccPercent;
      const sAccPercent = percentReal(sAccRaw);
      const result = normalizeResult(p.result);
      const teamNumber = normalizeTeamNumber(p.team_number ?? p.teamNumber ?? p.team);
      return {
        provider,
        sourcePath,
        providerMatchId,
        steamId: steamId && /^\d{17}$/.test(steamId) ? steamId : null,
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

  // Index extracted provider matches by `${provider}\0${providerMatchId}`
  const providerMatchesByKey = new Map();
  const sourceStats = {
    providerFilesScanned: providerSources.length,
    providerMatchesExtracted: 0,
    providerMatchesMatched: 0,
    providerMatchesUnmatched: 0,
  };
  for (const src of providerSources) {
    const extracted = extractProviderMatches(src.data, src.path);
    sourceStats.providerMatchesExtracted += extracted.length;
    for (const pm of extracted) {
      if (!pm.providerMatchId) continue;
      const key = `${pm.provider}\u0000${pm.providerMatchId}`;
      const list = providerMatchesByKey.get(key) ?? [];
      list.push(pm);
      providerMatchesByKey.set(key, list);
    }
  }

  // Reverse index: snapshot match_id -> array of matching provider match docs
  const providerDocsBySnapshotMatch = new Map();
  for (const [key, pmList] of providerMatchesByKey.entries()) {
    const snapMatchId = snapshotMatchByProviderRef.get(key);
    if (!snapMatchId) {
      sourceStats.providerMatchesUnmatched += pmList.length;
      continue;
    }
    sourceStats.providerMatchesMatched += pmList.length;
    const existing = providerDocsBySnapshotMatch.get(snapMatchId) ?? [];
    existing.push(...pmList);
    providerDocsBySnapshotMatch.set(snapMatchId, existing);
  }

  const isSuppressed = (memberId, steamId) => {
    if (memberId && suppressedDigests.has(`legacy-source-id:${sha256(memberId)}`)) return true;
    if (steamId && suppressedDigests.has(`steam-id64:${sha256(steamId)}`)) return true;
    return false;
  };

  const entries = [];
  let matchesWithScore = 0;
  let matchesWithExtendedMetrics = 0;
  let opposingMatches = 0;
  let sAccTaggedUnverified = 0;

  for (const m of matches) {
    if (!m || typeof m.id !== 'string') continue;
    const snapParts = partsByMatchId.get(m.id) ?? [];
    const providerDocs = providerDocsBySnapshotMatch.get(m.id) ?? [];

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
      const matchKda = kdaKey(part.kills, part.deaths, part.assists);
      if (!personId && matchKda) {
        pOut.matchKda = {
          kills: nonNegInt(part.kills),
          deaths: nonNegInt(part.deaths),
          assists: nonNegInt(part.assists),
        };
      }
      const pResult = normalizeResult(part.result);
      if (pResult) {
        pOut.result = pResult;
        if (pResult === 'win' || pResult === 'draw' || pResult === 'loss') participantResults.add(pResult);
      }
      const teamNum = normalizeTeamNumber(part.team_number);
      if (teamNum) pOut.teamNumber = teamNum;

      // Match provider player rows by confirmed SteamID64 first, then unique K/D/A agreement
      const targetKda = kdaKey(part.kills, part.deaths, part.assists);
      const statsOut = {};
      const provOut = {};

      for (const pDoc of providerDocs) {
        const bySteam = steamId ? pDoc.players.filter(pl => pl.steamId === steamId) : [];
        let matched = bySteam.length === 1 ? bySteam[0] : null;
        let steamVerified = Boolean(matched);
        if (!matched && targetKda) {
          const byKda = pDoc.players.filter(pl => kdaKey(pl.kills, pl.deaths, pl.assists) === targetKda);
          // Fail closed on ambiguous duplicate K/D/A rows in the same match
          if (byKda.length === 1) {
            matched = byKda[0];
            steamVerified = Boolean(steamId && matched.steamId && matched.steamId === steamId);
          }
        }
        if (!matched) continue;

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

        // Source-reported rounded metrics (never fabricate primary numerators/denominators)
        if (matched.adr !== undefined) {
          if (statsOut.adr === undefined) {
            statsOut.adr = matched.adr;
            provOut.adr = { ...baseProv, rawValue: matched.adr, kind: 'source-reported-rounded', precision: 'decimal-1', confidence: 'confirmed' };
            matchHasExtended = true;
          } else if (statsOut.adr !== matched.adr) {
            provOut.adr = provOut.adr ?? { kind: 'source-reported-rounded' };
            provOut.adr.competingObservations = [
              ...(provOut.adr.competingObservations ?? []),
              { ...baseProv, rawValue: matched.adr, kind: 'source-reported-rounded', precision: 'decimal-1', confidence: 'confirmed' },
            ];
          }
        }
        if (matched.hsPercent !== undefined) {
          if (statsOut.hsPercent === undefined) {
            statsOut.hsPercent = matched.hsPercent;
            provOut.hsPercent = { ...baseProv, rawValue: matched.hsPercent, kind: 'source-reported-rounded', precision: 'integer', confidence: 'confirmed' };
            matchHasExtended = true;
          } else if (statsOut.hsPercent !== matched.hsPercent) {
            provOut.hsPercent.competingObservations = [
              ...(provOut.hsPercent.competingObservations ?? []),
              { ...baseProv, rawValue: matched.hsPercent, kind: 'source-reported-rounded', precision: 'integer', confidence: 'confirmed' },
            ];
          }
        }
        if (matched.kastPercent !== undefined) {
          if (statsOut.kastPercent === undefined) {
            statsOut.kastPercent = matched.kastPercent;
            provOut.kastPercent = undefined;
            provOut.kast = { ...baseProv, rawValue: matched.kastPercent, kind: 'source-reported-rounded', precision: 'integer', confidence: 'confirmed' };
            matchHasExtended = true;
          }
        }
        if (matched.rating) {
          if (!statsOut.rating) {
            statsOut.rating = matched.rating;
            provOut.rating = {
              ...baseProv,
              rawValue: matched.rating.value,
              kind: 'source-reported-rounded',
              method: matched.rating.method,
              version: matched.rating.version ?? null,
              confidence: 'confirmed',
            };
            matchHasExtended = true;
          }
        }
        // S.ACC: fail closed if SteamID64 is not verified for this row
        if (matched.sAccPercent !== undefined && statsOut.sAccPercent === undefined) {
          const verified = isConfirmedSteamForSAcc({ steamId: matched.steamId, steamVerified });
          if (verified) {
            statsOut.sAccPercent = matched.sAccPercent;
            provOut.sAcc = { ...baseProv, rawValue: matched.sAccPercent, kind: 'source-reported-rounded', confidence: 'confirmed' };
            matchHasExtended = true;
          } else {
            sAccTaggedUnverified += 1;
            provOut.sAcc = { ...baseProv, rawValue: matched.sAccPercent, kind: 'source-reported-rounded', confidence: 'unverified' };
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

    // Historical MAD 2.2 compatibility: >= 2 confirmed MAD members with known consistent result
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

  const controlSnapMatchId = snapshotMatchByProviderRef.get('cstracker\u000073759741') ?? null;
  const controlEntry = controlSnapMatchId ? entries.find(e => e.sourceRecordId === controlSnapMatchId) ?? null : null;
  const controlParts = controlEntry?.participants ?? [];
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
      }
    : { found: false };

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
    } else if (e.isFile() && e.name.endsWith('.json')) {
      results.push({ full, rel: full.slice(baseDir.length + 1) });
    }
  }
  return results.sort((a, b) => a.rel.localeCompare(b.rel));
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
    throw new Error(`snapshot_sha256_mismatch`);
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
        providerSources.push({ path: f.rel, data: JSON.parse(raw) });
      } catch {
        // Ignore unparseable non-match JSON files safely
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
    process.stdout.write(`${JSON.stringify({ status: 'payload_built', ...built.summary }, null, 2)}\n`);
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
