import { Hono } from 'hono';
import type { MatchReadApplication, MatchReadContext } from '../../../modules/matches/src/application.ts';
import type { RosterReadApplication, RosterReadContext } from '../../../modules/community/src/roster-application.ts';
import type { CommunityLifeReadApplication, CommunityLifeReadContext } from '../../../modules/community/src/community-life-application.ts';
import { createMatchReadHttpAdapter } from './matches-read-adapter.ts';
import { createRosterReadHttpAdapter } from './roster-read-adapter.ts';
import { createCommunityLifeReadHttpAdapter } from './community-life-read-adapter.ts';

export type MatchReadFeature = {
  application: MatchReadApplication;
  /** Trusted server-side resolver. It must not derive a principal or grants from request input. */
  resolvePrincipal(request: Request): Promise<MatchReadContext | null>;
};

export type RosterReadFeature = {
  application: RosterReadApplication;
  /** Trusted server-side resolver. It must not derive a principal or grants from request input. */
  resolvePrincipal(request: Request): Promise<RosterReadContext | null>;
};

export type CommunityLifeReadFeature = {
  application: CommunityLifeReadApplication;
  /** Trusted server-side resolver. It must not derive a principal or grants from request input. */
  resolvePrincipal(request: Request): Promise<CommunityLifeReadContext | null>;
};

/**
 * Unified server composition for explicitly injected, authorized Application reads.
 * Missing features are not mounted. This function has no synthetic identity, persistence,
 * or client-controlled grant defaults; callers must supply the trusted dependencies.
 */
export function createUnifiedApplicationRouter(features: {
  matches?: MatchReadFeature;
  roster?: RosterReadFeature;
  communityLife?: CommunityLifeReadFeature;
} = {}): Hono {
  const app = new Hono();
  app.get('/health', context => context.json({ status: 'ok' as const }));

  if (features.matches) {
    app.route('/api', createMatchReadHttpAdapter(features.matches.application, features.matches.resolvePrincipal));
  }
  if (features.roster) {
    app.route('/api', createRosterReadHttpAdapter(features.roster.application, features.roster.resolvePrincipal));
  }
  if (features.communityLife) {
    app.route('/api', createCommunityLifeReadHttpAdapter(features.communityLife.application, features.communityLife.resolvePrincipal));
  }

  app.notFound(context => {
    if (context.req.path === '/api' || context.req.path.startsWith('/api/')) {
      return new Response(JSON.stringify({ error: 'not_found' }), {
        status: 404,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
          pragma: 'no-cache',
          expires: '0',
          'x-content-type-options': 'nosniff',
        },
      });
    }
    return context.json({ error: 'not_found' }, 404);
  });
  return app;
}
