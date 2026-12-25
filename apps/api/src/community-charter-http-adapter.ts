import { Hono } from 'hono';
import type { CommunityCharterApplication, CommunityCharterContext } from '../../../modules/community/src/community-charter.ts';
import type { CommunityCharterErrorDto, CommunityCharterResponseDto } from '../../../packages/contracts/src/community-charter-http.ts';

const noStoreHeaders = {
  'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
  Vary: 'authorization, cookie',
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
};

type PrincipalResolver = (request: Request) => Promise<CommunityCharterContext | null>;

function json(status: number, body: CommunityCharterResponseDto | CommunityCharterErrorDto): Response {
  return new Response(JSON.stringify(body), { status, headers: noStoreHeaders });
}

/** Read-only HTTP adapter for F15 MAD Charter. Principal comes strictly from trusted server composition. */
export function createCommunityCharterHttpAdapter(
  application: CommunityCharterApplication,
  resolvePrincipal: PrincipalResolver,
): Hono {
  const router = new Hono();
  router.onError(() => json(503, { error: 'unavailable' }));
  router.get('/community-life/charter', async context => {
    const url = new URL(context.req.url);
    if ([...url.searchParams.keys()].length > 0) return json(400, { error: 'invalid_query' });
    let principal: CommunityCharterContext | null;
    try { principal = await resolvePrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return json(401, { error: 'unauthenticated' });
    const result = await application.read(principal);
    if (result.status === 'restricted') return json(403, { error: 'restricted' });
    if (result.status === 'unavailable') return json(503, { error: 'unavailable' });
    return json(200, result.value);
  });
  router.all('/community-life/charter', () => json(405, { error: 'method_not_allowed' }));
  router.notFound(() => json(404, { error: 'not_found' }));
  return router;
}
