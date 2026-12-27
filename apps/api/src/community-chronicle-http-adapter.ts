import { Hono } from 'hono';
import type {
  CommunityChronicleApplication,
  CommunityChronicleContext,
} from '../../../modules/community/src/community-chronicle.ts';
import type {
  CommunityChronicleErrorDto,
  CommunityChronicleListResponseDto,
  CommunityChronicleMutationResponseDto,
} from '../../../packages/contracts/src/community-chronicle-http.ts';

const NO_STORE = {
  'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  Vary: 'authorization, cookie',
  'X-Content-Type-Options': 'nosniff',
} as const;

export function createCommunityChronicleHttpAdapter(
  application: CommunityChronicleApplication,
  resolvePrincipal: (request: Request) => Promise<CommunityChronicleContext | null>,
): Hono {
  if (!application || typeof resolvePrincipal !== 'function') {
    throw new TypeError('Community Chronicle HTTP adapter requires application and trusted principal resolver');
  }
  const app = new Hono();

  app.get('/community-life/chronicle', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) {
      return c.json<CommunityChronicleErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    const result = await application.list(principal);
    if (result.status === 'restricted') {
      return c.json<CommunityChronicleErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    if (result.status === 'unavailable') {
      return c.json<CommunityChronicleErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    }
    return c.json<CommunityChronicleListResponseDto>(
      { status: result.status, items: result.items, permissions: result.permissions },
      200,
      NO_STORE,
    );
  });

  app.post('/community-life/chronicle', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) {
      return c.json<CommunityChronicleErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    const idempotencyKey = c.req.header('Idempotency-Key') ?? '';
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json<CommunityChronicleErrorDto>({ status: 'invalid', error: 'invalid_json' }, 400, NO_STORE);
    }
    const result = await application.create(principal, idempotencyKey, body);
    if (result.status === 'restricted') {
      return c.json<CommunityChronicleErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    if (result.status === 'invalid') {
      return c.json<CommunityChronicleErrorDto>({ status: 'invalid', error: result.reason }, 400, NO_STORE);
    }
    if (result.status === 'unavailable') {
      return c.json<CommunityChronicleErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    }
    return c.json<CommunityChronicleMutationResponseDto>({ status: 'created', item: result.item }, 201, NO_STORE);
  });

  app.patch('/community-life/chronicle/:entryId', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) {
      return c.json<CommunityChronicleErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    const entryId = c.req.param('entryId');
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json<CommunityChronicleErrorDto>({ status: 'invalid', error: 'invalid_json' }, 400, NO_STORE);
    }
    const result = await application.update(principal, entryId, body);
    if (result.status === 'restricted') {
      return c.json<CommunityChronicleErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    if (result.status === 'invalid') {
      return c.json<CommunityChronicleErrorDto>({ status: 'invalid', error: result.reason }, 400, NO_STORE);
    }
    if (result.status === 'not_found') {
      return c.json<CommunityChronicleErrorDto>({ status: 'not_found', error: 'chronicle_entry_not_found' }, 404, NO_STORE);
    }
    if (result.status === 'conflict') {
      return c.json<CommunityChronicleErrorDto>({ status: 'conflict', error: 'revision_conflict' }, 409, NO_STORE);
    }
    if (result.status === 'unavailable') {
      return c.json<CommunityChronicleErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    }
    return c.json<CommunityChronicleMutationResponseDto>({ status: 'updated', item: result.item }, 200, NO_STORE);
  });

  return app;
}
