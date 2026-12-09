import { Hono } from 'hono';
import type { MatchReadApplication, MatchReadContext, MatchListCursor, MatchReadProjection, OpaqueMatchReference } from '../../../modules/matches/src/application.ts';
import type { MatchCardResponseDto, MatchListItemDto, MatchListResponseDto, MatchProjectionDto, MatchReadErrorDto } from '../../../packages/contracts/src/index.ts';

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
  return output;
}

function errorResponse(error: MatchReadErrorDto['error'], status: number, extraHeaders: Record<string, string> = {}): Response {
  return json({ error } satisfies MatchReadErrorDto, status, extraHeaders);
}

function parseListQuery(url: URL): { limit: number; cursor: MatchListCursor | null } | { error: 'invalid-query' | 'invalid-cursor' } {
  const allowed = new Set(['limit', 'cursor']);
  for (const key of url.searchParams.keys()) if (!allowed.has(key)) return { error: 'invalid-query' };
  const limits = url.searchParams.getAll('limit');
  const cursors = url.searchParams.getAll('cursor');
  if (limits.length !== 1 || !/^[1-9][0-9]*$/.test(limits[0]!)) return { error: 'invalid-query' };
  const limit = Number(limits[0]);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return { error: 'invalid-query' };
  if (cursors.length > 1 || (cursors.length === 1 && (cursors[0]!.length === 0 || cursors[0]!.length > 512))) return { error: 'invalid-cursor' };
  return { limit, cursor: cursors.length === 1 ? cursors[0]! as MatchListCursor : null };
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
  router.all('/matches/:matchRef', () => errorResponse('method_not_allowed', 405, { allow: 'GET' }));
  return router;
}
