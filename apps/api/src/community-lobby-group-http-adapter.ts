import { Hono } from 'hono';
import type {
  CommunityLobbyGroupApplication,
  CommunityLobbyGroupContext,
} from '../../../modules/community/src/community-lobby-group.ts';
import type {
  CommunityLobbyActiveResponseDto,
  CommunityLobbyGroupErrorDto,
  CommunityLobbyInvitationMutationResponseDto,
} from '../../../packages/contracts/src/community-lobby-http.ts';

const NO_STORE = {
  'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  Vary: 'authorization, cookie',
  'X-Content-Type-Options': 'nosniff',
} as const;

export function createCommunityLobbyGroupHttpAdapter(
  application: CommunityLobbyGroupApplication,
  resolvePrincipal: (request: Request) => Promise<CommunityLobbyGroupContext | null>,
): Hono {
  if (!application || typeof resolvePrincipal !== 'function') {
    throw new TypeError('Community Lobby Group HTTP adapter requires application and trusted principal resolver');
  }
  const app = new Hono();

  app.get('/community-life/lobby/active', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    const result = await application.readActive(principal);
    if (result.status === 'restricted') {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    if (result.status === 'unavailable') {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    }
    return c.json<CommunityLobbyActiveResponseDto>(result, 200, NO_STORE);
  });

  app.post('/community-life/lobby/invitations', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    const idempotencyKey = c.req.header('Idempotency-Key') ?? '';
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'invalid', error: 'invalid_json' }, 400, NO_STORE);
    }
    const result = await application.invite(principal, idempotencyKey, body);
    if (result.status === 'restricted') {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    if (result.status === 'invalid') {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'invalid', error: result.reason }, 400, NO_STORE);
    }
    if (result.status === 'not_found') {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'not_found', error: 'member_not_active' }, 404, NO_STORE);
    }
    if (result.status === 'conflict') {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'conflict', error: 'idempotency_conflict' }, 409, NO_STORE);
    }
    if (result.status === 'unavailable') {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    }
    return c.json<CommunityLobbyInvitationMutationResponseDto>(result, 201, NO_STORE);
  });

  app.post('/community-life/lobby/invitations/:invitationId/respond', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    const invitationId = c.req.param('invitationId');
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'invalid', error: 'invalid_json' }, 400, NO_STORE);
    }
    const result = await application.respond(principal, invitationId, body);
    if (result.status === 'restricted') {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    if (result.status === 'invalid') {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'invalid', error: result.reason }, 400, NO_STORE);
    }
    if (result.status === 'not_found') {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'not_found', error: 'invitation_not_found' }, 404, NO_STORE);
    }
    if (result.status === 'conflict') {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'conflict', error: 'revision_conflict' }, 409, NO_STORE);
    }
    if (result.status === 'unavailable') {
      return c.json<CommunityLobbyGroupErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    }
    return c.json<CommunityLobbyInvitationMutationResponseDto>(result, 200, NO_STORE);
  });

  return app;
}
