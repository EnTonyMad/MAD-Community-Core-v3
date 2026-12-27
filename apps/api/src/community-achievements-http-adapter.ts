import { Hono } from 'hono';
import type {
  CommunityAchievementsApplication,
  CommunityAchievementsContext,
} from '../../../modules/community/src/community-achievements.ts';
import type {
  CommunityAchievementMutationResponseDto,
  CommunityAchievementsErrorDto,
  CommunityAchievementsListResponseDto,
} from '../../../packages/contracts/src/community-achievements-http.ts';

const NO_STORE = {
  'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  Vary: 'authorization, cookie',
  'X-Content-Type-Options': 'nosniff',
} as const;

export function createCommunityAchievementsHttpAdapter(
  application: CommunityAchievementsApplication,
  resolvePrincipal: (request: Request) => Promise<CommunityAchievementsContext | null>,
): Hono {
  if (!application || typeof resolvePrincipal !== 'function') {
    throw new TypeError('Community Achievements HTTP adapter requires application and trusted principal resolver');
  }
  const app = new Hono();

  app.get('/community-life/achievements', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) {
      return c.json<CommunityAchievementsErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    const result = await application.list(principal);
    if (result.status === 'restricted') {
      return c.json<CommunityAchievementsErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    if (result.status === 'unavailable') {
      return c.json<CommunityAchievementsErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    }
    return c.json<CommunityAchievementsListResponseDto>(result, 200, NO_STORE);
  });

  app.post('/community-life/achievements', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) {
      return c.json<CommunityAchievementsErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    const idempotencyKey = c.req.header('Idempotency-Key') ?? '';
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json<CommunityAchievementsErrorDto>({ status: 'invalid', error: 'invalid_json' }, 400, NO_STORE);
    }
    const result = await application.create(principal, idempotencyKey, body);
    if (result.status === 'restricted') {
      return c.json<CommunityAchievementsErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    if (result.status === 'invalid') {
      return c.json<CommunityAchievementsErrorDto>({ status: 'invalid', error: result.reason }, 400, NO_STORE);
    }
    if (result.status === 'not_found') {
      return c.json<CommunityAchievementsErrorDto>({ status: 'not_found', error: 'holder_not_found' }, 404, NO_STORE);
    }
    if (result.status === 'conflict') {
      return c.json<CommunityAchievementsErrorDto>({ status: 'conflict', error: 'idempotency_conflict' }, 409, NO_STORE);
    }
    if (result.status === 'unavailable') {
      return c.json<CommunityAchievementsErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    }
    return c.json<CommunityAchievementMutationResponseDto>(result, 201, NO_STORE);
  });

  app.patch('/community-life/achievements/:achievementId', async c => {
    const principal = await resolvePrincipal(c.req.raw);
    if (!principal) {
      return c.json<CommunityAchievementsErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    const achievementId = c.req.param('achievementId');
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json<CommunityAchievementsErrorDto>({ status: 'invalid', error: 'invalid_json' }, 400, NO_STORE);
    }
    const result = await application.update(principal, achievementId, body);
    if (result.status === 'restricted') {
      return c.json<CommunityAchievementsErrorDto>({ status: 'restricted', error: 'access_denied' }, 403, NO_STORE);
    }
    if (result.status === 'invalid') {
      return c.json<CommunityAchievementsErrorDto>({ status: 'invalid', error: result.reason }, 400, NO_STORE);
    }
    if (result.status === 'not_found') {
      return c.json<CommunityAchievementsErrorDto>({ status: 'not_found', error: 'achievement_not_found' }, 404, NO_STORE);
    }
    if (result.status === 'conflict') {
      return c.json<CommunityAchievementsErrorDto>({ status: 'conflict', error: 'revision_conflict' }, 409, NO_STORE);
    }
    if (result.status === 'unavailable') {
      return c.json<CommunityAchievementsErrorDto>({ status: 'unavailable', error: 'service_unavailable' }, 503, NO_STORE);
    }
    return c.json<CommunityAchievementMutationResponseDto>(result, 200, NO_STORE);
  });

  return app;
}
