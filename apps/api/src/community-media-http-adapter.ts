import { Hono } from 'hono';
import type { CommunityMediaApplication, CommunityMediaContext } from '../../../modules/community/src/community-media.ts';
import type {
  CommunityMediaErrorDto,
  CommunityMediaListResponseDto,
  CommunityMediaModerationResponseDto,
  CommunityMediaSubmitResponseDto,
} from '../../../packages/contracts/src/community-media-http.ts';

const noStoreHeaders = {
  'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
  Vary: 'authorization, cookie',
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
};

type PrincipalResolver = (request: Request) => Promise<CommunityMediaContext | null>;

function json(
  status: number,
  body: CommunityMediaListResponseDto | CommunityMediaSubmitResponseDto | CommunityMediaModerationResponseDto | CommunityMediaErrorDto,
): Response {
  return new Response(JSON.stringify(body), { status, headers: noStoreHeaders });
}

/** Same-origin HTTP adapter for F16 MAD Media gallery, member submission, and contextual moderation. */
export function createCommunityMediaHttpAdapter(
  application: CommunityMediaApplication,
  resolvePrincipal: PrincipalResolver,
): Hono {
  const router = new Hono();
  router.onError(() => json(503, { error: 'unavailable' }));

  router.get('/community-life/media', async context => {
    const url = new URL(context.req.url);
    const keys = [...url.searchParams.keys()];
    if (keys.some(key => key !== 'category') || url.searchParams.getAll('category').length > 1) {
      return json(400, { error: 'invalid_query' });
    }
    const category = url.searchParams.get('category') ?? 'all';
    let principal: CommunityMediaContext | null;
    try { principal = await resolvePrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return json(401, { error: 'unauthenticated' });
    const result = await application.list(principal, category);
    if (result.status === 'ok') return json(200, result.value);
    if (result.status === 'invalid-query') return json(400, { error: 'invalid_query' });
    if (result.status === 'restricted') return json(403, { error: 'restricted' });
    return json(503, { error: 'unavailable' });
  });

  router.post('/community-life/media', async context => {
    const url = new URL(context.req.url);
    if ([...url.searchParams.keys()].length > 0) return json(400, { error: 'invalid_query' });
    let principal: CommunityMediaContext | null;
    try { principal = await resolvePrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return json(401, { error: 'unauthenticated' });
    const commandId = context.req.header('idempotency-key') ?? '';
    let body: unknown;
    try { body = await context.req.json(); } catch { return json(400, { error: 'invalid_request' }); }
    const result = await application.submit(principal, commandId, body);
    if (result.status === 'ok') return json(result.value.status === 'submitted' ? 201 : 200, result.value);
    if (result.status === 'invalid') return json(400, { error: 'invalid_request' });
    if (result.status === 'restricted') return json(403, { error: 'restricted' });
    if (result.status === 'conflict') return json(409, { error: 'conflict' });
    return json(503, { error: 'unavailable' });
  });

  router.post('/community-life/media/:mediaId/moderation', async context => {
    const url = new URL(context.req.url);
    if ([...url.searchParams.keys()].length > 0) return json(400, { error: 'invalid_query' });
    let principal: CommunityMediaContext | null;
    try { principal = await resolvePrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return json(401, { error: 'unauthenticated' });
    let body: unknown;
    try { body = await context.req.json(); } catch { return json(400, { error: 'invalid_request' }); }
    const result = await application.moderate(principal, context.req.param('mediaId'), body);
    if (result.status === 'ok') return json(200, result.value);
    if (result.status === 'invalid') return json(400, { error: 'invalid_request' });
    if (result.status === 'restricted') return json(403, { error: 'restricted' });
    if (result.status === 'not-found') return json(404, { error: 'not_found' });
    if (result.status === 'conflict') return json(409, { error: 'conflict' });
    return json(503, { error: 'unavailable' });
  });

  router.all('/community-life/media', () => json(405, { error: 'method_not_allowed' }));
  router.all('/community-life/media/:mediaId/moderation', () => json(405, { error: 'method_not_allowed' }));
  router.notFound(() => json(404, { error: 'not_found' }));
  return router;
}
