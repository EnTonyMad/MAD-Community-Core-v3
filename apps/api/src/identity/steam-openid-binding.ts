import {
  createSteamOpenIdAdapter,
  resolveSteamSessionPrincipal,
  type SteamAccountLinkResolver,
  type SteamMembershipReader,
  STEAM_LOGOUT_PATH,
} from '../steam-openid-adapter.ts';
import { D1SteamIdentityStore, type SteamSessionAuthorizationPort } from './steam-openid-d1-store.ts';

/** Options supplied only by the trusted Worker composition; origin and paths never come from Request data. */
export type D1SteamOpenIdBindingOptions = Readonly<{
  db: D1Database;
  accountLinks: SteamAccountLinkResolver;
  memberships: SteamMembershipReader;
  authorization: SteamSessionAuthorizationPort;
  publicOrigin: string;
  startPath: string;
  callbackPath: string;
  successPath: string;
  sessionCookieName: string;
  now?: () => number;
  /** Trusted provider transport override for isolated callback tests; never request-controlled. */
  fetchProvider?: typeof fetch;
}>;

export type SteamPrivateRouteBinding = Readonly<{
  /** Structural match for UnifiedApplicationPrivateRoutes; exact paths only. */
  privateRoutes: Readonly<{
    paths: readonly string[];
    fetch(request: Request): Promise<Response>;
  }>;
  /** Same D1 store instance is used by OpenID state, callback session issue, and protected request reads. */
  sessions: D1SteamIdentityStore;
  resolvePrincipal(request: Request): ReturnType<typeof resolveSteamSessionPrincipal>;
}>;

function isD1Database(value: unknown): value is D1Database {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as { prepare?: unknown; batch?: unknown };
  return typeof candidate.prepare === 'function' && typeof candidate.batch === 'function';
}

/**
 * Binds the existing Steam OpenID routes and current-session resolver to one durable D1 store.
 * It deliberately requires production Identity, Community, and Access ports and has no fixture,
 * provider override, memory fallback, Worker entrypoint, or client-controlled principal input.
 */
export function createD1SteamOpenIdBinding(options: D1SteamOpenIdBindingOptions): SteamPrivateRouteBinding {
  if (!isD1Database(options?.db) || !options.accountLinks?.resolveConfirmed
    || !options.memberships?.currentMembership || !options.authorization?.authorizeNewSession
    || !options.authorization?.authorizeCurrentSession) {
    throw new TypeError('Steam OpenID binding requires D1 and authoritative Identity, Community, and Access ports');
  }
  if (typeof options.publicOrigin !== 'string' || !options.publicOrigin
    || typeof options.startPath !== 'string' || typeof options.callbackPath !== 'string'
    || typeof options.successPath !== 'string' || typeof options.sessionCookieName !== 'string'
    || options.startPath === STEAM_LOGOUT_PATH || options.callbackPath === STEAM_LOGOUT_PATH) {
    throw new TypeError('Steam OpenID binding requires trusted origin, exact paths, and a session cookie name');
  }

  const now = options.now ?? Date.now;
  const sessions = new D1SteamIdentityStore({
    db: options.db,
    accountLinks: options.accountLinks,
    memberships: options.memberships,
    authorization: options.authorization,
    now,
  });
  const adapter = createSteamOpenIdAdapter({
    publicOrigin: options.publicOrigin,
    startPath: options.startPath,
    callbackPath: options.callbackPath,
    successPath: options.successPath,
    sessionCookieName: options.sessionCookieName,
    states: sessions,
    accountLinks: options.accountLinks,
    memberships: options.memberships,
    access: sessions,
    now,
    ...(options.fetchProvider ? { fetchProvider: options.fetchProvider } : {}),
  });
  const privateRoutes = Object.freeze({
    paths: Object.freeze([options.startPath, options.callbackPath, STEAM_LOGOUT_PATH]),
    fetch: async (request: Request) => adapter.fetch(request),
  });
  const resolvePrincipal = (request: Request) => resolveSteamSessionPrincipal(
    request,
    sessions,
    options.sessionCookieName,
    now(),
  );
  return Object.freeze({ privateRoutes, sessions, resolvePrincipal });
}
