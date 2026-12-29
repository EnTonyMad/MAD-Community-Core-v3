import type {
  SteamAccessScope,
  SteamOrganizationalRole,
  SteamSessionPrincipal,
} from '../steam-openid-adapter.ts';
import {
  accessScopeForConfirmedRole,
  type D1SteamIdentityStoreOptions,
  type SessionAuthorizationDecision,
  type SteamSessionAuthorizationPort,
  type D1SteamIdentityStore,
} from './steam-openid-d1-store.ts';
import {
  createD1SteamOpenIdBinding,
  type D1SteamOpenIdBindingOptions,
  type SteamPrivateRouteBinding,
} from './steam-openid-binding.ts';
import { createD1SteamCommunityReaders } from '../../../../modules/community/src/persistence/d1-steam-readers.ts';
import type {
  MatchReadAccessPort,
  MatchReadContext,
  MatchReadDecision,
  MatchReadField,
} from '../../../../modules/matches/src/application.ts';

/** Bump only with an approved Access-policy revision. */
export const MAD_ACCESS_POLICY_REVISION = 'mad-access-policy-1.0';

const CONFIRMED_ROLES = new Set<SteamOrganizationalRole>([
  'MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden', 'Game Warden',
  'Ancient', 'Legend', 'Member', 'MAD Junior', 'Candidate', 'MAD VISA', 'Guest',
]);

const INTERNAL_MATCH_FIELDS: readonly MatchReadField[] = Object.freeze([
  'result', 'completeness', 'map', 'composition', 'matchDate', 'matchFormat', 'teamDisplayNames', 'score', 'concession',
  'historicalPlayerNickname', 'currentMadNickname', 'organizationRole', 'playerStatistics', 'memberProfile',
  'profileNickname', 'profileRole', 'profileAvatar', 'membershipHistory', 'matchHistory', 'profileStatistics',
]);

function sameScope(a: SteamAccessScope, b: SteamAccessScope): boolean {
  return a.system === b.system && a.technical === b.technical
    && a.organizationalProcedures === b.organizationalProcedures && a.privateTelegram === b.privateTelegram;
}

function validAuthorizationInput(input: {
  personRef: string;
  identityRevision: string;
  communityRevision: string;
  organizationalRole: Readonly<{ status: 'confirmed'; value: SteamOrganizationalRole }>;
  accessScope: SteamAccessScope;
  at: number;
}): boolean {
  return typeof input.personRef === 'string' && input.personRef.length > 0
    && typeof input.identityRevision === 'string' && input.identityRevision.length > 0
    && typeof input.communityRevision === 'string' && input.communityRevision.length > 0
    && input.organizationalRole?.status === 'confirmed' && CONFIRMED_ROLES.has(input.organizationalRole.value)
    && Number.isSafeInteger(input.at) && input.at >= 0
    && sameScope(input.accessScope, accessScopeForConfirmedRole(input.organizationalRole.value));
}

async function accessRevision(input: {
  personRef: string;
  identityRevision: string;
  communityRevision: string;
  organizationalRole: Readonly<{ status: 'confirmed'; value: SteamOrganizationalRole }>;
  accessScope: SteamAccessScope;
}): Promise<string> {
  const canonical = JSON.stringify([
    MAD_ACCESS_POLICY_REVISION, input.personRef, input.identityRevision, input.communityRevision,
    input.organizationalRole.value, input.accessScope.system, input.accessScope.technical,
    input.accessScope.organizationalProcedures, input.accessScope.privateTelegram,
  ]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return `access-${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** Confirms sessions from trusted identity/membership facts; action-specific grants remain independently scoped. */
export class ApprovedSteamSessionAuthorization implements SteamSessionAuthorizationPort {
  async authorizeNewSession(input: {
    personRef: string;
    identityRevision: string;
    communityRevision: string;
    organizationalRole: Readonly<{ status: 'confirmed'; value: SteamOrganizationalRole }>;
    accessScope: SteamAccessScope;
    at: number;
  }): Promise<SessionAuthorizationDecision> {
    if (!validAuthorizationInput(input)) return { status: 'denied' };
    return {
      status: 'allowed',
      principalId: input.personRef,
      accessRevision: await accessRevision(input),
    };
  }

  async authorizeCurrentSession(input: {
    personRef: string;
    sessionId: string;
    provider: 'steam';
    subject: string;
    authenticationMethod: 'steam-openid-2.0';
    identityRevision: string;
    communityRevision: string;
    organizationalRole: Readonly<{ status: 'confirmed'; value: SteamOrganizationalRole }>;
    accessScope: SteamAccessScope;
    issuedAccessRevision: string;
    at: number;
  }): Promise<SessionAuthorizationDecision> {
    if (!input.sessionId || input.provider !== 'steam' || input.authenticationMethod !== 'steam-openid-2.0'
      || !/^(0|[1-9][0-9]{0,19})$/.test(input.subject)
      || !validAuthorizationInput(input)) return { status: 'denied' };
    const currentRevision = await accessRevision(input);
    if (input.issuedAccessRevision !== currentRevision) return { status: 'denied' };
    return { status: 'allowed', principalId: input.personRef, accessRevision: currentRevision };
  }
}

type TrustedSessionResolver = Pick<D1SteamIdentityStore, 'resolveCurrentSessionForTrustedContext'>;

/** Current Access checks used by MatchReadApplication. Context values must come from the server cookie resolver. */
export class SteamInternalMatchReadAccess implements MatchReadAccessPort {
  private readonly sessions: TrustedSessionResolver;
  private readonly now: () => number;

  constructor(sessions: TrustedSessionResolver, now: () => number = Date.now) {
    if (!sessions || typeof sessions.resolveCurrentSessionForTrustedContext !== 'function') {
      throw new TypeError('Match Access requires the durable server-side session resolver');
    }
    this.sessions = sessions;
    this.now = now;
  }

  authorizeList(context: MatchReadContext): Promise<MatchReadDecision> {
    return this.authorize(context);
  }

  authorizeCard(context: MatchReadContext, matchId: string): Promise<MatchReadDecision> {
    if (typeof matchId !== 'string' || matchId.length === 0) return Promise.resolve(this.denied());
    return this.authorize(context);
  }

  /** This approved Steam policy is uniform across nonempty canonical match IDs.
   * Resolve the durable session afresh for each batch; no grant or decision is cached. */
  async authorizeCards(context: MatchReadContext, matchIds: readonly string[]): Promise<readonly MatchReadDecision[]> {
    const decision = await this.authorize(context);
    return matchIds.map(id => typeof id === 'string' && id.length > 0 ? decision : this.denied());
  }

  private denied(accessRevision = 'access-denied'): MatchReadDecision {
    return { allowed: false, accessRevision };
  }

  private async authorize(context: MatchReadContext): Promise<MatchReadDecision> {
    if (!context?.principalId || !context.sessionId) return this.denied();
    try {
      const current: SteamSessionPrincipal | null = await this.sessions.resolveCurrentSessionForTrustedContext(context, this.now());
      if (!current || current.principalId !== context.principalId || current.sessionId !== context.sessionId) return this.denied();
      // DP-01 C1 match/statistics data is internal; the approved system=member/full scopes
      // cover it. Technical permission alone, Candidate/VISA/Guest, and policy-managed roles do not.
      if (current.accessScope.system !== 'member' && current.accessScope.system !== 'full') {
        return this.denied(current.accessRevision);
      }
      return { allowed: true, accessRevision: current.accessRevision, fields: INTERNAL_MATCH_FIELDS };
    } catch {
      return this.denied();
    }
  }
}

/**
 * FG-05 / DP-07 fail-closed recovery gate check.
 * After a D1 restore, community_recovery_gate is set to 'locked_pending_reconciliation'
 * and all internal sessions/writes remain blocked until leadership confirms reconciliation.
 */
export async function isRecoveryGateOpen(db: D1Database): Promise<boolean> {
  try {
    const row = await db.prepare(
      `SELECT state FROM community_recovery_gate WHERE gate_id = 'primary'`,
    ).first<{ state: string }>();
    return row?.state === 'open';
  } catch {
    return false;
  }
}

export type D1SteamAccessBindingOptions = Omit<
  D1SteamOpenIdBindingOptions,
  'db' | 'accountLinks' | 'memberships' | 'authorization'
> & Readonly<{ db: D1SteamIdentityStoreOptions['db'] }>;

/**
 * Minimal C composition seam for A: one D1 binding, persisted OpenID/session
 * routes, confirmed Community readers, approved session policy, and match
 * Access all share the same D1SteamIdentityStore instance.
 */
export function createD1SteamAccessBinding(options: D1SteamAccessBindingOptions): Readonly<{
  authorization: SteamSessionAuthorizationPort;
  binding: SteamPrivateRouteBinding;
  matchAccess: SteamInternalMatchReadAccess;
}> {
  if (!options?.db || typeof options.db.prepare !== 'function' || typeof options.db.batch !== 'function') {
    throw new TypeError('Steam Access binding requires one Cloudflare D1 database');
  }
  const now = options.now ?? Date.now;
  const community = createD1SteamCommunityReaders(options.db);
  const baseAuthorization = new ApprovedSteamSessionAuthorization();
  const authorization: SteamSessionAuthorizationPort = {
    async authorizeNewSession(input) {
      if (!(await isRecoveryGateOpen(options.db))) return { status: 'denied' };
      return baseAuthorization.authorizeNewSession(input);
    },
    async authorizeCurrentSession(input) {
      if (!(await isRecoveryGateOpen(options.db))) return { status: 'denied' };
      return baseAuthorization.authorizeCurrentSession(input);
    },
  };
  const binding = createD1SteamOpenIdBinding({
    ...options,
    accountLinks: community.accountLinks,
    memberships: community.memberships,
    authorization,
  });
  return Object.freeze({
    authorization,
    binding,
    matchAccess: new SteamInternalMatchReadAccess(binding.sessions, now),
  });
}
