import { Hono } from 'hono';
import type { CommunityAssemblyApplication, CommunityAssemblyContext } from '../../../modules/community/src/community-assembly.ts';
import type {
  CommunityAssemblyCreateReplyResponseDto,
  CommunityAssemblyCreateThreadResponseDto,
  CommunityAssemblyErrorDto,
  CommunityAssemblyListResponseDto,
  CommunityAssemblyStatusResponseDto,
} from '../../../packages/contracts/src/community-assembly-http.ts';

const noStoreHeaders = {
  'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
  Vary: 'authorization, cookie',
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
};

type PrincipalResolver = (request: Request) => Promise<CommunityAssemblyContext | null>;

function json(
  status: number,
  body:
    | CommunityAssemblyListResponseDto
    | CommunityAssemblyCreateThreadResponseDto
    | CommunityAssemblyCreateReplyResponseDto
    | CommunityAssemblyStatusResponseDto
    | CommunityAssemblyErrorDto,
): Response {
  return new Response(JSON.stringify(body), { status, headers: noStoreHeaders });
}

/** Same-origin HTTP adapter for F19 MAD Assembly discussion threads (strictly without voting). */
export function createCommunityAssemblyHttpAdapter(
  application: CommunityAssemblyApplication,
  resolvePrincipal: PrincipalResolver,
): Hono {
  const router = new Hono();
  router.onError(() => json(503, { error: 'unavailable' }));

  router.get('/community-life/assembly', async context => {
    if ([...new URL(context.req.url).searchParams.keys()].length > 0) return json(400, { error: 'invalid_query' });
    let principal: CommunityAssemblyContext | null;
    try { principal = await resolvePrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return json(401, { error: 'unauthenticated' });
    const result = await application.list(principal);
    if (result.status === 'ok') return json(200, result.value);
    if (result.status === 'restricted') return json(403, { error: 'restricted' });
    return json(503, { error: 'unavailable' });
  });

  router.post('/community-life/assembly/threads', async context => {
    if ([...new URL(context.req.url).searchParams.keys()].length > 0) return json(400, { error: 'invalid_query' });
    let principal: CommunityAssemblyContext | null;
    try { principal = await resolvePrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return json(401, { error: 'unauthenticated' });
    const commandId = context.req.header('idempotency-key') ?? '';
    let body: unknown;
    try { body = await context.req.json(); } catch { return json(400, { error: 'invalid_request' }); }
    const result = await application.createThread(principal, commandId, body);
    if (result.status === 'ok') return json(result.value.status === 'created' ? 201 : 200, result.value);
    if (result.status === 'invalid') return json(400, { error: 'invalid_request' });
    if (result.status === 'restricted') return json(403, { error: 'restricted' });
    if (result.status === 'conflict') return json(409, { error: 'conflict' });
    return json(503, { error: 'unavailable' });
  });

  router.post('/community-life/assembly/threads/:threadId/replies', async context => {
    if ([...new URL(context.req.url).searchParams.keys()].length > 0) return json(400, { error: 'invalid_query' });
    let principal: CommunityAssemblyContext | null;
    try { principal = await resolvePrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return json(401, { error: 'unauthenticated' });
    const commandId = context.req.header('idempotency-key') ?? '';
    let body: unknown;
    try { body = await context.req.json(); } catch { return json(400, { error: 'invalid_request' }); }
    const result = await application.createReply(principal, context.req.param('threadId'), commandId, body);
    if (result.status === 'ok') return json(result.value.status === 'created' ? 201 : 200, result.value);
    if (result.status === 'invalid') return json(400, { error: 'invalid_request' });
    if (result.status === 'restricted') return json(403, { error: 'restricted' });
    if (result.status === 'not-found') return json(404, { error: 'not_found' });
    if (result.status === 'conflict') return json(409, { error: 'conflict' });
    return json(503, { error: 'unavailable' });
  });

  router.post('/community-life/assembly/threads/:threadId/status', async context => {
    if ([...new URL(context.req.url).searchParams.keys()].length > 0) return json(400, { error: 'invalid_query' });
    let principal: CommunityAssemblyContext | null;
    try { principal = await resolvePrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return json(401, { error: 'unauthenticated' });
    let body: unknown;
    try { body = await context.req.json(); } catch { return json(400, { error: 'invalid_request' }); }
    const result = await application.updateStatus(principal, context.req.param('threadId'), body);
    if (result.status === 'ok') return json(200, result.value);
    if (result.status === 'invalid') return json(400, { error: 'invalid_request' });
    if (result.status === 'restricted') return json(403, { error: 'restricted' });
    if (result.status === 'not-found') return json(404, { error: 'not_found' });
    if (result.status === 'conflict') return json(409, { error: 'conflict' });
    return json(503, { error: 'unavailable' });
  });

  router.all('/community-life/assembly', () => json(405, { error: 'method_not_allowed' }));
  router.all('/community-life/assembly/threads', () => json(405, { error: 'method_not_allowed' }));
  router.all('/community-life/assembly/threads/:threadId/replies', () => json(405, { error: 'method_not_allowed' }));
  router.all('/community-life/assembly/threads/:threadId/status', () => json(405, { error: 'method_not_allowed' }));
  router.notFound(() => json(404, { error: 'not_found' }));
  return router;
}
