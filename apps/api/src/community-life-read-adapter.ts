import { Hono } from 'hono';
import type { CommunityLifeReadApplication, CommunityLifeReadContext } from '../../../modules/community/src/community-life-application.ts';
import type { CommunityLifeHomeResponseDto, CommunityLifeHttpErrorDto } from '../../../packages/contracts/src/community-life-http.ts';

export type TrustedCommunityLifePrincipalResolver = (request: Request) => Promise<CommunityLifeReadContext | null>;

const noStoreHeaders = {
  'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  pragma: 'no-cache', expires: '0', vary: 'authorization, cookie', 'x-content-type-options': 'nosniff',
};

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...noStoreHeaders, 'content-type': 'application/json; charset=utf-8' } });
}
function error(errorCode: CommunityLifeHttpErrorDto['error'], status: number): Response { return json({ error: errorCode }, status); }

/** Read-only Community Life adapter. Identity is supplied only by trusted server composition. */
export function createCommunityLifeReadHttpAdapter(
  reads: CommunityLifeReadApplication,
  resolveTrustedPrincipal: TrustedCommunityLifePrincipalResolver,
): Hono {
  const router = new Hono();
  router.onError(() => error('internal_error', 500));
  router.get('/community-life/home', async context => {
    const url = new URL(context.req.url);
    if ([...url.searchParams.keys()].length > 0) return error('invalid_query', 400);
    let principal: CommunityLifeReadContext | null;
    try { principal = await resolveTrustedPrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return error('restricted', 403);
    const result = await reads.home(principal);
    const body: CommunityLifeHomeResponseDto = {
      chronicle: result.chronicle,
      calendar: result.calendar,
      assembly: result.assembly,
      lobby: result.lobby,
    };
    return json(body, 200);
  });
  router.all('/community-life/home', () => error('method_not_allowed', 405));
  router.notFound(() => error('not_found', 404));
  return router;
}
