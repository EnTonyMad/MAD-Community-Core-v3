import { createUnifiedApplicationComposition, type UnifiedApplicationCompositionDependencies } from './application-composition.ts';
import { createUnifiedApplicationRouter } from './application-router.ts';
import type { MatchReadFeature } from './application-router.ts';
import type { createUnifiedApplicationComposition as composeUnifiedApplication } from './application-composition.ts';
import { MatchReadApplication, type MatchArchiveSummaryGuardInput, type MatchProfileProjection, type MatchReadAccessPort, type MatchReadContext, type MatchReadField, type OpaqueProfileReference } from '../../../modules/matches/src/application.ts';
import { D1MatchReadRepository } from '../../../modules/matches/src/persistence/d1-match-read-repository.ts';
import { kyivCalendarBounds, kyivCalendarRangeBounds } from '../../../modules/matches/src/domain.ts';
import { RosterReadApplication, type RosterAggregateProfile, type RosterReadAccessPort, type RosterReadContext, type RosterReadField, type RosterProfileRange } from '../../../modules/community/src/roster-application.ts';
import { D1SteamRosterDirectory, createD1SteamCommunityReaders, type CommunityRosterProfileReferencePort } from '../../../modules/community/src/persistence/d1-steam-readers.ts';
import {
  createD1SteamOpenIdBinding,
  type D1SteamOpenIdBindingOptions,
  type SteamPrivateRouteBinding,
} from './identity/steam-openid-binding.ts';
import { CommunityLobbyApplication } from '../../../modules/community/src/community-lobby.ts';
import { createCommunityLobbyD1Store } from './community-lobby-d1-store.ts';
import { createCommunityLobbyHttpAdapter } from './community-lobby-http-adapter.ts';
import { CommunityCharterApplication } from '../../../modules/community/src/community-charter.ts';
import { createCommunityCharterD1Store } from './community-charter-d1-store.ts';
import { createCommunityCharterHttpAdapter } from './community-charter-http-adapter.ts';
import { CommunityMediaApplication, MEDIA_MODERATOR_ROLES } from '../../../modules/community/src/community-media.ts';
import { createCommunityMediaD1Store } from './community-media-d1-store.ts';
import { createCommunityMediaHttpAdapter } from './community-media-http-adapter.ts';
import { CommunityAssemblyApplication, ASSEMBLY_MODERATOR_ROLES } from '../../../modules/community/src/community-assembly.ts';
import { createCommunityAssemblyD1Store } from './community-assembly-d1-store.ts';
import { createCommunityAssemblyHttpAdapter } from './community-assembly-http-adapter.ts';
import { CommunityChronicleApplication, CHRONICLE_EDITOR_ROLES } from '../../../modules/community/src/community-chronicle.ts';
import { createCommunityChronicleD1Store } from './community-chronicle-d1-store.ts';
import { createCommunityChronicleHttpAdapter } from './community-chronicle-http-adapter.ts';
import {
  AUTOMATION_MANAGER_ROLES,
  AUDIT_VIEWER_ROLES,
  CommunityAdminApplication,
  SITE_ADMIN_GRANTOR_ROLES,
} from '../../../modules/community/src/community-admin.ts';
import {
  createCommunityAdminD1Store,
  hasActiveSiteAdministratorGrant,
} from './community-admin-d1-store.ts';
import { createCommunityAdminHttpAdapter } from './community-admin-http-adapter.ts';
import { CommunityLobbyGroupApplication } from '../../../modules/community/src/community-lobby-group.ts';
import { createCommunityLobbyGroupD1Store } from './community-lobby-group-d1-store.ts';
import { createCommunityLobbyGroupHttpAdapter } from './community-lobby-group-http-adapter.ts';
import {
  ACHIEVEMENTS_MANAGER_ROLES,
  CommunityAchievementsApplication,
} from '../../../modules/community/src/community-achievements.ts';
import { createCommunityAchievementsD1Store } from './community-achievements-d1-store.ts';
import { createCommunityAchievementsCandidateReadPort } from './community-achievements-candidate-read.ts';
import { createCommunityAchievementsHttpAdapter } from './community-achievements-http-adapter.ts';
import { STEAM_LOGOUT_PATH } from './steam-openid-adapter.ts';
import {
  createD1SteamAccessBinding,
  isRecoveryGateOpen,
  type D1SteamAccessBindingOptions,
} from './identity/steam-session-access-policy.ts';
import {
  CALENDAR_APPROVED_AUDIENCES,
  CALENDAR_ORGANIZER_ROLES,
  composeCommunityLifeCalendarCommandApplication,
  type CommunityLifeCalendarCommandAccessPort,
  type CommunityLifeCalendarEventInput,
  type CommunityLifeCommandContext,
} from '../../../modules/community/src/community-life-calendar-command.ts';
import {
  composeCommunityLifeReadApplication,
  type CommunityLifeAccessPort,
  type CommunityLifeContentPort,
  type CommunityLifeReadContext,
} from '../../../modules/community/src/community-life-application.ts';
import { CommunityLifeFreshnessFence } from '../../../modules/community/src/community-life-freshness.ts';
import { createCommunityLifeCalendarCommandAdapter } from './community-life-calendar-command-adapter.ts';
import { createCommunityLifeReadHttpAdapter } from './community-life-read-adapter.ts';
import { createCommunityLifeCalendarD1Store } from './community-life-calendar-d1-store.ts';
import { Hono } from 'hono';

/** A server-owned runtime created by the approved shared composition factory. */
export type AuthorizedApiRuntime = ReturnType<typeof composeUnifiedApplication>;

/** Cloudflare bindings available to the production composition root. */
export type ApiWorkerBindings<AdditionalBindings extends object = object> = AdditionalBindings & {
  /** Bound by Wrangler/D1; never derived from a request value. */
  DB?: D1Database;
  /** Static shell binding. It is used only when the isolated web opt-in is enabled. */
  ASSETS?: Readonly<{ fetch(request: Request): Promise<Response> }>;
  /** Explicit server binding; absent in the default/public Worker configuration. */
  MAD_ISOLATED_WEB_ENABLED?: string;
  MAD_PUBLIC_ORIGIN?: string;
  MAD_STEAM_START_PATH?: string;
  MAD_STEAM_CALLBACK_PATH?: string;
  MAD_STEAM_SUCCESS_PATH?: string;
  MAD_SESSION_COOKIE_NAME?: string;
};

type D1SteamWorkerConfiguration = Readonly<{
  publicOrigin: string;
  startPath: string;
  callbackPath: string;
  successPath: string;
  sessionCookieName: string;
}>;

function validWorkerPath(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')
    && !/[?#\\]/.test(value) && value.length < 256;
}

function validWorkerOrigin(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value && !url.username && !url.password;
  } catch {
    return false;
  }
}

function d1SteamWorkerConfiguration(
  bindings: ApiWorkerBindings<object> | undefined,
): D1SteamWorkerConfiguration | null {
  if (!bindings || !isD1Database(bindings.DB)
    || !validWorkerOrigin(bindings.MAD_PUBLIC_ORIGIN)
    || !validWorkerPath(bindings.MAD_STEAM_START_PATH)
    || !validWorkerPath(bindings.MAD_STEAM_CALLBACK_PATH)
    || !validWorkerPath(bindings.MAD_STEAM_SUCCESS_PATH)
    || bindings.MAD_STEAM_START_PATH === bindings.MAD_STEAM_CALLBACK_PATH
    || !/^__Host-[A-Za-z0-9_-]{1,80}$/.test(bindings.MAD_SESSION_COOKIE_NAME ?? '')) return null;
  return Object.freeze({
    publicOrigin: bindings.MAD_PUBLIC_ORIGIN,
    startPath: bindings.MAD_STEAM_START_PATH,
    callbackPath: bindings.MAD_STEAM_CALLBACK_PATH,
    successPath: bindings.MAD_STEAM_SUCCESS_PATH,
    sessionCookieName: bindings.MAD_SESSION_COOKIE_NAME!,
  });
}

function defaultWorkerDependencies(
  bindings: Readonly<ApiWorkerBindings<object>>,
): UnifiedApplicationCompositionDependencies | null {
  const config = d1SteamWorkerConfiguration(bindings as ApiWorkerBindings<object>);
  if (!config || !isD1Database(bindings.DB)) return null;
  return createD1SteamAccessComposition(bindings.DB, config).dependencies;
}

// Readiness represents the mounted default D1 feature set, not merely that the
// binding can execute a trivial query. These names are the exact tables read by
// the existing Steam/session, canonical match/roster and Lobby adapters.
const DEFAULT_WORKER_TABLES = Object.freeze([
  'steam_sign_in_states', 'access_sessions',
  'community_external_account_links', 'community_roster_members',
  'match_read_state', 'match_read_cursors', 'match_canonical_records',
  'match_participations', 'match_opaque_references', 'community_lobby_play_intents', 'community_nickname_periods',
  'community_charter_revisions', 'community_media_items', 'community_media_audit',
  'community_assembly_threads', 'community_assembly_replies',
  'community_chronicle_entries', 'community_chronicle_audit',
  'community_technical_grants', 'community_automation_controls', 'community_admin_audit',
  'community_lobby_invitations',
  'community_achievements', 'community_achievements_audit',
  'community_recovery_gate', 'community_processing_restrictions', 'community_recovery_obligations',
]);
const MATCH_READ_VIEW_ID = 'canonical-match-list-v1';

async function defaultWorkerReady(bindings: Readonly<ApiWorkerBindings<object>>): Promise<boolean> {
  if (!isD1Database(bindings.DB)) return false;
  const tables = await bindings.DB.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name IN (${DEFAULT_WORKER_TABLES.map(() => '?').join(', ')})`)
    .bind(...DEFAULT_WORKER_TABLES)
    .all<{ name: string }>();
  const present = new Set((tables.results ?? []).map(row => row.name));
  if (!DEFAULT_WORKER_TABLES.every(name => present.has(name))) return false;
  const view = await bindings.DB.prepare('SELECT revision FROM match_read_state WHERE view_id = ?')
    .bind(MATCH_READ_VIEW_ID)
    .first<{ revision: number }>();
  if (view === null || !Number.isSafeInteger(view.revision) || view.revision < 0) return false;
  return isRecoveryGateOpen(bindings.DB);
}

type IsolatedShellConfiguration = Readonly<{
  assets: NonNullable<ApiWorkerBindings<object>['ASSETS']>;
  publicOrigin: string;
  steamStartPath: string;
  steamLogoutPath: string;
}>;

function isolatedShellConfiguration(
  bindings: ApiWorkerBindings<object> | undefined,
  runtime: AuthorizedApiRuntime,
): IsolatedShellConfiguration | null {
  const config = d1SteamWorkerConfiguration(bindings);
  if (!config || bindings?.MAD_ISOLATED_WEB_ENABLED !== 'true'
    || typeof bindings.ASSETS?.fetch !== 'function' || !runtime.privatePaths.includes(config.startPath)
    || !runtime.privatePaths.includes(STEAM_LOGOUT_PATH)) return null;
  return Object.freeze({ assets: bindings.ASSETS, publicOrigin: config.publicOrigin, steamStartPath: config.startPath, steamLogoutPath: STEAM_LOGOUT_PATH });
}

async function withHtmlBootstrap(response: Response, method: string, steamPaths?: Readonly<{ publicOrigin: string; steamStartPath: string; steamLogoutPath: string }>): Promise<Response> {
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  headers.delete('content-md5');
  headers.delete('etag');
  headers.delete('last-modified');
  headers.set('cache-control', 'private, no-store, no-cache, max-age=0, must-revalidate');
  headers.set('pragma', 'no-cache');
  headers.set('expires', '0');
  headers.set('x-content-type-options', 'nosniff');

  if (method !== 'GET' || !response.ok || !/^text\/html(?:\s*;|$)/i.test(headers.get('content-type') ?? '')) {
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }

  const html = await response.text();
  if (!steamPaths) return new Response(html, { status: response.status, statusText: response.statusText, headers });
  const encoded = JSON.stringify(steamPaths).replaceAll('<', '\\u003c');
  const bootstrap = `<script id="mad-runtime-bootstrap" type="application/json">${encoded}</script>`;
  if (!/<\/head>/i.test(html)) return json(503, { error: 'service_unavailable' });
  return new Response(html.replace(/<\/head>/i, `${bootstrap}</head>`), {
    status: response.status, statusText: response.statusText, headers,
  });
}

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

/** Explicit trusted Access/configuration dependencies; account links, membership, sessions and reads share one D1 binding. */
export type D1CommunityLifeCompositionOptions = Readonly<{
  /** Existing Chronicle/Calendar/Assembly source; D1 calendar rows are appended to this source. */
  content: CommunityLifeContentPort;
  /** Current server-owned read grants. No client-supplied fields are accepted. */
  access: CommunityLifeAccessPort;
  /** Current server-owned organizer and audience-category command policy. */
  calendarCommandAccess: CommunityLifeCalendarCommandAccessPort;
  /** Only audiences explicitly safe for every authorized calendar reader may pass this filter. */
  canReadAudience(audience: string): boolean | Promise<boolean>;
  now?: () => number;
  createId?: () => string;
}>;

type D1SteamMatchAccessOption =
  | Readonly<{ matchAccess: MatchReadAccessPort; matchAccessFactory?: never }>
  | Readonly<{ matchAccess?: never; matchAccessFactory(binding: SteamPrivateRouteBinding): MatchReadAccessPort }>;

export type D1SteamMatchCompositionOptions = Omit<D1SteamOpenIdBindingOptions, 'db' | 'accountLinks' | 'memberships'> & D1SteamMatchAccessOption & Readonly<{
  /** Optional and fail-closed: routes are not mounted until all trusted Calendar ports exist. */
  communityLife?: D1CommunityLifeCompositionOptions;
}>;

export type D1SteamMatchComposition = Readonly<{
  dependencies: UnifiedApplicationCompositionDependencies;
  /** Internal seam for trusted composition code and synthetic integration tests only. */
  binding: SteamPrivateRouteBinding;
}>;

export type D1SteamAccessComposition = Readonly<{
  /** One server-owned D1 identity/session binding supplies both principal resolution and match Access. */
  access: ReturnType<typeof createD1SteamAccessBinding>;
  dependencies: UnifiedApplicationCompositionDependencies;
}>;

export type D1SteamAccessCompositionOptions = Omit<D1SteamAccessBindingOptions, 'db'>;

const rosterMatchFieldBindings: readonly (readonly [RosterReadField, MatchReadField])[] = [
  ['memberProfile', 'memberProfile'],
  ['currentMadNickname', 'currentMadNickname'],
  ['organizationRole', 'organizationRole'],
  ['profileNickname', 'profileNickname'],
  ['profileRole', 'profileRole'],
  ['membershipHistory', 'membershipHistory'],
  ['matchHistory', 'matchHistory'],
  ['profileStatistics', 'profileStatistics'],
];
type RosterProfileFields = Extract<RosterAggregateProfile, { status: 'found' }>['fields'];

function mapRosterDecision(decision: Awaited<ReturnType<MatchReadAccessPort['authorizeList']>>) {
  if (!decision.allowed) return { allowed: false as const, accessRevision: decision.accessRevision };
  const fields = rosterMatchFieldBindings
    .filter(([, matchField]) => decision.fields.includes(matchField))
    .map(([rosterField]) => rosterField);
  return { allowed: true as const, accessRevision: decision.accessRevision, fields };
}

function rosterProfileFields(fields: MatchProfileProjection): RosterProfileFields {
  const output: RosterProfileFields = {};
  if (fields.nickname !== undefined) output.nickname = fields.nickname;
  if (fields.role !== undefined) output.role = fields.role;
  if (fields.history) output.history = fields.history.map(row => ({
    ...(row.cardRef === undefined ? {} : { cardRef: row.cardRef }),
    ...(row.date === undefined ? {} : { date: row.date }),
    ...(row.result === undefined ? {} : { result: row.result === 'conflicted' ? null : row.result }),
    ...(row.map === undefined ? {} : { map: row.map }),
  }));
  if (fields.membershipHistory !== undefined) output.membershipHistory = fields.membershipHistory;
  if (fields.statistics !== undefined) output.statistics = fields.statistics;
  return output;
}

function createD1SteamRosterFeature(
  database: D1Database,
  matchApplication: MatchReadApplication,
  profileReferences: CommunityRosterProfileReferencePort,
  access: MatchReadAccessPort,
  resolvePrincipal: (request: Request) => Promise<RosterReadContext | null>,
  enableAnalyticsConditionalRead = false,
) {
  const rosterAccess: RosterReadAccessPort = {
    async authorizeRoster(context) { return mapRosterDecision(await access.authorizeList(context)); },
    async authorizeProfile(context, _personId) { return mapRosterDecision(await access.authorizeList(context)); },
  };
  const directory = new D1SteamRosterDirectory(database, profileReferences);
  const profiles = {
    async profile(context: RosterReadContext, profileRef: string, range: RosterProfileRange) {
      // Called only inside RosterReadApplication's checked active, confirmed target profile read.
      // The archive option is server-owned. Keep processing restrictions fail-closed before and after the read.
      const admittedRosterArchive = range.scopeProvided === true && range.scope !== 'strict';
      const normalizedBounds = (input: RosterProfileRange): { from: string; to: string } | null | 'invalid' => {
        if (input.period === 'custom') return input.from && input.to ? kyivCalendarRangeBounds(input.from, input.to) ?? 'invalid' : 'invalid';
        if (input.period === 'current-month' || input.period === 'current-year') return kyivCalendarBounds(input.now ?? new Date().toISOString(), input.period);
        return null;
      };
      const profileSnapshot = async (expected: NonNullable<RosterProfileRange['conditional']>): Promise<string | null> => {
        if (!enableAnalyticsConditionalRead || range.projection !== 'analytics' || !matchApplication || !profileReferences.resolveProfileReference
          || !matchRepository.readCanonicalViewRevision) return null;
        try {
          const bounds = normalizedBounds(range);
          if (bounds === 'invalid') return null;
          const guardAccess = async () => access.authorizeList(context);
          const beforeAccess = await guardAccess();
          const expectedMatchFields = expected.fields.map(field => rosterMatchFieldBindings.find(([rosterField]) => rosterField === field)?.[1]);
          if (!beforeAccess.allowed || !beforeAccess.accessRevision || beforeAccess.accessRevision !== expected.accessRevision
            || !beforeAccess.fields || expectedMatchFields.some(field => !field || !beforeAccess.fields!.includes(field))
            || !['memberProfile', 'matchHistory', 'profileStatistics'].every(field => beforeAccess.fields.includes(field as MatchReadField))) return null;
          const beforeView = await matchRepository.readCanonicalViewRevision();
          const resolvedPerson = await profileReferences.resolveProfileReference(profileRef);
          if (resolvedPerson !== expected.personId) return null;
          const member = await directory.getMember(expected.personId);
          if (!member || member.membershipStatus !== 'active' || member.identityStatus !== 'confirmed' || member.revision !== expected.memberRevision) return null;
          const targetRows = await database.prepare(`
            SELECT m.person_ref, m.revision, m.identity_status, m.membership_status, m.role_status, m.role_value,
              ref.reference,
              CASE WHEN EXISTS (SELECT 1 FROM community_processing_restrictions r
                WHERE r.subject_ref = m.person_ref AND r.status = 'active'
                  AND r.scope IN ('analytics_export', 'all_non_essential')) THEN 1 ELSE 0 END AS restricted
            FROM community_roster_members m
            LEFT JOIN match_opaque_references ref ON ref.entity_id = m.person_ref AND ref.reference_kind = 'profile'
            WHERE m.person_ref = ?
          `).bind(expected.personId).all<{ person_ref: string; revision: string; identity_status: string; membership_status: string; role_status: string; role_value: string | null; reference: string | null; restricted: number }>();
          if (targetRows.success !== true || !Array.isArray(targetRows.results) || targetRows.results.length !== 1) return null;
          const target = targetRows.results[0]!;
          if (target.person_ref !== expected.personId || target.identity_status !== 'confirmed' || target.membership_status !== 'active'
            || target.reference !== profileRef || typeof target.revision !== 'string' || target.revision.length === 0
            || !expected.memberRevision.startsWith(`${target.revision}:nickname-`)
            || !['confirmed', 'unknown'].includes(target.role_status)
            || (target.role_status === 'confirmed' ? typeof target.role_value !== 'string' : target.role_value !== null)
            || (target.restricted !== 0 && target.restricted !== 1)
            || (admittedRosterArchive && target.restricted !== 0)) return null;
          const afterView = await matchRepository.readCanonicalViewRevision();
          const afterAccess = await guardAccess();
          if (!afterAccess.allowed || afterAccess.accessRevision !== beforeAccess.accessRevision || !afterAccess.fields
            || [...afterAccess.fields].sort().join('\0') !== [...beforeAccess.fields].sort().join('\0') || beforeView !== afterView) return null;
          const payload = JSON.stringify([
            'mad-analytics-profile-guard-v1', context.principalId, context.sessionId, profileRef, expected.personId,
            expected.accessRevision, [...expected.fields].sort(), [...beforeAccess.fields].sort(), beforeView,
            range.period, range.scope ?? 'all', range.scopeProvided === true, bounds ?? null,
            target.person_ref, target.revision, target.identity_status, target.membership_status,
            target.role_status, target.role_value, target.reference, target.restricted, member.nickname, member.role,
          ]);
          const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
          const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
          return `\"mad-profile-${hex}\"`;
        } catch { return null; }
      };
      const mayReadArchive = async () => {
        if (!admittedRosterArchive) return true;
        try {
          const personId = await profileReferences.resolveProfileReference(profileRef);
          if (!personId) return false;
          const row = await database.prepare(`
            SELECT 1 AS allowed FROM community_roster_members m
             WHERE m.person_ref = ? AND m.identity_status = 'confirmed' AND m.membership_status = 'active'
               AND NOT EXISTS (SELECT 1 FROM community_processing_restrictions r
                 WHERE r.subject_ref = m.person_ref AND r.status = 'active'
                   AND r.scope IN ('analytics_export', 'all_non_essential'))
          `).bind(personId).first<{ allowed: number }>();
          return row?.allowed === 1;
        } catch { return false; }
      };
      if (!(await mayReadArchive())) return { status: 'not-found' as const };
      const guardBefore = range.conditional ? await profileSnapshot(range.conditional) : null;
      if (range.conditional?.ifNoneMatch && guardBefore === range.conditional.ifNoneMatch) {
        const guardAfter = await profileSnapshot(range.conditional);
        if (guardAfter === guardBefore) return { status: 'unchanged' as const, etag: guardBefore };
      }
      const result = await matchApplication.profile(context, profileRef as OpaqueProfileReference, { ...range, admittedRosterArchive, ...(range.projection === 'analytics' ? { referenceMode: 'none' as const } : {}) });
      if (result.status === 'found' && !(await mayReadArchive())) return { status: 'not-found' as const };
      const guardAfter = result.status === 'found' && range.conditional && guardBefore ? await profileSnapshot(range.conditional) : null;
      return result.status === 'found' ? { status: 'found' as const, fields: rosterProfileFields(result.fields), ...(guardAfter && guardAfter === guardBefore ? { etag: guardAfter } : {}) } : { status: result.status };
    },
  };
  return { application: new RosterReadApplication(rosterAccess, directory, profiles), resolvePrincipal };
}

function createD1CommunityLobbyRouteMount(
  database: D1Database,
  binding: SteamPrivateRouteBinding,
  now: () => number,
): { basePath: string; application: Hono } {
  const community = createD1SteamCommunityReaders(database);
  const lobbyStore = createCommunityLobbyD1Store(database);
  const lobbyApplication = new CommunityLobbyApplication({
    async authorizeMember(context) {
      const confirmed = await resolveConfirmedInternalSession(database, community, binding, context, now());
      if (!confirmed) return { allowed: false };
      const current = await binding.sessions.resolveCurrentSessionForTrustedContext(context, now());
      if (!current || current.principalId !== context.principalId
        || (current.accessScope.system !== 'member' && current.accessScope.system !== 'full')) return { allowed: false };
      return { allowed: true, accessRevision: confirmed.accessRevision };
    },
  }, lobbyStore, now);
  return { basePath: '/api', application: createCommunityLobbyHttpAdapter(lobbyApplication, binding.resolvePrincipal) };
}

const INTERNAL_COMMUNITY_ROLES: ReadonlySet<string> = new Set([
  'MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden', 'Game Warden',
  'Ancient', 'Legend', 'Member', 'MAD Junior',
]);

async function resolveConfirmedInternalSession(
  database: D1Database,
  community: ReturnType<typeof createD1SteamCommunityReaders>,
  binding: SteamPrivateRouteBinding,
  context: { principalId: string; sessionId: string },
  now: number,
) {
  if (!(await isRecoveryGateOpen(database))) return null;
  const current = await binding.sessions.resolveCurrentSessionForTrustedContext(context, now);
  if (!current || current.principalId !== context.principalId || current.accessScope.system === 'public-card') return null;
  const membership = await community.memberships.currentMembership(current.principalId);
  if (membership.status !== 'active' || membership.organizationalRole.status !== 'confirmed') return null;
  const role = membership.organizationalRole.value;
  if (!INTERNAL_COMMUNITY_ROLES.has(role)) return null;
  return {
    role,
    accessRevision: `${current.accessRevision}:${membership.communityRevision}`,
  };
}

function createD1CommunityCharterRouteMount(
  database: D1Database,
  binding: SteamPrivateRouteBinding,
  now: () => number,
): { basePath: string; application: Hono } {
  const charterStore = createCommunityCharterD1Store(database);
  const community = createD1SteamCommunityReaders(database);
  const charterApplication = new CommunityCharterApplication({
    async authorizeCharterRead(context) {
      const resolved = await resolveConfirmedInternalSession(database, community, binding, context, now());
      return resolved ? {
        allowed: true,
        accessRevision: resolved.accessRevision,
        role: resolved.role,
        canPublish: resolved.role === 'MAD DAD' || resolved.role === 'President',
      } : { allowed: false };
    },
  }, charterStore);
  return { basePath: '/api', application: createCommunityCharterHttpAdapter(charterApplication, binding.resolvePrincipal) };
}

function createD1CommunityMediaRouteMount(
  database: D1Database,
  binding: SteamPrivateRouteBinding,
  now: () => number,
): { basePath: string; application: Hono } {
  const mediaStore = createCommunityMediaD1Store(database);
  const community = createD1SteamCommunityReaders(database);
  const mediaApplication = new CommunityMediaApplication({
    async authorizeMedia(context) {
      const resolved = await resolveConfirmedInternalSession(database, community, binding, context, now());
      if (!resolved) return { allowed: false };
      return {
        allowed: true,
        accessRevision: resolved.accessRevision,
        canSubmit: true,
        canModerate: MEDIA_MODERATOR_ROLES.has(resolved.role),
      };
    },
  }, mediaStore, now);
  return { basePath: '/api', application: createCommunityMediaHttpAdapter(mediaApplication, binding.resolvePrincipal) };
}

function createD1CommunityAssemblyRouteMount(
  database: D1Database,
  binding: SteamPrivateRouteBinding,
  now: () => number,
): { basePath: string; application: Hono } {
  const assemblyStore = createCommunityAssemblyD1Store(database);
  const community = createD1SteamCommunityReaders(database);
  const assemblyApplication = new CommunityAssemblyApplication({
    async authorizeAssembly(context) {
      const resolved = await resolveConfirmedInternalSession(database, community, binding, context, now());
      if (!resolved) return { allowed: false };
      return {
        allowed: true,
        accessRevision: resolved.accessRevision,
        canPropose: true,
        canReply: true,
        canArchive: ASSEMBLY_MODERATOR_ROLES.has(resolved.role),
      };
    },
  }, assemblyStore, now);
  return { basePath: '/api', application: createCommunityAssemblyHttpAdapter(assemblyApplication, binding.resolvePrincipal) };
}

function createD1CommunityChronicleRouteMount(
  database: D1Database,
  binding: SteamPrivateRouteBinding,
  now: () => number,
): { basePath: string; application: Hono } {
  const chronicleStore = createCommunityChronicleD1Store(database);
  const community = createD1SteamCommunityReaders(database);
  const chronicleApplication = new CommunityChronicleApplication({
    async authorizeChronicle(context) {
      const resolved = await resolveConfirmedInternalSession(database, community, binding, context, now());
      if (!resolved) return { allowed: false };
      const isSiteAdmin = await hasActiveSiteAdministratorGrant(database, context.principalId);
      const canEdit = CHRONICLE_EDITOR_ROLES.has(resolved.role) || isSiteAdmin;
      return {
        allowed: true,
        accessRevision: `${resolved.accessRevision}:sa=${isSiteAdmin ? 1 : 0}`,
        canEdit,
      };
    },
  }, chronicleStore, now);
  return { basePath: '/api', application: createCommunityChronicleHttpAdapter(chronicleApplication, binding.resolvePrincipal) };
}

function createD1CommunityAdminRouteMount(
  database: D1Database,
  binding: SteamPrivateRouteBinding,
  now: () => number,
): { basePath: string; application: Hono } {
  const adminStore = createCommunityAdminD1Store(database);
  const community = createD1SteamCommunityReaders(database);
  const adminApplication = new CommunityAdminApplication({
    async authorizeAdmin(context) {
      const resolved = await resolveConfirmedInternalSession(database, community, binding, context, now());
      if (!resolved) return { allowed: false };
      const isSiteAdministrator = await hasActiveSiteAdministratorGrant(database, context.principalId);
      const canManageAutomation = AUTOMATION_MANAGER_ROLES.has(resolved.role);
      const canGrantSiteAdmin = SITE_ADMIN_GRANTOR_ROLES.has(resolved.role);
      const canViewAudit = AUDIT_VIEWER_ROLES.has(resolved.role) || isSiteAdministrator;
      if (!canManageAutomation && !canGrantSiteAdmin && !canViewAudit) return { allowed: false };
      return {
        allowed: true,
        accessRevision: `${resolved.accessRevision}:sa=${isSiteAdministrator ? 1 : 0}`,
        actorRole: resolved.role,
        isSiteAdministrator,
        canManageAutomation,
        canGrantSiteAdmin,
        canViewAudit,
      };
    },
  }, adminStore, now);
  return { basePath: '/api', application: createCommunityAdminHttpAdapter(adminApplication, binding.resolvePrincipal) };
}

function createD1CommunityLobbyGroupRouteMount(
  database: D1Database,
  binding: SteamPrivateRouteBinding,
  now: () => number,
): { basePath: string; application: Hono } {
  const lobbyGroupStore = createCommunityLobbyGroupD1Store(database);
  const community = createD1SteamCommunityReaders(database);
  const lobbyGroupApplication = new CommunityLobbyGroupApplication({
    async authorizeMember(context) {
      const resolved = await resolveConfirmedInternalSession(database, community, binding, context, now());
      return resolved ? { allowed: true, accessRevision: resolved.accessRevision } : { allowed: false };
    },
  }, lobbyGroupStore, now);
  return { basePath: '/api', application: createCommunityLobbyGroupHttpAdapter(lobbyGroupApplication, binding.resolvePrincipal) };
}

function createD1CommunityAchievementsRouteMount(
  database: D1Database,
  binding: SteamPrivateRouteBinding,
  now: () => number,
  matchApplication: MatchReadApplication,
  matchRepository: D1MatchReadRepository,
): { basePath: string; application: Hono } {
  const achievementsStore = createCommunityAchievementsD1Store(database);
  const community = createD1SteamCommunityReaders(database);
  const achievementsApplication = new CommunityAchievementsApplication({
    async authorizeAchievements(context) {
      const resolved = await resolveConfirmedInternalSession(database, community, binding, context, now());
      if (!resolved) return { allowed: false };
      return {
        allowed: true,
        accessRevision: resolved.accessRevision,
        canManage: ACHIEVEMENTS_MANAGER_ROLES.has(resolved.role),
      };
    },
  }, achievementsStore, now, createCommunityAchievementsCandidateReadPort(matchApplication, matchRepository));
  return { basePath: '/api', application: createCommunityAchievementsHttpAdapter(achievementsApplication, binding.resolvePrincipal) };
}

/**
 * Adapts the approved Steam Access binding into the existing unified Worker
 * composition. Identity/session resolution, match Access, and exact private
 * OpenID paths all share one D1 binding; options are trusted server config and
 * never read from a Request.
 */
export function createD1SteamAccessComposition(
  database: D1Database,
  options: D1SteamAccessCompositionOptions,
): D1SteamAccessComposition {
  if (!isD1Database(database)) throw new TypeError('Steam Access composition requires one Cloudflare D1 binding');
  const access = createD1SteamAccessBinding({ db: database, ...options });
  const gatedMatchAccess: MatchReadAccessPort = {
    async authorizeList(context) {
      if (!(await isRecoveryGateOpen(database))) return { allowed: false, accessRevision: 'recovery-gate-locked' };
      return access.matchAccess.authorizeList(context);
    },
    async authorizeCard(context, matchId) {
      if (!(await isRecoveryGateOpen(database))) return { allowed: false, accessRevision: 'recovery-gate-locked' };
      return access.matchAccess.authorizeCard(context, matchId);
    },
    async authorizeCards(context, matchIds) {
      if (!(await isRecoveryGateOpen(database))) return matchIds.map(() => ({ allowed: false as const, accessRevision: 'recovery-gate-locked' }));
      return access.matchAccess.authorizeCards(context, matchIds);
    },
  };
  const matchRepository = new D1MatchReadRepository(database);
  const summaryGuard = {
    async snapshot(context: MatchReadContext, input: MatchArchiveSummaryGuardInput): Promise<string | null> {
      try {
        const firstDecision = await gatedMatchAccess.authorizeList(context);
        if (!firstDecision.allowed || !firstDecision.accessRevision
          || !['result', 'completeness', 'playerStatistics'].every(field => firstDecision.fields.includes(field as MatchReadField))
          || ((input.from !== undefined || input.to !== undefined) && !firstDecision.fields.includes('matchDate'))
          || !matchRepository.readCanonicalViewRevision) return null;
        const firstViewRevision = await matchRepository.readCanonicalViewRevision();
        const rosterRows = await database.prepare(`
          SELECT m.person_ref, m.revision, m.identity_status, m.membership_status, m.role_status,
            CASE WHEN m.role_status = 'confirmed' THEN m.role_value ELSE NULL END AS role,
            n.nickname, ref.reference,
            CASE WHEN EXISTS (SELECT 1 FROM community_processing_restrictions r
              WHERE r.subject_ref = m.person_ref AND r.status = 'active'
                AND r.scope IN ('analytics_export', 'all_non_essential')) THEN 1 ELSE 0 END AS restricted
          FROM community_roster_members m
          LEFT JOIN community_nickname_periods n ON n.person_ref = m.person_ref AND n.status = 'confirmed' AND n.end_status = 'open'
          LEFT JOIN match_opaque_references ref ON ref.entity_id = m.person_ref AND ref.reference_kind = 'profile'
          WHERE m.identity_status = 'confirmed' AND m.membership_status = 'active'
          ORDER BY m.person_ref COLLATE BINARY
        `).all<{ person_ref: string; revision: string; identity_status: string; membership_status: string; role_status: string; role: string | null; nickname: string | null; reference: string | null; restricted: number }>();
        if (rosterRows.success !== true || !Array.isArray(rosterRows.results)) return null;
        const rows = rosterRows.results ?? [];
        let priorPersonRef: string | null = null;
        for (const row of rows) {
          if (typeof row.person_ref !== 'string' || !row.person_ref.trim() || typeof row.revision !== 'string' || !row.revision.trim()
            || row.identity_status !== 'confirmed' || row.membership_status !== 'active'
            || !['confirmed', 'unknown'].includes(row.role_status)
            || (row.role_status === 'confirmed' ? typeof row.role !== 'string' : row.role !== null)
            || (row.nickname !== null && (typeof row.nickname !== 'string' || !row.nickname.trim() || row.nickname.length > 80))
            || (row.reference !== null && (typeof row.reference !== 'string' || !row.reference))
            || (row.restricted !== 0 && row.restricted !== 1)
            || row.person_ref === priorPersonRef) return null;
          priorPersonRef = row.person_ref;
        }
        const secondViewRevision = await matchRepository.readCanonicalViewRevision();
        const finalDecision = await gatedMatchAccess.authorizeList(context);
        if (!finalDecision.allowed || finalDecision.accessRevision !== firstDecision.accessRevision
          || !finalDecision.fields || !firstDecision.fields
          || [...finalDecision.fields].sort().join('\0') !== [...firstDecision.fields].sort().join('\0')
          || firstViewRevision !== secondViewRevision) return null;
        const payload = JSON.stringify([
          'mad-archive-summary-guard-v1', context.principalId, context.sessionId,
          firstDecision.accessRevision, [...firstDecision.fields].sort(), firstViewRevision,
          input.period, input.scope, input.from ?? null, input.to ?? null,
          rows.map(row => [row.person_ref, row.revision, row.identity_status, row.membership_status,
            row.role_status, row.role, row.nickname, row.reference, row.restricted]),
        ]);
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
        const hex = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
        return `\"mad-summary-${hex}\"`;
      } catch {
        return null;
      }
    },
  };
  const matchApplication = new MatchReadApplication(gatedMatchAccess, matchRepository, async personIds => {
    const admitted = new Map<string, { nickname: string | null; role: string | null; profileRef?: OpaqueProfileReference }>();
    // Same current active identity and processing restrictions used by the protected roster profile.
    // Use existing references only; archive card reads must not allocate new identifiers.
    for (let offset = 0; offset < personIds.length; offset += 32) {
      const batch = personIds.slice(offset, offset + 32);
      const result = await database.prepare(`
        SELECT m.person_ref, n.nickname, CASE WHEN m.role_status = 'confirmed' THEN m.role_value END AS role,
          ref.reference
        FROM community_roster_members m
        LEFT JOIN community_nickname_periods n ON n.person_ref = m.person_ref AND n.status = 'confirmed' AND n.end_status = 'open'
        LEFT JOIN match_opaque_references ref ON ref.entity_id = m.person_ref AND ref.reference_kind = 'profile'
        WHERE m.person_ref IN (${batch.map(() => '?').join(',')}) AND m.identity_status = 'confirmed' AND m.membership_status = 'active'
          AND NOT EXISTS (SELECT 1 FROM community_processing_restrictions r
            WHERE r.subject_ref = m.person_ref AND r.status = 'active'
              AND r.scope IN ('analytics_export', 'all_non_essential'))
      `).bind(...batch).all<{ person_ref: string; nickname: string | null; role: string | null; reference: string | null }>();
      for (const row of result.results) {
        if (batch.includes(row.person_ref)) admitted.set(row.person_ref, { nickname: row.nickname, role: row.role,
          ...(row.reference ? { profileRef: row.reference as OpaqueProfileReference } : {}) });
      }
    }
    return admitted;
  }, summaryGuard);
  // Only this composition uses SteamInternalMatchReadAccess, whose list and card grants
  // are explicitly uniform and freshly revalidated against the durable session.
  const rosterFeature = createD1SteamRosterFeature(database, matchApplication, matchRepository, gatedMatchAccess, access.binding.resolvePrincipal, true);
  const now = options.now ?? Date.now;
  const community = createD1SteamCommunityReaders(database);
  const calendarContext = async (context: CommunityLifeCommandContext | CommunityLifeReadContext) => {
    const confirmed = await resolveConfirmedInternalSession(database, community, access.binding, context, now());
    if (!confirmed) return null;
    const current = await access.binding.sessions.resolveCurrentSessionForTrustedContext(context, now());
    if (!current || current.principalId !== context.principalId || current.sessionId !== context.sessionId) return null;
    if (current.accessScope.system !== 'member' && current.accessScope.system !== 'full'
      && !CALENDAR_ORGANIZER_ROLES.has(confirmed.role)) return null;
    return { role: confirmed.role, accessRevision: confirmed.accessRevision };
  };
  const calendarCommandAccess: CommunityLifeCalendarCommandAccessPort = {
    async authorizeEventOrganization(context, event) {
      const current = await calendarContext(context);
      const allowed = current !== null && CALENDAR_ORGANIZER_ROLES.has(current.role)
        && (CALENDAR_APPROVED_AUDIENCES as readonly string[]).includes(event.audience);
      return { allowed, accessRevision: current?.accessRevision ?? 'calendar-access-denied' };
    },
    async resolveCreatableAudiences(context) {
      const current = await calendarContext(context);
      return current && CALENDAR_ORGANIZER_ROLES.has(current.role) ? CALENDAR_APPROVED_AUDIENCES : [];
    },
  };
  const baseContent: CommunityLifeContentPort = {
    async readSnapshot() {
      return {
        revision: 'live-calendar-base-r1',
        value: { chronicle: [], calendar: [], assembly: [], lobby: { status: 'unavailable' } },
      };
    },
  };
  const canReadAudience = (audience: string) => (CALENDAR_APPROVED_AUDIENCES as readonly string[]).includes(audience);
  const calendarStore = createCommunityLifeCalendarD1Store({
    db: database, baseContent, canReadAudience,
    ...(options.now ? { now: options.now } : {}),
    async canCommit(command) {
      const decision = await calendarCommandAccess.authorizeEventOrganization(
        { principalId: command.actorId, sessionId: command.sessionId }, command.event,
      );
      return decision.allowed && decision.accessRevision === command.accessRevision;
    },
  });
  const communityLifeAccess: CommunityLifeAccessPort = {
    async authorize(context) {
      const current = await calendarContext(context);
      return current
        ? { allowed: true, accessRevision: current.accessRevision, fields: ['date', 'title', 'description', 'time'] }
        : { allowed: false, accessRevision: 'calendar-access-denied' };
    },
  };
  const lifeApplication = composeCommunityLifeReadApplication({
    access: communityLifeAccess, content: calendarStore, freshness: new CommunityLifeFreshnessFence(),
  });
  const lifeRouter = new Hono();
  lifeRouter.route('/', createCommunityLifeCalendarCommandAdapter({
    application: composeCommunityLifeCalendarCommandApplication({ access: calendarCommandAccess, commands: calendarStore }),
    resolveContext: access.binding.resolvePrincipal as (request: Request) => Promise<CommunityLifeCommandContext | null>,
  }));
  const routeMounts = [
    createD1CommunityLobbyRouteMount(database, access.binding, now),
    createD1CommunityLobbyGroupRouteMount(database, access.binding, now),
    createD1CommunityCharterRouteMount(database, access.binding, now),
    createD1CommunityMediaRouteMount(database, access.binding, now),
    createD1CommunityAssemblyRouteMount(database, access.binding, now),
    createD1CommunityChronicleRouteMount(database, access.binding, now),
    createD1CommunityAdminRouteMount(database, access.binding, now),
    createD1CommunityAchievementsRouteMount(database, access.binding, now, matchApplication, matchRepository),
    { basePath: '/api', application: lifeRouter },
  ];
  const dependencies: UnifiedApplicationCompositionDependencies = {
    reads: {
      matches: { application: matchApplication, resolvePrincipal: access.binding.resolvePrincipal },
      roster: rosterFeature,
      communityLife: {
        application: lifeApplication,
        resolvePrincipal: access.binding.resolvePrincipal as (request: Request) => Promise<CommunityLifeReadContext | null>,
      },
    },
    routeMounts,
    privateRoutes: access.binding.privateRoutes,
    async resolveShellMode(request) {
      try {
        const principal = await access.binding.resolvePrincipal(request);
        if (!principal || principal.accessScope.system === 'public-card') return 'public-card';
        const confirmed = await resolveConfirmedInternalSession(
          database, createD1SteamCommunityReaders(database), access.binding,
          { principalId: principal.principalId, sessionId: principal.sessionId }, now(),
        );
        return confirmed ? 'internal' : 'public-card';
      } catch {
        return 'public-card';
      }
    },
  };
  return Object.freeze({ access, dependencies });
}

/**
 * Creates the protected match read dependencies for an injected Worker factory.
 * Community Identity/Membership reads and OpenID sessions share the same D1
 * binding. The default Worker deliberately has no Access adapter and remains closed.
 */
export function createD1SteamMatchComposition(
  database: D1Database,
  options: D1SteamMatchCompositionOptions,
): D1SteamMatchComposition {
  if (!isD1Database(database) || !options?.authorization) {
    throw new TypeError('D1 protected reads require explicit trusted Access and match-read policy ports');
  }
  const community = createD1SteamCommunityReaders(database);
  const binding = createD1SteamOpenIdBinding({
    db: database,
    accountLinks: community.accountLinks,
    memberships: community.memberships,
    authorization: options.authorization,
    publicOrigin: options.publicOrigin,
    startPath: options.startPath,
    callbackPath: options.callbackPath,
    successPath: options.successPath,
    sessionCookieName: options.sessionCookieName,
    ...(options.now ? { now: options.now } : {}),
    ...(options.fetchProvider ? { fetchProvider: options.fetchProvider } : {}),
  });
  const matchAccess = options.matchAccessFactory ? options.matchAccessFactory(binding) : options.matchAccess;
  if (!matchAccess || typeof matchAccess.authorizeList !== 'function' || typeof matchAccess.authorizeCard !== 'function') {
    throw new TypeError('D1 protected reads require an explicit trusted match Access port');
  }
  const matchReadRepository = new D1MatchReadRepository(database);
  const matchReadApplication = new MatchReadApplication(matchAccess, matchReadRepository);
  const reads: UnifiedApplicationCompositionDependencies['reads'] = {
    matches: { application: matchReadApplication, resolvePrincipal: binding.resolvePrincipal },
  };
  const now = options.now ?? Date.now;
  const routeMounts: NonNullable<UnifiedApplicationCompositionDependencies['routeMounts']>[number][] = [
    createD1CommunityLobbyRouteMount(database, binding, now),
    createD1CommunityLobbyGroupRouteMount(database, binding, now),
    createD1CommunityCharterRouteMount(database, binding, now),
    createD1CommunityMediaRouteMount(database, binding, now),
    createD1CommunityAssemblyRouteMount(database, binding, now),
    createD1CommunityChronicleRouteMount(database, binding, now),
    createD1CommunityAdminRouteMount(database, binding, now),
    createD1CommunityAchievementsRouteMount(database, binding, now, matchReadApplication, matchReadRepository),
  ];
  if (options.communityLife) {
    const calendarOptions = options.communityLife;
    if (!calendarOptions.content?.readSnapshot
      || typeof calendarOptions.access?.authorize !== 'function'
      || typeof calendarOptions.calendarCommandAccess?.authorizeEventOrganization !== 'function'
      || typeof calendarOptions.canReadAudience !== 'function') {
      throw new TypeError('D1 Community Life composition requires trusted content, read, command and audience policy ports');
    }
    const calendarStore = createCommunityLifeCalendarD1Store({
      db: database,
      baseContent: calendarOptions.content,
      canReadAudience: calendarOptions.canReadAudience,
      ...(calendarOptions.now ? { now: calendarOptions.now } : {}),
      ...(calendarOptions.createId ? { createId: calendarOptions.createId } : {}),
      async canCommit(command) {
        let decision;
        try {
          decision = await calendarOptions.calendarCommandAccess.authorizeEventOrganization(
            { principalId: command.actorId, sessionId: command.sessionId } satisfies CommunityLifeCommandContext,
            command.event satisfies CommunityLifeCalendarEventInput,
          );
        } catch {
          return false;
        }
        return decision.allowed === true && decision.accessRevision === command.accessRevision;
      },
    });
    const lifeApplication = composeCommunityLifeReadApplication({
      access: calendarOptions.access,
      content: calendarStore,
      freshness: new CommunityLifeFreshnessFence(),
    });
    const lifeRouter = new Hono();
    lifeRouter.route('/', createCommunityLifeCalendarCommandAdapter({
      application: composeCommunityLifeCalendarCommandApplication({
        access: calendarOptions.calendarCommandAccess,
        commands: calendarStore,
      }),
      resolveContext: binding.resolvePrincipal as (request: Request) => Promise<CommunityLifeCommandContext | null>,
    }));
    reads.communityLife = {
      application: lifeApplication,
      resolvePrincipal: binding.resolvePrincipal as (request: Request) => Promise<CommunityLifeReadContext | null>,
    };
    // Preserve the existing Community Life content port and mount only the approved Calendar command.
    routeMounts.push({ basePath: '/api', application: lifeRouter });
  }
  return Object.freeze({
    binding,
    dependencies: {
      reads,
      ...(routeMounts.length ? { routeMounts } : {}),
      privateRoutes: binding.privateRoutes,
    },
  });
}

/**
 * Cloudflare Worker composition root. It accepts a typed, server-side factory
 * that consumes real Worker bindings and mounts the resulting dependencies
 * through createUnifiedApplicationComposition. Without a factory, a D1 binding,
 * or a valid composition, protected features remain unavailable.
 */
export function createCloudflareApiWorker<AdditionalBindings extends object = object>(
  createDependencies?: ApiApplicationDependenciesFactory<AdditionalBindings>,
  checkReadiness: (bindings: Readonly<ApiWorkerBindings<AdditionalBindings>>) => Promise<boolean> = async bindings => {
    if (!isD1Database(bindings.DB)) return false;
    const result = await bindings.DB.prepare('SELECT 1 AS ready').first<{ ready: number }>();
    return result?.ready === 1;
  },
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
          return await checkReadiness(bindings) ? ready() : notReady();
        } catch {
          return notReady();
        }
      }

      if (isApiPath(url.pathname)) {
        const runtime = await runtimeFor(bindings);
        return runtime ? runtime.fetch(request) : unavailable();
      }

      if (createDependencies && bindings && isD1Database(bindings.DB)) {
        const runtime = await runtimeFor(bindings);
        if (runtime?.privatePaths.includes(url.pathname)) return runtime.fetch(request);
        const shell = runtime && isolatedShellConfiguration(
          bindings as ApiWorkerBindings<object>, runtime,
        );
        if (shell && (request.method === 'GET' || request.method === 'HEAD') && url.origin === shell.publicOrigin) {
          const shellHeaders = (response: Response) => {
            const headers = new Headers(response.headers);
            headers.set('cache-control', 'private, no-store');
            headers.set('vary', 'cookie');
            return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
          };
          if (url.pathname === '/' || url.pathname === '/public-card.html') {
            const mode = url.pathname === '/' && runtime.resolveShellMode
              ? await runtime.resolveShellMode(request).catch(() => 'public-card' as const)
              : 'public-card';
            const assetUrl = new URL(request.url);
            assetUrl.pathname = url.pathname === '/' && mode === 'internal' ? '/index.html' : '/public-card.html';
            const assetResponse = await shell.assets.fetch(new Request(assetUrl, request));
            return shellHeaders(await withHtmlBootstrap(assetResponse, request.method, {
              publicOrigin: shell.publicOrigin, steamStartPath: shell.steamStartPath, steamLogoutPath: shell.steamLogoutPath,
            }));
          }
          if (url.pathname === '/index.html' || url.pathname === '/public-preview.html'
            || url.pathname === '/cs2-analytics.html' || /(?:^|\/)[^/]+-preview\.html$/.test(url.pathname)) {
            return new Response('Not found', { status: 404, headers: { 'cache-control': 'private, no-store' } });
          }
          if (url.pathname === '/assets' || url.pathname.startsWith('/assets/')
            || url.pathname === '/icons' || url.pathname.startsWith('/icons/')
            || ['/apple-touch-icon.png', '/manifest.json', '/robots.txt', '/favicon.ico'].includes(url.pathname)) {
            return shell.assets.fetch(request);
          }
          return new Response('Not found', { status: 404, headers: { 'cache-control': 'private, no-store' } });
        }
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
      if (runtime?.privatePaths.includes(url.pathname)) return runtime.fetch(request);
      return healthOnly.fetch(request);
    },
  });
}

export { createUnifiedApplicationRouter } from './application-router.ts';
export { createUnifiedApplicationComposition } from './application-composition.ts';

/** Public Worker has no test principal or read adapter until real dependencies are composed. */
export default createCloudflareApiWorker(defaultWorkerDependencies, defaultWorkerReady);
