import { Hono } from 'hono';
import type { MatchReadApplication, MatchReadContext, MatchListCursor, MatchReadProjection, MatchProfileProjection, MatchProfilePeriod, MatchStatisticsScope, OpaqueMatchReference, OpaqueProfileReference } from '../../../modules/matches/src/application.ts';
import type { MatchArchiveSummaryDto, MatchCardResponseDto, MatchListItemDto, MatchListResponseDto, MatchProfileResponseDto, MatchProjectionDto, MatchReadErrorDto } from '../../../packages/contracts/src/index.ts';

/** Supplied only by a trusted server composition boundary; this adapter reads no client identity headers. */
export type TrustedMatchPrincipalResolver = (request: Request) => Promise<MatchReadContext | null>;

const noStoreHeaders = {
  'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  pragma: 'no-cache',
  expires: '0',
  vary: 'authorization, cookie',
  'x-content-type-options': 'nosniff',
};

function json(body: unknown, status: number, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...noStoreHeaders, 'content-type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

function projectHttpFields(fields: MatchReadProjection): MatchProjectionDto {
  const output: MatchProjectionDto = {};
  if (fields.result !== undefined) output.result = fields.result;
  if (fields.completeness !== undefined) output.completeness = fields.completeness;
  if (fields.map?.status === 'confirmed') output.map = { status: 'confirmed', name: fields.map.name };
  else if (fields.map?.status === 'unknown') output.map = { status: 'unknown' };
  if (fields.composition?.status === 'unknown') output.composition = { status: 'unknown' };
  else if (fields.composition?.status === 'confirmed') {
    const [first, second] = fields.composition.sides;
    output.composition = first && second
      ? { status: 'confirmed', sides: [{ participantCount: first.participantCount }, { participantCount: second.participantCount }] }
      : { status: 'unknown' };
  }
  const date = fields.matchDate;
  if (date) {
    if (date.status === 'unknown') output.matchDate = { status: 'unknown' };
    else if (date.precision === 'date-time') output.matchDate = { status: 'confirmed', precision: 'date-time', instant: date.instant };
    else if (date.precision === 'day') output.matchDate = { status: 'confirmed', precision: 'day', day: date.day };
    else if (date.precision === 'month') output.matchDate = { status: 'confirmed', precision: 'month', month: date.month };
    else output.matchDate = { status: 'confirmed', precision: 'year', year: date.year };
  }
  if (fields.matchFormat !== undefined) output.matchFormat = fields.matchFormat;
  if (fields.teams?.status === 'unknown') output.teams = { status: 'unknown' };
  else if (fields.teams?.status === 'confirmed' && fields.teams.sides.length === 2) {
    output.teams = { status: 'confirmed', sides: [{ name: fields.teams.sides[0]!.name }, { name: fields.teams.sides[1]!.name }] };
  }
  if (fields.score?.status === 'unknown') output.score = { status: 'unknown' };
  else if (fields.score?.status === 'confirmed' && fields.score.sides.length === 2) {
    output.score = { status: 'confirmed', sides: [{ score: fields.score.sides[0]!.score }, { score: fields.score.sides[1]!.score }], ...(fields.score.madSide === 0 || fields.score.madSide === 1 ? { madSide: fields.score.madSide } : {}) };
  }
  if (fields.concession === 'confirmed') output.concession = 'confirmed';
  if (fields.participants) output.participants = fields.participants.map(participant => {
    const row: NonNullable<MatchProjectionDto['participants']>[number] = {
      side: participant.side === 0 || participant.side === 1 ? participant.side : null,
      kind: participant.kind,
    };
    if (participant.matchNickname !== undefined) row.matchNickname = participant.matchNickname;
    if (participant.currentMadNickname !== undefined) row.currentMadNickname = participant.currentMadNickname;
    if (participant.organizationRole !== undefined) row.organizationRole = participant.organizationRole;
    if (participant.profileRef) row.profileRef = participant.profileRef;
    if (participant.statistics) {
      const stats = participant.statistics;
      row.statistics = {
        kills: stats.kills, deaths: stats.deaths, assists: stats.assists, damage: stats.damage,
        roundsPlayed: stats.roundsPlayed, headshotKills: stats.headshotKills, plusMinus: stats.plusMinus,
        kast: stats.kast, rating: stats.rating, accuracy: stats.accuracy,
        ...('adr' in stats ? { adr: stats.adr } : {}), ...('hsPercent' in stats ? { hsPercent: stats.hsPercent } : {}),
        ...('kastPercent' in stats ? { kastPercent: stats.kastPercent } : {}), ...('sAccPercent' in stats ? { sAccPercent: stats.sAccPercent } : {}),
        ...('metricProvenance' in stats ? { metricProvenance: stats.metricProvenance } : {}),
      };
    }
    return row;
  });
  return output;
}

function projectHttpProfile(fields: MatchProfileProjection, includeParityFields = false): MatchProfileResponseDto {
  const output: MatchProfileResponseDto = { projectionContext: '' };
  if (fields.nickname !== undefined) output.nickname = fields.nickname;
  if (fields.role !== undefined) output.role = fields.role;
  if (fields.avatar !== undefined) output.avatar = fields.avatar;
  if (fields.history) output.history = fields.history.map(row => ({
    ...(includeParityFields && row.cardRef !== undefined ? { cardRef: row.cardRef } : {}),
    ...(row.date ? { date: row.date.status === 'unknown' ? { status: 'unknown' as const } : row.date.precision === 'date-time' ? { status: 'confirmed' as const, precision: 'date-time' as const, instant: row.date.instant } : row.date.precision === 'day' ? { status: 'confirmed' as const, precision: 'day' as const, day: row.date.day } : row.date.precision === 'month' ? { status: 'confirmed' as const, precision: 'month' as const, month: row.date.month } : { status: 'confirmed' as const, precision: 'year' as const, year: row.date.year } } : {}),
    ...(row.result !== undefined ? { result: row.result === 'conflicted' ? null : row.result } : {}),
    ...(row.map ? { map: row.map.status === 'unknown' ? { status: 'unknown' as const } : { status: 'confirmed' as const, name: row.map.name } } : {}),
    ...(includeParityFields && 'adr' in row ? { adr: row.adr } : {}), ...(includeParityFields && 'hsPercent' in row ? { hsPercent: row.hsPercent } : {}),
    ...(includeParityFields && 'kastPercent' in row ? { kastPercent: row.kastPercent } : {}), ...(includeParityFields && 'sAccPercent' in row ? { sAccPercent: row.sAccPercent } : {}),
    ...(includeParityFields && 'metricProvenance' in row ? { metricProvenance: row.metricProvenance } : {}),
  }));
  if (fields.membershipHistory) output.membershipHistory = fields.membershipHistory === 'unknown' ? 'unknown' : fields.membershipHistory.map(period => ({
    from: period.from.status === 'unknown' ? { status: 'unknown' } : period.from.precision === 'date-time' ? { status: 'confirmed', precision: 'date-time', instant: period.from.instant } : period.from.precision === 'day' ? { status: 'confirmed', precision: 'day', day: period.from.day } : period.from.precision === 'month' ? { status: 'confirmed', precision: 'month', month: period.from.month } : { status: 'confirmed', precision: 'year', year: period.from.year },
    to: period.to === null ? null : period.to.status === 'unknown' ? { status: 'unknown' } : period.to.precision === 'date-time' ? { status: 'confirmed', precision: 'date-time', instant: period.to.instant } : period.to.precision === 'day' ? { status: 'confirmed', precision: 'day', day: period.to.day } : period.to.precision === 'month' ? { status: 'confirmed', precision: 'month', month: period.to.month } : { status: 'confirmed', precision: 'year', year: period.to.year },
  }));
  if (fields.statistics) {
    const stats = fields.statistics;
    const ratio = (value: typeof stats.kd) => value;
    output.statistics = {
      matches: stats.matches, wins: stats.wins, draws: stats.draws, losses: stats.losses,
      kills: stats.kills, deaths: stats.deaths, assists: stats.assists, plusMinus: stats.plusMinus, plusMinusCoverage: stats.plusMinusCoverage,
      kd: ratio(stats.kd), adr: ratio(stats.adr), headshotPercent: ratio(stats.headshotPercent), winPercent: ratio(stats.winPercent), kast: ratio(stats.kast),
      rating: stats.rating, accuracy: ratio(stats.accuracy), completeness: stats.completeness,
      ...(stats.wrapped ? { wrapped: stats.wrapped } : {}),
      ...(includeParityFields && stats.sampleCoverage ? { sampleCoverage: stats.sampleCoverage } : {}),
    };
  }
  return output;
}

function errorResponse(error: MatchReadErrorDto['error'], status: number, extraHeaders: Record<string, string> = {}): Response {
  return json({ error } satisfies MatchReadErrorDto, status, extraHeaders);
}

function parseListQuery(url: URL): { limit: number; cursor: MatchListCursor | null; map?: string; outcome?: string; from?: string; to?: string } | { error: 'invalid-query' | 'invalid-cursor' } {
  const allowed = new Set(['limit', 'cursor', 'map', 'outcome', 'from', 'to']);
  for (const key of url.searchParams.keys()) if (!allowed.has(key)) return { error: 'invalid-query' };
  const limits = url.searchParams.getAll('limit');
  const cursors = url.searchParams.getAll('cursor');
  const maps = url.searchParams.getAll('map');
  const outcomes = url.searchParams.getAll('outcome');
  const froms = url.searchParams.getAll('from');
  const tos = url.searchParams.getAll('to');
  if (limits.length !== 1 || !/^[1-9][0-9]*$/.test(limits[0]!)) return { error: 'invalid-query' };
  const limit = Number(limits[0]);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return { error: 'invalid-query' };
  if (cursors.length > 1 || (cursors.length === 1 && (cursors[0]!.length === 0 || cursors[0]!.length > 512))) return { error: 'invalid-cursor' };
  if (maps.length > 1 || outcomes.length > 1 || froms.length > 1 || tos.length > 1) return { error: 'invalid-query' };
  const map = maps[0]?.trim();
  const outcome = outcomes[0];
  const from = froms[0];
  const to = tos[0];
  if ((map && map.length > 80) || (outcome !== undefined && !['all', 'win', 'draw', 'loss', 'unknown'].includes(outcome))) return { error: 'invalid-query' };
  if ((from === undefined) !== (to === undefined)
    || (from !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to!)))) return { error: 'invalid-query' };
  return {
    limit,
    cursor: cursors.length === 1 ? cursors[0]! as MatchListCursor : null,
    ...(map ? { map } : {}),
    ...(outcome && outcome !== 'all' ? { outcome } : {}),
    ...(from === undefined ? {} : { from, to }),
  };
}

type PeriodQuery = { period: MatchProfilePeriod; scope: MatchStatisticsScope; from?: string; to?: string };
function parsePeriodQuery(url: URL): PeriodQuery | null {
  const allowed = new Set(['period', 'from', 'to', 'scope']);
  for (const key of url.searchParams.keys()) if (!allowed.has(key)) return null;
  const periods = url.searchParams.getAll('period');
  const froms = url.searchParams.getAll('from');
  const tos = url.searchParams.getAll('to');
  const scopes = url.searchParams.getAll('scope');
  if (periods.length > 1 || froms.length > 1 || tos.length > 1 || scopes.length > 1) return null;
  const period = periods[0] ?? 'all';
  const scope = scopes[0] ?? 'all';
  const from = froms[0]; const to = tos[0];
  if (!['all', 'current-month', 'current-year', 'custom'].includes(period) || !['all', 'historical', 'strict'].includes(scope)
    || (from !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(from))
    || (to !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(to))
    || (period === 'custom' ? from === undefined || to === undefined : from !== undefined || to !== undefined)) return null;
  return { period: period as MatchProfilePeriod, scope: scope as MatchStatisticsScope, ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
}

/** Preliminary adapter only. Production auth must be supplied by an approved trusted composition. */
export function createMatchReadHttpAdapter(
  reads: MatchReadApplication,
  resolveTrustedPrincipal: TrustedMatchPrincipalResolver,
): Hono {
  const router = new Hono();
  router.onError(() => errorResponse('internal_error', 500));
  router.notFound(() => errorResponse('not_found', 404));

  router.get('/matches', async context => {
    const query = parseListQuery(new URL(context.req.url));
    if ('error' in query) return errorResponse(query.error === 'invalid-cursor' ? 'invalid_cursor' : 'invalid_query', 400);
    let principal: MatchReadContext | null;
    try { principal = await resolveTrustedPrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return errorResponse('restricted', 403);
    const result = await reads.list(principal, query);
    if (result.status === 'ok') {
      const items: MatchListItemDto[] = result.items.map(item => ({ cardRef: item.cardRef, revision: item.revision, ...projectHttpFields(item.fields) }));
      const body: MatchListResponseDto = { projectionContext: result.projectionContext, items, nextCursor: result.nextCursor };
      return json(body, 200);
    }
    if (result.status === 'internal-error') return errorResponse('internal_error', 500);
    if (result.status === 'restricted') return errorResponse('restricted', 403);
    if (result.status === 'invalid-query') return errorResponse('invalid_query', 400);
    if (result.status === 'invalid-cursor') return errorResponse('invalid_cursor', 400);
    if (result.status === 'stale-cursor') return errorResponse('stale_cursor', 409);
    return errorResponse('internal_error', 500);
  });

  router.get('/matches/summary', async context => {
    const url = new URL(context.req.url);
    const range = parsePeriodQuery(url);
    if (!range) return errorResponse('invalid_query', 400);
    let principal: MatchReadContext | null;
    try { principal = await resolveTrustedPrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return errorResponse('restricted', 403);
    // Preserve the legacy strict default; explicit scopes match the approved archive selector.
    const result = await reads.archiveSummaryConditional(principal, { ...range, scope: url.searchParams.has('scope') ? range.scope : 'strict' }, context.req.header('if-none-match') ?? null);
    if (result.status === 'invalid-period') return errorResponse('invalid_query', 400);
    if (result.status === 'unchanged') return new Response(null, { status: 304, headers: { ...noStoreHeaders, etag: result.etag } });
    if (result.status !== 'ok') return errorResponse(result.status === 'restricted' ? 'restricted' : 'internal_error', result.status === 'restricted' ? 403 : 500);
    const body: MatchArchiveSummaryDto = result.value;
    return json(body, 200, result.etag ? { etag: result.etag } : {});
  });

  router.get('/matches/coverage', async context => {
    let principal: MatchReadContext | null;
    try { principal = await resolveTrustedPrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return errorResponse('restricted', 403);
    const result = await reads.archiveCoverage(principal);
    if (result.status === 'restricted') return errorResponse('restricted', 403);
    if (result.status !== 'ok') return json({ error: 'unavailable' }, 503);
    const { canonicalMatches, canonicalIncompleteMatches, eligibleMatches, unknownScopeMatches, quarantinedMatches } = result.value;
    return json({ canonicalMatches, canonicalIncompleteMatches, eligibleMatches, unknownScopeMatches, quarantinedMatches,
      coverage: quarantinedMatches === null ? 'unknown' : canonicalIncompleteMatches > 0 || unknownScopeMatches > 0 || quarantinedMatches > 0 ? 'incomplete' : canonicalMatches > 0 ? 'complete' : 'unknown' }, 200);
  });

  router.get('/matches/profiles/:profileRef', async context => {
    const url = new URL(context.req.url);
    const range = parsePeriodQuery(url);
    if (!range) return errorResponse('invalid_query', 400);
    const reference = context.req.param('profileRef');
    if (!reference || reference.length > 128) return errorResponse('not_found', 404);
    let principal: MatchReadContext | null;
    try { principal = await resolveTrustedPrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return errorResponse('not_found', 404);
    const result = await reads.profile(principal, reference as OpaqueProfileReference, range);
    if (result.status !== 'found') {
      if (result.status === 'not-found') return errorResponse('not_found', 404);
      if (result.status === 'invalid-period') return errorResponse('invalid_query', 400);
      return errorResponse('internal_error', 500);
    }
    const body = projectHttpProfile(result.fields, url.searchParams.has('scope'));
    body.projectionContext = result.projectionContext;
    return json(body, 200);
  });

  router.get('/matches/:matchRef', async context => {
    const reference = context.req.param('matchRef');
    if (!reference || reference.length > 512) return errorResponse('not_found', 404);
    let principal: MatchReadContext | null;
    try { principal = await resolveTrustedPrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return errorResponse('not_found', 404);
    const result = await reads.card(principal, reference as OpaqueMatchReference);
    if (result.status === 'not-found') return errorResponse('not_found', 404);
    const body: MatchCardResponseDto = { projectionContext: result.projectionContext, revision: result.revision, ...projectHttpFields(result.fields) };
    return json(body, 200);
  });

  router.all('/matches', () => errorResponse('method_not_allowed', 405, { allow: 'GET' }));
  router.all('/matches/summary', () => errorResponse('method_not_allowed', 405, { allow: 'GET' }));
  router.all('/matches/coverage', () => errorResponse('method_not_allowed', 405, { allow: 'GET' }));
  router.all('/matches/profiles/:profileRef', () => errorResponse('method_not_allowed', 405, { allow: 'GET' }));
  router.all('/matches/:matchRef', () => errorResponse('method_not_allowed', 405, { allow: 'GET' }));
  return router;
}
