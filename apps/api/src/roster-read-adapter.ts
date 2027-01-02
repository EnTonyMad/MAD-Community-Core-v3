import { Hono } from 'hono';
import type { RosterReadApplication, RosterReadContext, RosterProfilePeriod } from '../../../modules/community/src/roster-application.ts';
import type { RosterReadErrorDto } from '../../../packages/contracts/src/roster-http.ts';

export type TrustedRosterPrincipalResolver = (request: Request) => Promise<RosterReadContext | null>;
const noStoreHeaders = {
  'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  pragma: 'no-cache', expires: '0', vary: 'authorization, cookie', 'x-content-type-options': 'nosniff',
};
function json(body: unknown, status: number, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...noStoreHeaders, ...extraHeaders, 'content-type': 'application/json; charset=utf-8' } });
}
function error(error: RosterReadErrorDto['error'], status: number): Response { return json({ error }, status); }

/** Same-origin roster adapter. Principal identity comes only from trusted server composition. */
export function createRosterReadHttpAdapter(reads: RosterReadApplication, resolveTrustedPrincipal: TrustedRosterPrincipalResolver): Hono {
  const router = new Hono();
  router.onError(() => error('internal_error', 500));
  router.get('/roster', async context => {
    let principal: RosterReadContext | null;
    try { principal = await resolveTrustedPrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return error('restricted', 403);
    const result = await reads.list(principal);
    if (result.status === 'ok') return json(result.value, 200);
    return error(result.status === 'restricted' ? 'restricted' : 'internal_error', result.status === 'restricted' ? 403 : 500);
  });
  router.get('/roster/profiles/:profileRef', async context => {
    const url = new URL(context.req.url);
    const allowed = new Set(['period', 'from', 'to', 'scope', 'projection']);
    for (const key of url.searchParams.keys()) if (!allowed.has(key)) return error('invalid_query', 400);
    const periods = url.searchParams.getAll('period'); const froms = url.searchParams.getAll('from'); const tos = url.searchParams.getAll('to'); const scopes = url.searchParams.getAll('scope'); const projections = url.searchParams.getAll('projection');
    if (periods.length > 1 || froms.length > 1 || tos.length > 1 || scopes.length > 1 || projections.length > 1) return error('invalid_query', 400);
    const period = periods[0] ?? 'all';
    const scope = scopes[0] ?? 'all';
    const projection = projections[0];
    if (!['all', 'current-month', 'current-year', 'custom'].includes(period) || !['all', 'historical', 'strict'].includes(scope) || (projection !== undefined && projection !== 'analytics')) return error('invalid_query', 400);
    const from = froms[0]; const to = tos[0];
    if ((from !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(from)) || (to !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(to)) || (period !== 'custom' && (from !== undefined || to !== undefined))) return error('invalid_query', 400);
    const reference = context.req.param('profileRef');
    if (!reference || reference.length > 128) return error('not_found', 404);
    let principal: RosterReadContext | null;
    try { principal = await resolveTrustedPrincipal(context.req.raw); } catch { principal = null; }
    if (!principal) return error('not_found', 404);
    const result = await reads.profile(principal, reference, { period: period as RosterProfilePeriod, scope: scope as 'all' | 'historical' | 'strict', scopeProvided: scopes.length === 1, ...(projection ? { projection } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) }, context.req.header('if-none-match') ?? null);
    if (result.status === 'unchanged') return new Response(null, { status: 304, headers: { ...noStoreHeaders, etag: result.etag } });
    if (result.status === 'found') return json(result.value, 200, result.etag ? { etag: result.etag } : {});
    if (result.status === 'not-found') return error('not_found', 404);
    if (result.status === 'invalid-period') return error('invalid_query', 400);
    return error('internal_error', 500);
  });
  router.all('/roster', () => error('method_not_allowed', 405));
  router.all('/roster/profiles/:profileRef', () => error('method_not_allowed', 405));
  router.notFound(() => error('not_found', 404));
  return router;
}
