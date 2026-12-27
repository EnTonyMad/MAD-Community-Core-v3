import { Hono } from 'hono';
import type {
  CommunityAdminApplication,
  CommunityAdminContext,
} from '../../../modules/community/src/community-admin.ts';
import type {
  CommunityAdminAuditResponseDto,
  CommunityAdminControlMutationResponseDto,
  CommunityAdminErrorDto,
  CommunityAdminGrantSiteAdminResponseDto,
  CommunityAdminOverviewResponseDto,
  CommunityAdminRevokeSiteAdminResponseDto,
} from '../../../packages/contracts/src/community-admin-http.ts';

const NO_STORE = { 'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate', Vary: 'authorization, cookie', 'X-Content-Type-Options': 'nosniff' } as const;

export function createCommunityAdminHttpAdapter(
  application: CommunityAdminApplication,
  resolvePrincipal: (request: Request) => Promise<CommunityAdminContext | null>,
): Hono {
  if (!application || typeof resolvePrincipal !== 'function') {
    throw new TypeError('Community Admin HTTP adapter requires application and trusted principal resolver');
  }
  const app = new Hono();
  app.use('*', async (c, next) => { await next(); for (const [name, value] of Object.entries(NO_STORE)) c.header(name, value); });

  app.get('/admin/overview', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) {
      return c.json<CommunityAdminErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    const result = await application.overview(principal);
    if (result.status === 'restricted') {
      return c.json<CommunityAdminErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    if (result.status === 'unavailable') {
      return c.json<CommunityAdminErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    }
    return c.json<CommunityAdminOverviewResponseDto>(result, 200, NO_STORE);
  });

  app.patch('/admin/automation/:controlKey', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) {
      return c.json<CommunityAdminErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    const controlKey = c.req.param('controlKey');
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json<CommunityAdminErrorDto>({ status: 'invalid', error: 'invalid_json' }, 400, NO_STORE);
    }
    const result = await application.updateControl(principal, controlKey, body);
    if (result.status === 'restricted') {
      return c.json<CommunityAdminErrorDto>({ status: 'restricted', error: result.reason ?? 'access_denied' }, 403, NO_STORE);
    }
    if (result.status === 'invalid') {
      return c.json<CommunityAdminErrorDto>({ status: 'invalid', error: result.reason }, 400, NO_STORE);
    }
    if (result.status === 'not_found') {
      return c.json<CommunityAdminErrorDto>({ status: 'not_found', error: 'control_not_found' }, 404, NO_STORE);
    }
    if (result.status === 'conflict') {
      return c.json<CommunityAdminErrorDto>({ status: 'conflict', error: 'revision_conflict' }, 409, NO_STORE);
    }
    if (result.status === 'unavailable') {
      return c.json<CommunityAdminErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    }
    return c.json<CommunityAdminControlMutationResponseDto>(result, 200, NO_STORE);
  });

  app.post('/admin/automation/:controlKey/rollback', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) {
      return c.json<CommunityAdminErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    const controlKey = c.req.param('controlKey');
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json<CommunityAdminErrorDto>({ status: 'invalid', error: 'invalid_json' }, 400, NO_STORE);
    }
    const result = await application.rollbackControl(principal, controlKey, body);
    if (result.status === 'restricted') {
      return c.json<CommunityAdminErrorDto>({ status: 'restricted', error: result.reason ?? 'access_denied' }, 403, NO_STORE);
    }
    if (result.status === 'invalid') {
      return c.json<CommunityAdminErrorDto>({ status: 'invalid', error: result.reason }, 400, NO_STORE);
    }
    if (result.status === 'not_found') {
      return c.json<CommunityAdminErrorDto>({ status: 'not_found', error: 'control_not_found' }, 404, NO_STORE);
    }
    if (result.status === 'conflict') {
      return c.json<CommunityAdminErrorDto>({ status: 'conflict', error: 'revision_conflict' }, 409, NO_STORE);
    }
    if (result.status === 'unavailable') {
      return c.json<CommunityAdminErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    }
    return c.json<CommunityAdminControlMutationResponseDto>(result, 200, NO_STORE);
  });

  app.post('/admin/technical-grants/site-administrator', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) {
      return c.json<CommunityAdminErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    const idempotencyKey = c.req.header('Idempotency-Key') ?? '';
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json<CommunityAdminErrorDto>({ status: 'invalid', error: 'invalid_json' }, 400, NO_STORE);
    }
    const result = await application.grantSiteAdmin(principal, idempotencyKey, body);
    if (result.status === 'restricted') {
      return c.json<CommunityAdminErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    if (result.status === 'invalid') {
      return c.json<CommunityAdminErrorDto>({ status: 'invalid', error: result.reason }, 400, NO_STORE);
    }
    if (result.status === 'not_found') {
      return c.json<CommunityAdminErrorDto>({ status: 'not_found', error: 'member_not_found' }, 404, NO_STORE);
    }
    if (result.status === 'conflict') {
      return c.json<CommunityAdminErrorDto>({ status: 'conflict', error: 'grant_conflict' }, 409, NO_STORE);
    }
    if (result.status === 'unavailable') {
      return c.json<CommunityAdminErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    }
    return c.json<CommunityAdminGrantSiteAdminResponseDto>(result, 200, NO_STORE);
  });

  app.post('/admin/technical-grants/site-administrator/revoke', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) return c.json<CommunityAdminErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    let body: unknown;
    try { body = await c.req.json(); } catch { return c.json<CommunityAdminErrorDto>({ status: 'invalid', error: 'invalid_json' }, 400, NO_STORE); }
    const result = await application.revokeSiteAdmin(principal, c.req.header('Idempotency-Key') ?? '', body);
    if (result.status === 'restricted') return c.json<CommunityAdminErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    if (result.status === 'invalid') return c.json<CommunityAdminErrorDto>({ status: 'invalid', error: result.reason }, 400, NO_STORE);
    if (result.status === 'not_found') return c.json<CommunityAdminErrorDto>({ status: 'not_found', error: 'member_not_found' }, 404, NO_STORE);
    if (result.status === 'conflict') return c.json<CommunityAdminErrorDto>({ status: 'conflict', error: 'grant_conflict' }, 409, NO_STORE);
    if (result.status === 'unavailable') return c.json<CommunityAdminErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    if (result.status !== 'revoked') return c.json<CommunityAdminErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    return c.json<CommunityAdminRevokeSiteAdminResponseDto>(result, 200, NO_STORE);
  });

  app.get('/admin/audit', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) {
      return c.json<CommunityAdminErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    const result = await application.listAudit(principal);
    if (result.status === 'restricted') {
      return c.json<CommunityAdminErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    if (result.status === 'unavailable') {
      return c.json<CommunityAdminErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    }
    return c.json<CommunityAdminAuditResponseDto>(result, 200, NO_STORE);
  });

  app.get('/admin/readiness', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) {
      return c.json<CommunityAdminErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    const result = await application.readiness(principal);
    if (result.status === 'restricted') {
      return c.json<CommunityAdminErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    if (result.status === 'unavailable') {
      return c.json<CommunityAdminErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    }
    return c.json(result.readiness, 200, NO_STORE);
  });

  return app;
}
