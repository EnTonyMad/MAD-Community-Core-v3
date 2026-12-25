import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TARGET_D1_NAME = 'mad-30-data-isolated';
const TARGET_D1_ID = '50d2ebda-2d58-4552-96c6-2dd7442fca1d';
const FIVESTACK_GRAPHQL_URL = 'https://api.5stack.gg/v1/graphql';
const WINDOW_SINCE = '2026-11-20T00:00:00Z';
const MAX_MATCHES = 50;

function pickRateLimitHeaders(headers) {
  const out = {};
  for (const [k, v] of headers.entries()) {
    const lk = k.toLowerCase();
    if (lk.includes('ratelimit') || lk === 'retry-after' || lk.startsWith('x-rate')) {
      out[lk] = v;
    }
  }
  return out;
}

function classifyGqlErrors(errors) {
  if (!Array.isArray(errors) || errors.length === 0) return 'none';
  const codes = [...new Set(errors.map(e => e?.extensions?.code).filter(c => typeof c === 'string'))];
  return codes.length > 0 ? codes.join(',') : 'unknown-graphql-error';
}

function nonNull(v) {
  return v !== null && v !== undefined;
}

function countBy(arr, fn) {
  return arr.filter(fn).length;
}

async function resolveOwnerSteamId(accountId, databaseId, cfToken) {
  const metaRes = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}`,
    { headers: { Authorization: `Bearer ${cfToken}`, Accept: 'application/json' } },
  );
  const meta = await metaRes.json();
  if (!metaRes.ok || meta?.success !== true || meta?.result?.name !== TARGET_D1_NAME || meta?.result?.uuid !== TARGET_D1_ID) {
    throw new Error('target_d1_identity_mismatch');
  }

  const sql = `
    SELECT l.subject AS steam_id
    FROM community_roster_members m
    JOIN community_external_account_links l
      ON l.person_ref = m.person_ref
    WHERE m.role_value = 'MAD DAD'
      AND m.membership_status = 'active'
      AND m.identity_status = 'confirmed'
      AND l.provider = 'steam'
      AND l.status = 'confirmed'
    LIMIT 2
  `;

  const qRes = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ sql }),
    },
  );
  const qJson = await qRes.json();
  if (!qRes.ok || qJson?.success !== true) {
    throw new Error(`d1_owner_lookup_failed_http_${qRes.status}`);
  }
  const rows = qJson?.result?.[0]?.results ?? [];
  if (rows.length !== 1) {
    throw new Error(`d1_owner_lookup_ambiguous_count_${rows.length}`);
  }
  const steamId = String(rows[0]?.steam_id ?? '').trim();
  if (!/^\d{17}$/.test(steamId)) {
    throw new Error('d1_owner_steam_id_invalid_format');
  }
  return steamId;
}

async function runFiveStackQuery(token, query, variables) {
  const res = await fetch(FIVESTACK_GRAPHQL_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ query, variables }),
  });
  const rateLimitHeaders = pickRateLimitHeaders(res.headers);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    return { httpStatus: res.status, rateLimitHeaders, json: null, parseError: true };
  }
  return { httpStatus: res.status, rateLimitHeaders, json, parseError: false };
}

export async function main() {
  const cfToken = process.env.CLOUDFLARE_API_TOKEN ?? '';
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID ?? '';
  const databaseId = process.env.MAD_D1_DATABASE_ID ?? '';
  const fivestackToken = process.env.FIVESTACK_API_TOKEN ?? '';

  const missing = [];
  if (!cfToken) missing.push('CLOUDFLARE_API_TOKEN');
  if (!accountId) missing.push('CLOUDFLARE_ACCOUNT_ID');
  if (databaseId !== TARGET_D1_ID) missing.push('MAD_D1_DATABASE_ID(exact)');
  if (!fivestackToken) missing.push('FIVESTACK_API_TOKEN');

  if (missing.length > 0) {
    console.log(JSON.stringify({
      ok: false,
      stage: 'env_check',
      missing,
    }));
    process.exitCode = 1;
    return;
  }

  const until = new Date().toISOString();
  const steamId = await resolveOwnerSteamId(accountId, databaseId, cfToken);

  const matchesQuery = `
    query OwnerWindowMatches($steamId: bigint!, $since: timestamptz!, $until: timestamptz!, $limit: Int!) {
      matches(
        where: {
          _or: [
            { effective_at: { _gte: $since, _lte: $until } }
            { created_at: { _gte: $since, _lte: $until } }
          ]
          lineups: { lineup_players: { steam_id: { _eq: $steamId } } }
        }
        order_by: [{ effective_at: asc }, { id: asc }]
        limit: $limit
      ) {
        id
        status
        source
        origin
        game
        created_at
        started_at
        ended_at
        effective_at
        winning_lineup_id
        match_maps {
          id
          status
          lineup_1_score
          lineup_2_score
          winning_lineup_id
          map { name }
        }
        demos { id }
      }
    }
  `;

  const matchRes = await runFiveStackQuery(fivestackToken, matchesQuery, {
    steamId,
    since: WINDOW_SINCE,
    until,
    limit: MAX_MATCHES,
  });

  const errorCategory = matchRes.parseError
    ? 'non-json-response'
    : classifyGqlErrors(matchRes.json?.errors);

  if (matchRes.httpStatus !== 200 || errorCategory !== 'none') {
    console.log(JSON.stringify({
      ok: false,
      stage: 'matches_query',
      httpStatus: matchRes.httpStatus,
      graphqlErrorCategory: errorCategory,
      rateLimitHeaders: matchRes.rateLimitHeaders,
      window: { since: WINDOW_SINCE, until },
    }));
    process.exitCode = 0; // Report cleanly without failing CI deploy pipeline
    return;
  }

  const matches = Array.isArray(matchRes.json?.data?.matches) ? matchRes.json.data.matches : [];
  const groupedBySourceStatus = {};
  let mapsCount = 0;
  let mapsWithScores = 0;
  let mapsWithWinner = 0;
  let mapsWithName = 0;
  let demosCount = 0;
  const matchIds = [];

  for (const m of matches) {
    const key = `${m?.source ?? 'null'}:${m?.status ?? 'null'}`;
    groupedBySourceStatus[key] = (groupedBySourceStatus[key] ?? 0) + 1;
    if (typeof m?.id === 'string' && m.id) matchIds.push(m.id);
    demosCount += Array.isArray(m?.demos) ? m.demos.length : 0;
    for (const mm of (Array.isArray(m?.match_maps) ? m.match_maps : [])) {
      mapsCount += 1;
      if (nonNull(mm?.lineup_1_score) && nonNull(mm?.lineup_2_score)) mapsWithScores += 1;
      if (nonNull(mm?.winning_lineup_id)) mapsWithWinner += 1;
      if (nonNull(mm?.map?.name)) mapsWithName += 1;
    }
  }

  let statsSummary = null;
  let hltvSummary = null;
  let detailErrorCategory = 'none';
  let detailHttpStatus = null;

  if (matchIds.length > 0) {
    const detailQuery = `
      query OwnerMatchMetricCoverage($matchIds: [uuid!]!) {
        stats: player_match_map_stats(where: { match_id: { _in: $matchIds } }) {
          kills deaths assists hs_kills damage rounds_played shots_fired hits
        }
        hltv: v_player_match_map_hltv(where: { match_id: { _in: $matchIds } }) {
          adr kast_pct hltv_rating rounds_played
        }
      }
    `;
    const detailRes = await runFiveStackQuery(fivestackToken, detailQuery, { matchIds });
    detailHttpStatus = detailRes.httpStatus;
    detailErrorCategory = detailRes.parseError
      ? 'non-json-response'
      : classifyGqlErrors(detailRes.json?.errors);
    if (detailRes.httpStatus === 200 && detailErrorCategory === 'none') {
      const s = Array.isArray(detailRes.json?.data?.stats) ? detailRes.json.data.stats : [];
      const h = Array.isArray(detailRes.json?.data?.hltv) ? detailRes.json.data.hltv : [];
      statsSummary = {
        rows: s.length,
        kills: countBy(s, x => nonNull(x.kills)),
        deaths: countBy(s, x => nonNull(x.deaths)),
        assists: countBy(s, x => nonNull(x.assists)),
        hs_kills: countBy(s, x => nonNull(x.hs_kills)),
        damage: countBy(s, x => nonNull(x.damage)),
        rounds_played: countBy(s, x => nonNull(x.rounds_played)),
        shots_fired_gt0: countBy(s, x => Number(x.shots_fired) > 0),
        hits_gt0: countBy(s, x => Number(x.hits) > 0),
      };
      hltvSummary = {
        rows: h.length,
        adr: countBy(h, x => nonNull(x.adr)),
        kast_pct: countBy(h, x => nonNull(x.kast_pct)),
        hltv_rating: countBy(h, x => nonNull(x.hltv_rating)),
        rounds_played: countBy(h, x => nonNull(x.rounds_played)),
      };
    }
  }

  console.log(JSON.stringify({
    ok: true,
    httpStatus: matchRes.httpStatus,
    graphqlErrorCategory: errorCategory,
    rateLimitHeaders: matchRes.rateLimitHeaders,
    window: { since: WINDOW_SINCE, until, limit: MAX_MATCHES },
    ownerIdentityResolved: true,
    candidateMatches: matches.length,
    groupedBySourceStatus,
    mapsCount,
    mapsWithName,
    mapsWithScores,
    mapsWithWinner,
    demosCount,
    detailHttpStatus,
    detailErrorCategory,
    statsSummary,
    hltvSummary,
    writes: 0,
  }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.log(JSON.stringify({
      ok: false,
      stage: 'unexpected_error',
      error: err instanceof Error ? err.message : 'unknown_error',
    }));
    process.exitCode = 1;
  });
}
