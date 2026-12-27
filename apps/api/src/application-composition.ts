import type { Hono } from 'hono';
import { createUnifiedApplicationRouter, type CommunityLifeReadFeature, type MatchReadFeature, type RosterReadFeature } from './application-router.ts';

export type UnifiedApplicationRouteMount = { basePath: string; application: Hono };
export type UnifiedApplicationPrivateRoutes = {
  /** Exact, explicitly supplied identity/session paths; unmatched requests never reach this adapter. */
  paths: readonly string[];
  fetch(request: Request): Promise<Response>;
};

export type UnifiedApplicationCompositionDependencies = {
  reads: {
    matches: MatchReadFeature;
    roster?: RosterReadFeature;
    communityLife?: CommunityLifeReadFeature;
  };
  routeMounts?: readonly UnifiedApplicationRouteMount[];
  privateRoutes?: UnifiedApplicationPrivateRoutes;
  /** Optional server-only shell policy. It must resolve current trusted session state. */
  resolveShellMode?(request: Request): Promise<'internal' | 'public-card'>;
};

/**
 * Shared composition boundary for an already-authorized Application stack.
 * It only mounts injected feature adapters; it owns no identity, grants,
 * persistence, test fixtures, or production defaults.
 */
export function createUnifiedApplicationComposition(dependencies: UnifiedApplicationCompositionDependencies) {
  const matches = dependencies?.reads?.matches;
  if (!matches?.application || typeof matches.resolvePrincipal !== 'function') {
    throw new TypeError('Unified application composition requires a match Application and trusted principal resolver');
  }
  for (const feature of [dependencies.reads.roster, dependencies.reads.communityLife]) {
    if (feature && (!feature.application || typeof feature.resolvePrincipal !== 'function')) {
      throw new TypeError('Every mounted read feature requires its Application and trusted principal resolver');
    }
  }

  const app = createUnifiedApplicationRouter(dependencies.reads);
  for (const mount of dependencies.routeMounts ?? []) {
    if (!mount || !mount.basePath.startsWith('/') || !mount.application || typeof mount.application.fetch !== 'function') {
      throw new TypeError('Application route mounts require an absolute base path and an injected HTTP adapter');
    }
    app.route(mount.basePath, mount.application);
  }

  const privateRouteMap = new Map<string, UnifiedApplicationPrivateRoutes['fetch']>();
  if (dependencies.privateRoutes) {
    if (typeof dependencies.privateRoutes.fetch !== 'function' || dependencies.privateRoutes.paths.length === 0) {
      throw new TypeError('Private routes require exact paths and an injected trusted adapter');
    }
    for (const pathname of dependencies.privateRoutes.paths) {
      if (!pathname.startsWith('/') || privateRouteMap.has(pathname)) {
        throw new TypeError('Private route paths must be unique absolute paths');
      }
      privateRouteMap.set(pathname, dependencies.privateRoutes.fetch);
    }
  }

  return Object.freeze({
    app,
    privatePaths: Object.freeze([...privateRouteMap.keys()]),
    ...(dependencies.resolveShellMode ? { resolveShellMode: dependencies.resolveShellMode } : {}),
    async fetch(request: Request): Promise<Response> {
      const privateFetch = privateRouteMap.get(new URL(request.url).pathname);
      return privateFetch ? privateFetch(request) : app.fetch(request);
    },
  });
}
