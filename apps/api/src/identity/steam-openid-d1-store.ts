import type {
  ActiveMembership,
  ConfirmedSteamLink,
  PendingSteamSignIn,
  SteamAccessScope,
  SteamOrganizationalRole,
  SteamSessionPrincipal,
  SteamAccessSessionPort,
  SteamAccountLinkResolver,
  SteamMembershipReader,
  SteamSignInStateRepository,
} from '../steam-openid-adapter.ts';

const SESSION_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const ORGANIZATIONAL_ROLES = new Set<SteamOrganizationalRole>([
  'MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden', 'Game Warden',
  'Ancient', 'Legend', 'Member', 'MAD Junior', 'Candidate', 'MAD VISA', 'Guest',
]);

type D1WriteResult = { success?: unknown; meta?: { changes?: unknown } };
type SessionRow = {
  session_id: string;
  token_digest: string;
  person_ref: string;
  provider: string;
  provider_subject: string;
  authentication_method: string;
  identity_revision: string;
  community_revision: string;
  access_revision: string;
  created_at: number;
  expires_at: number;
  revoked_at: number | null;
};

export type SessionAuthorizationDecision =
  | Readonly<{ status: 'allowed'; principalId: string; accessRevision: string }>
  | Readonly<{ status: 'denied' | 'unknown' }>;

/** Existing Access/policy bridge; it receives trusted current role scope, while action grants stay in Access. */
export interface SteamSessionAuthorizationPort {
  authorizeNewSession(input: {
    personRef: string;
    identityRevision: string;
    communityRevision: string;
    organizationalRole: Readonly<{ status: 'confirmed'; value: SteamOrganizationalRole }>;
    accessScope: SteamAccessScope;
    at: number;
  }): Promise<SessionAuthorizationDecision>;
  authorizeCurrentSession(input: {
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
  }): Promise<SessionAuthorizationDecision>;
}

export type D1SteamIdentityStoreOptions = Readonly<{
  db: D1Database;
  accountLinks: SteamAccountLinkResolver;
  memberships: SteamMembershipReader;
  authorization: SteamSessionAuthorizationPort;
  now?: () => number;
}>;

/** High-level scopes are the approved role boundary; action-specific Charter checks stay separate. */
export function accessScopeForConfirmedRole(role: SteamOrganizationalRole): SteamAccessScope {
  if (role === 'MAD DAD' || role === 'President') return Object.freeze({
    system: 'full', technical: 'full', organizationalProcedures: 'separate', privateTelegram: 'policy-managed',
  });
  if (role === 'MAD Junior') return Object.freeze({
    system: 'member', technical: 'policy-managed', organizationalProcedures: 'separate', privateTelegram: 'denied-dp-08',
  });
  if (role === 'Member' || role === 'Ancient' || role === 'Legend') return Object.freeze({
    system: 'member', technical: 'policy-managed', organizationalProcedures: 'separate', privateTelegram: 'policy-managed',
  });
  if (role === 'Candidate' || role === 'MAD VISA' || role === 'Guest') return Object.freeze({
    system: 'public-card', technical: 'none', organizationalProcedures: 'separate', privateTelegram: 'policy-managed',
  });
  return Object.freeze({
    system: 'policy-managed', technical: 'policy-managed', organizationalProcedures: 'separate', privateTelegram: 'policy-managed',
  });
}

function isConfirmedLink(value: ConfirmedSteamLink | { status: 'unknown' | 'conflicted' }): value is ConfirmedSteamLink {
  return value.status === 'confirmed'
    && typeof value.personRef === 'string' && value.personRef.length > 0
    && typeof value.evidenceRef === 'string' && value.evidenceRef.length > 0
    && typeof value.identityRevision === 'string' && value.identityRevision.length > 0;
}

type MembershipResult = ActiveMembership | { status: 'inactive' } | { status: 'unknown' } | { status: 'conflicted' };
type ConfirmedActiveMembership = Omit<ActiveMembership, 'organizationalRole'> & {
  organizationalRole: Readonly<{ status: 'confirmed'; value: SteamOrganizationalRole }>;
};
function hasUnknownRole(value: MembershipResult): boolean {
  return value.status === 'active' && value.organizationalRole.status === 'unknown';
}

function isActiveMembership(value: MembershipResult): value is ConfirmedActiveMembership {
  return value.status === 'active' && typeof value.communityRevision === 'string' && value.communityRevision.length > 0
    && value.organizationalRole?.status === 'confirmed' && ORGANIZATIONAL_ROLES.has(value.organizationalRole.value);
}

function sameCurrentMembership(a: ConfirmedActiveMembership, b: MembershipResult): b is ConfirmedActiveMembership {
  return isActiveMembership(b)
    && a.communityRevision === b.communityRevision
    && a.organizationalRole.value === b.organizationalRole.value;
}

function isAllowed(value: SessionAuthorizationDecision): value is Extract<SessionAuthorizationDecision, { status: 'allowed' }> {
  return value.status === 'allowed' && typeof value.principalId === 'string' && value.principalId.length > 0
    && typeof value.accessRevision === 'string' && value.accessRevision.length > 0;
}

function validSteamSubject(value: string): boolean {
  if (!/^(0|[1-9][0-9]{0,19})$/.test(value)) return false;
  try {
    const numeric = BigInt(value);
    return numeric > 0n && numeric <= 18_446_744_073_709_551_615n;
  } catch { return false; }
}

function confirmedChanges(result: D1WriteResult): number {
  if (result.success !== true || !Number.isInteger(result.meta?.changes) || (result.meta!.changes as number) < 0) {
    throw new Error('D1 write outcome is not confirmed');
  }
  return result.meta!.changes as number;
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function newSessionToken(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function isSessionRow(value: unknown): value is SessionRow {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<SessionRow>;
  return typeof row.session_id === 'string' && row.session_id.length > 0
    && typeof row.token_digest === 'string' && DIGEST_PATTERN.test(row.token_digest)
    && typeof row.person_ref === 'string' && row.person_ref.length > 0
    && row.provider === 'steam'
    && typeof row.provider_subject === 'string' && validSteamSubject(row.provider_subject)
    && row.authentication_method === 'steam-openid-2.0'
    && typeof row.identity_revision === 'string' && row.identity_revision.length > 0
    && typeof row.community_revision === 'string' && row.community_revision.length > 0
    && typeof row.access_revision === 'string' && row.access_revision.length > 0
    && Number.isSafeInteger(row.created_at) && Number.isSafeInteger(row.expires_at)
    && (row.revoked_at === null || Number.isSafeInteger(row.revoked_at));
}

/**
 * Cloudflare D1 implementations for the Steam OpenID state and Access session ports.
 * Schema installation is intentionally external until A/B reserve the shared migration number.
 */
export class D1SteamIdentityStore implements SteamSignInStateRepository, SteamAccessSessionPort {
  private readonly db: D1Database;
  private readonly accountLinks: SteamAccountLinkResolver;
  private readonly memberships: SteamMembershipReader;
  private readonly authorization: SteamSessionAuthorizationPort;
  private readonly now: () => number;

  constructor(options: D1SteamIdentityStoreOptions) {
    if (!options?.db || !options.accountLinks?.resolveConfirmed || !options.memberships?.currentMembership
      || !options.authorization?.authorizeNewSession || !options.authorization?.authorizeCurrentSession) {
      throw new TypeError('D1 identity stores require D1, Community account/membership, and Access policy ports');
    }
    this.db = options.db;
    this.accountLinks = options.accountLinks;
    this.memberships = options.memberships;
    this.authorization = options.authorization;
    this.now = options.now ?? Date.now;
  }

  private async write(query: string, ...values: unknown[]): Promise<number> {
    const result = await this.db.prepare(query).bind(...values).run();
    return confirmedChanges(result);
  }

  private async findByDigest(tokenDigest: string): Promise<SessionRow | null> {
    const row = await this.db.prepare(`
      SELECT session_id, token_digest, person_ref, provider, provider_subject,
             authentication_method, identity_revision, community_revision,
             access_revision, created_at, expires_at, revoked_at
        FROM access_sessions
       WHERE token_digest = ?
       LIMIT 1
    `).bind(tokenDigest).first<unknown>();
    if (row === null) return null;
    if (!isSessionRow(row)) throw new Error('D1 returned an invalid session row');
    return row;
  }

  private async findBySessionId(sessionId: string): Promise<SessionRow | null> {
    const row = await this.db.prepare(`
      SELECT session_id, token_digest, person_ref, provider, provider_subject,
             authentication_method, identity_revision, community_revision,
             access_revision, created_at, expires_at, revoked_at
        FROM access_sessions
       WHERE session_id = ?
       LIMIT 1
    `).bind(sessionId).first<unknown>();
    if (row === null) return null;
    if (!isSessionRow(row)) throw new Error('D1 returned an invalid session row');
    return row;
  }

  private async expireBefore(now: number): Promise<void> {
    await this.write('DELETE FROM steam_sign_in_states WHERE expires_at <= ?', now);
    await this.write('DELETE FROM access_sessions WHERE expires_at <= ? OR revoked_at IS NOT NULL', now);
  }

  async createIfAbsent(stateDigest: string, state: PendingSteamSignIn): Promise<boolean> {
    if (!DIGEST_PATTERN.test(stateDigest) || !state || typeof state.callbackUri !== 'string'
      || !state.callbackUri.startsWith('https://') || !Number.isSafeInteger(state.expiresAt) || state.expiresAt <= this.now()) return false;
    const now = this.now();
    await this.write('DELETE FROM steam_sign_in_states WHERE expires_at <= ?', now);
    const changed = await this.write(`
      INSERT INTO steam_sign_in_states (state_digest, callback_uri, expires_at, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(state_digest) DO NOTHING
    `, stateDigest, state.callbackUri, state.expiresAt, now);
    return changed === 1;
  }

  async consume(stateDigest: string, now: number): Promise<PendingSteamSignIn | null> {
    if (!DIGEST_PATTERN.test(stateDigest) || !Number.isSafeInteger(now)) return null;
    const row = await this.db.prepare(`
      DELETE FROM steam_sign_in_states
       WHERE state_digest = ? AND expires_at > ?
       RETURNING callback_uri, expires_at
    `).bind(stateDigest, now).first<{ callback_uri: string; expires_at: number }>();
    if (row === null) return null;
    if (!row || typeof row.callback_uri !== 'string' || !row.callback_uri.startsWith('https://')
      || !Number.isSafeInteger(row.expires_at) || row.expires_at <= now) throw new Error('D1 returned an invalid sign-in state');
    return Object.freeze({ callbackUri: row.callback_uri, expiresAt: row.expires_at });
  }

  async issueSession(input: {
    personRef: string;
    provider: 'steam';
    subject: string;
    authenticationMethod: 'steam-openid-2.0';
    identityRevision: string;
    expectedCommunityRevision: string;
    notAfter: number;
  }): Promise<{ status: 'issued'; token: string; expiresAt: number } | { status: 'denied' | 'conflict' | 'unavailable' }> {
    const issuedAt = this.now();
    if (!input || input.provider !== 'steam' || input.authenticationMethod !== 'steam-openid-2.0'
      || !input.personRef || !validSteamSubject(input.subject)
      || !input.identityRevision || !input.expectedCommunityRevision
      || !Number.isSafeInteger(input.notAfter) || input.notAfter <= issuedAt || input.notAfter > issuedAt + SESSION_MAX_AGE_MS) return { status: 'denied' };

    const link = await this.accountLinks.resolveConfirmed({ provider: 'steam', subject: input.subject, at: issuedAt });
    if (!isConfirmedLink(link) || link.personRef !== input.personRef || link.identityRevision !== input.identityRevision) return { status: 'denied' };
    const membership = await this.memberships.currentMembership(input.personRef);
    if (!isActiveMembership(membership)) return membership.status === 'unknown' || hasUnknownRole(membership)
      ? { status: 'unavailable' } : { status: 'denied' };
    if (membership.communityRevision !== input.expectedCommunityRevision) return { status: 'conflict' };
    const accessScope = accessScopeForConfirmedRole(membership.organizationalRole.value);
    const authorization = await this.authorization.authorizeNewSession({
      personRef: input.personRef,
      identityRevision: link.identityRevision,
      communityRevision: membership.communityRevision,
      organizationalRole: membership.organizationalRole,
      accessScope,
      at: issuedAt,
    });
    if (authorization.status === 'unknown') return { status: 'unavailable' };
    if (!isAllowed(authorization)) return { status: 'denied' };

    const currentLink = await this.accountLinks.resolveConfirmed({ provider: 'steam', subject: input.subject, at: this.now() });
    const currentMembership = await this.memberships.currentMembership(input.personRef);
    if (!isConfirmedLink(currentLink) || currentLink.personRef !== link.personRef
      || currentLink.identityRevision !== link.identityRevision) return { status: 'denied' };
    if (!isActiveMembership(currentMembership)) return currentMembership.status === 'unknown' || hasUnknownRole(currentMembership)
      ? { status: 'unavailable' } : { status: 'denied' };
    if (!sameCurrentMembership(membership, currentMembership)) return { status: 'conflict' };

    const token = newSessionToken();
    const tokenDigest = await sha256Hex(token);
    const sessionId = crypto.randomUUID();
    await this.expireBefore(issuedAt);
    const changes = await this.write(`
      INSERT INTO access_sessions (
        session_id, token_digest, person_ref, provider, provider_subject,
        authentication_method, identity_revision, community_revision,
        access_revision, created_at, expires_at, revoked_at
      ) VALUES (?, ?, ?, 'steam', ?, 'steam-openid-2.0', ?, ?, ?, ?, ?, NULL)
    `,
    sessionId, tokenDigest, input.personRef, input.subject,
    link.identityRevision, membership.communityRevision, authorization.accessRevision,
    issuedAt, input.notAfter);
    if (changes !== 1) throw new Error('D1 session insert outcome is not confirmed');
    return Object.freeze({ status: 'issued', token, expiresAt: input.notAfter });
  }

  private async markRevoked(sessionId: string, at: number): Promise<void> {
    const changed = await this.write(`
      UPDATE access_sessions SET revoked_at = ?
       WHERE session_id = ? AND revoked_at IS NULL
    `, at, sessionId);
    if (changed > 1) throw new Error('D1 revoked multiple session rows');
  }

  /** Access may call this from its existing person/grant revocation transaction boundary. */
  async revokePersonSessions(personRef: string, at = this.now()): Promise<number> {
    if (!personRef || !Number.isSafeInteger(at)) return 0;
    return this.write(`
      UPDATE access_sessions SET revoked_at = ?
       WHERE person_ref = ? AND revoked_at IS NULL
    `, at, personRef);
  }

  async resolveCurrentSession(token: string, now: number): Promise<SteamSessionPrincipal | null> {
    if (!TOKEN_PATTERN.test(token) || !Number.isSafeInteger(now)) return null;
    try {
      const row = await this.findByDigest(await sha256Hex(token));
      return row ? this.resolveCurrentSessionRow(row, now) : null;
    } catch { return null; }
  }

  /** Revalidates the presented session, then atomically revokes only that token/session pair. */
  async revokeCurrentSession(token: string, now: number): Promise<boolean> {
    if (!TOKEN_PATTERN.test(token) || !Number.isSafeInteger(now)) return false;
    const principal = await this.resolveCurrentSession(token, now);
    if (!principal) return false;
    const digest = await sha256Hex(token);
    const changed = await this.write(`
      UPDATE access_sessions SET revoked_at = ?
       WHERE session_id = ? AND token_digest = ? AND revoked_at IS NULL AND expires_at > ?
    `, now, principal.sessionId, digest, now);
    if (changed > 1) throw new Error('D1 self-revocation changed multiple session rows');
    return changed === 1;
  }

  /** Only trusted application code may call this with context produced by the session cookie resolver. */
  async resolveCurrentSessionForTrustedContext(
    context: Readonly<{ principalId: string; sessionId: string }>,
    now = this.now(),
  ): Promise<SteamSessionPrincipal | null> {
    if (!context?.principalId || !context.sessionId || !Number.isSafeInteger(now)) return null;
    try {
      const row = await this.findBySessionId(context.sessionId);
      if (!row) return null;
      const principal = await this.resolveCurrentSessionRow(row, now);
      return principal?.principalId === context.principalId && principal.sessionId === context.sessionId ? principal : null;
    } catch { return null; }
  }

  private async resolveCurrentSessionRow(row: SessionRow, now: number): Promise<SteamSessionPrincipal | null> {
    if (row.revoked_at !== null) return null;
    if (row.expires_at <= now) {
      await this.markRevoked(row.session_id, now);
      return null;
    }

    const link = await this.accountLinks.resolveConfirmed({ provider: 'steam', subject: row.provider_subject, at: now });
    if (!isConfirmedLink(link) || link.personRef !== row.person_ref || link.identityRevision !== row.identity_revision) {
      await this.markRevoked(row.session_id, now);
      return null;
    }
    const membership = await this.memberships.currentMembership(row.person_ref);
    if (!isActiveMembership(membership)) {
      await this.markRevoked(row.session_id, now);
      return null;
    }
    const accessScope = accessScopeForConfirmedRole(membership.organizationalRole.value);
    const latestRow = await this.findBySessionId(row.session_id);
    if (!latestRow || latestRow.revoked_at !== null || latestRow.expires_at <= now
      || latestRow.token_digest !== row.token_digest || latestRow.person_ref !== row.person_ref
      || latestRow.identity_revision !== row.identity_revision) return null;

    const authorization = await this.authorization.authorizeCurrentSession({
      personRef: row.person_ref,
      sessionId: row.session_id,
      provider: 'steam',
      subject: row.provider_subject,
      authenticationMethod: 'steam-openid-2.0',
      identityRevision: link.identityRevision,
      communityRevision: membership.communityRevision,
      organizationalRole: membership.organizationalRole,
      accessScope,
      issuedAccessRevision: row.access_revision,
      at: now,
    });
    if (authorization.status === 'unknown') return null;
    if (!isAllowed(authorization)) {
      await this.markRevoked(row.session_id, now);
      return null;
    }

    const finalLink = await this.accountLinks.resolveConfirmed({ provider: 'steam', subject: row.provider_subject, at: now });
    if (!isConfirmedLink(finalLink) || finalLink.personRef !== link.personRef || finalLink.identityRevision !== link.identityRevision) {
      await this.markRevoked(row.session_id, now);
      return null;
    }
    const finalMembership = await this.memberships.currentMembership(row.person_ref);
    if (!isActiveMembership(finalMembership)) {
      await this.markRevoked(row.session_id, now);
      return null;
    }
    if (!sameCurrentMembership(membership, finalMembership)) return null;
    const finalRow = await this.findBySessionId(row.session_id);
    if (!finalRow || finalRow.revoked_at !== null || finalRow.expires_at <= now
      || finalRow.token_digest !== row.token_digest || finalRow.person_ref !== row.person_ref
      || finalRow.identity_revision !== row.identity_revision) return null;
    return Object.freeze({
      principalId: authorization.principalId,
      sessionId: row.session_id,
      accessRevision: authorization.accessRevision,
      accessScope,
    });
  }
}
