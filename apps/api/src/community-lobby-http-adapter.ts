import { Hono } from 'hono';
import type { CommunityLobbyApplication, CommunityLobbyContext } from '../../../modules/community/src/community-lobby.ts';
import type { CommunityLobbyErrorDto, CommunityLobbyResponseDto } from '../../../packages/contracts/src/community-lobby-http.ts';

const headers = { 'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate', 'Vary': 'authorization, cookie', 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff' };
type PrincipalResolver = (request: Request) => Promise<CommunityLobbyContext | null>;
function response(status: number, body: CommunityLobbyResponseDto | CommunityLobbyErrorDto): Response {
  return new Response(JSON.stringify(body), { status, headers });
}
function validPath(request: Request): boolean {
  return [...new URL(request.url).searchParams.keys()].length === 0;
}

/** Same-origin adapter. Client bodies carry no person, membership, group or expiry fields. */
export function createCommunityLobbyHttpAdapter(application: CommunityLobbyApplication, resolvePrincipal: PrincipalResolver): Hono {
  const router = new Hono();
  router.onError(() => response(503, { status: 'unavailable' }));
  const handle = async (request: Request, operation: 'read' | 'join' | 'withdraw'): Promise<Response> => {
    if (!validPath(request)) return response(400, { status: 'invalid' });
    let principal: CommunityLobbyContext | null;
    try { principal = await resolvePrincipal(request); } catch { principal = null; }
    if (!principal) return response(401, { status: 'unauthenticated' });
    if (operation === 'join') {
      let body: unknown;
      try { body = await request.json(); } catch { return response(400, { status: 'invalid' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 0) {
        return response(400, { status: 'invalid' });
      }
    }
    const result = operation === 'read' ? await application.read(principal)
      : operation === 'join' ? await application.wantToPlay(principal) : await application.withdraw(principal);
    if (result.status === 'restricted') return response(403, { status: 'restricted' });
    if (result.status === 'unavailable') return response(503, { status: 'unavailable' });
    return response(200, { status: 'ready', intent: result.intent });
  };
  router.get('/community-life/lobby/intent', context => handle(context.req.raw, 'read'));
  router.post('/community-life/lobby/intent', context => handle(context.req.raw, 'join'));
  router.delete('/community-life/lobby/intent', context => handle(context.req.raw, 'withdraw'));
  router.all('/community-life/lobby/intent', () => response(405, { status: 'invalid' }));
  router.notFound(() => response(404, { status: 'invalid' }));
  return router;
}
