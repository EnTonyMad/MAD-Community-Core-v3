import { createUnifiedApplicationComposition, type UnifiedApplicationCompositionDependencies } from './application-composition.ts';
import { createUnifiedApplicationRouter } from './application-router.ts';
import type { MatchReadFeature } from './application-router.ts';
import type { createUnifiedApplicationComposition as composeUnifiedApplication } from './application-composition.ts';
import { MatchReadApplication, type MatchReadAccessPort, type MatchReadContext } from '../../../modules/matches/src/application.ts';
import { D1MatchReadRepository } from '../../../modules/matches/src/persistence/d1-match-read-repository.ts';
import {
  D1SteamIdentityStore,
  type SteamSessionAuthorizationPort,
} from './identity/steam-openid-d1-store.ts';
import type { SteamAccountLinkResolver, SteamMembershipReader } from './steam-openid-adapter.ts';
import { resolveSteamSessionPrincipal } from './steam-openid-adapter.ts';

/** A server-owned runtime created by the approved shared composition factory. */
export type AuthorizedApiRuntime = ReturnType<typeof composeUnifiedApplication>;

/** Cloudflare bindings available to the production composition root. */
export type ApiWorkerBindings<AdditionalBindings extends object = object> = AdditionalBindings & {
  /** Bound by Wrangler/D1; never derived from a request value. */
  DB?: D1Database;
};

/**
 * Builds only server-owned Application dependencies. The request is deliberately
 * not passed to this factory, so it cannot be used to select a principal/grant.
 */
export type ApiApplicationDependenciesFactory<AdditionalBindings extends object = object> = (
  bindings: Readonly<ApiWorkerBindings<AdditionalBindings>>,
) => UnifiedApplicationCompositionDependencies | null | Promise<UnifiedApplicationCompositionDependencies | null>;

const noStoreHeaders = {
  'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  pragma: 'no-cache',
  expires: '0',
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
};

function json(status: number, body: Readonly<Record<string, string>>): Response {
  return new Response(JSON.stringify(body), { status, headers: noStoreHeaders });
}

function isD1Database(value: unknown): value is D1Database {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { prepare?: unknown; batch?: unknown };
  return typeof candidate.prepare === 'function' && typeof candidate.batch === 'function';
}

function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

function unavailable(): Response {
  return json(503, { error: 'service_unavailable' });
}

function health(): Response {
  return json(200, { status: 'ok' });
}

function notReady(): Response {
  return json(503, { status: 'not_ready' });
}

function ready(): Response {
  return json(200, { status: 'ready' });
}

function isAuthorizedApiRuntime(value: AuthorizedApiRuntime): boolean {
  return Boolean(value?.app && typeof value.app.fetch === 'function' && typeof value.fetch === 'function');
}

/**
 * Production matches read wiring. Identity/session resolution and current Access
 * grants remain explicit server-owned dependencies supplied by their modules.
 */
export function createD1MatchReadFeature(
  database: D1Database,
  access: MatchReadAccessPort,
  resolvePrincipal: (request: Request) => Promise<MatchReadContext | null>,
): MatchReadFeature {
  if (!isD1Database(database)) throw new TypeError('Match reads require a Cloudflare D1 binding');
  return {
    application: new MatchReadApplication(access, new D1MatchReadRepository(database)),
    resolvePrincipal,
  };
}

/** Explicit server-owned ports needed to bind C's durable session store to B's D1 match reads. */
export type D1SteamMatchReadPorts = Readonly<{
  accountLinks: SteamAccountLinkResolver;
  memberships: SteamMembershipReader;
  sessionAuthorization: SteamSessionAuthorizationPort;
  matchAccess: MatchReadAccessPort;
  sessionCookieName?: string;
  now?: () => number;
}>;

/**
 * Creates the protected match read dependencies for an injected Worker factory.
 * The default Worker deliberately does not call this without real Identity,
 * Community and Access adapters.
 */
export function createD1SteamMatchReadDependencies(
  database: D1Database,
  ports: D1SteamMatchReadPorts,
): UnifiedApplicationCompositionDependencies {
  if (!isD1Database(database) || !ports?.accountLinks || !ports?.memberships
    || !ports?.sessionAuthorization || !ports?.matchAccess) {
    throw new TypeError('D1 protected reads require explicit Identity, Community and Access ports');
  }
  const now = ports.now ?? Date.now;
  const sessions = new D1SteamIdentityStore({
    db: database,
    accountLinks: ports.accountLinks,
    memberships: ports.memberships,
    authorization: ports.sessionAuthorization,
    now,
  });
  const resolvePrincipal = (request: Request) => resolveSteamSessionPrincipal(
    request,
    sessions,
    ports.sessionCookieName ?? '__Host-mad_session',
    now(),
  );
  return {
    reads: {
      matches: createD1MatchReadFeature(database, ports.matchAccess, resolvePrincipal),
    },
  };
}

/**
 * Cloudflare Worker composition root. It accepts a typed, server-side factory
 * that consumes real Worker bindings and mounts the resulting dependencies
 * through createUnifiedApplicationComposition. Without a factory, a D1 binding,
 * or a valid composition, protected features remain unavailable.
 */
export function createCloudflareApiWorker<AdditionalBindings extends object = object>(
  createDependencies?: ApiApplicationDependenciesFactory<AdditionalBindings>,
) {
  const healthOnly = createUnifiedApplicationRouter();
  const runtimes = new WeakMap<object, Promise<AuthorizedApiRuntime | null>>();

  async function runtimeFor(bindings: ApiWorkerBindings<AdditionalBindings> | undefined): Promise<AuthorizedApiRuntime | null> {
    if (!createDependencies || typeof bindings !== 'object' || bindings === null || !isD1Database(bindings.DB)) return null;
    const key = bindings as object;
    const existing = runtimes.get(key);
    if (existing) return existing;

    const pending = Promise.resolve()
      .then(() => createDependencies(bindings))
      .then(dependencies => dependencies ? createUnifiedApplicationComposition(dependencies) : null)
      .then(runtime => runtime && isAuthorizedApiRuntime(runtime) ? runtime : null)
      .catch(() => {
        runtimes.delete(key);
        return null;
      });
    runtimes.set(key, pending);
    return pending;
  }

  return Object.freeze({
    async fetch(
      request: Request,
      bindings?: ApiWorkerBindings<AdditionalBindings>,
      _executionContext?: ExecutionContext,
    ): Promise<Response> {
      const url = new URL(request.url);
      if (request.method === 'GET' && url.pathname === '/health') return health();

      if (request.method === 'GET' && url.pathname === '/ready') {
        const runtime = await runtimeFor(bindings);
        if (!runtime || !bindings || !isD1Database(bindings.DB)) return notReady();
        try {
          const result = await bindings.DB.prepare('SELECT 1 AS ready').first<{ ready: number }>();
          return result?.ready === 1 ? ready() : notReady();
        } catch {
          return notReady();
        }
      }

      if (isApiPath(url.pathname)) {
        const runtime = await runtimeFor(bindings);
        return runtime ? runtime.fetch(request) : unavailable();
      }

      return healthOnly.fetch(request);
    },
  });
}

/** Explicit local/test entry for an already-authorized composed runtime. */
export function createApiEntrypoint(runtime?: AuthorizedApiRuntime) {
  if (runtime !== undefined && !isAuthorizedApiRuntime(runtime)) {
    throw new TypeError('API runtime must be an explicitly composed application');
  }
  const healthOnly = createUnifiedApplicationRouter();
  return Object.freeze({
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      if (request.method === 'GET' && url.pathname === '/health') return health();
      if (request.method === 'GET' && url.pathname === '/ready') return runtime ? ready() : notReady();
      if (isApiPath(url.pathname)) return runtime ? runtime.fetch(request) : unavailable();
      return healthOnly.fetch(request);
    },
  });
}

export { createUnifiedApplicationRouter } from './application-router.ts';
export { createUnifiedApplicationComposition } from './application-composition.ts';

/** Public Worker has no test principal or read adapter until real dependencies are composed. */
export default createCloudflareApiWorker();
