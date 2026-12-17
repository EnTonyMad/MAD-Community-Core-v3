/** The first F20 slice stores only the requesting member's play intention. */
export type CommunityLobbyContext = Readonly<{ principalId: string; sessionId: string }>;
export type CommunityLobbyIntentStatus = 'none' | 'active' | 'expired' | 'withdrawn';
export type CommunityLobbyIntentView = Readonly<{
  status: CommunityLobbyIntentStatus;
  expiresAt?: string;
}>;
export type CommunityLobbyAccessDecision =
  | Readonly<{ allowed: true; accessRevision: string }>
  | Readonly<{ allowed: false }>;

export interface CommunityLobbyAccessPort {
  /** Confirms an active current member from trusted server identity and Access state. */
  authorizeMember(context: CommunityLobbyContext): Promise<CommunityLobbyAccessDecision>;
}

export interface CommunityLobbyIntentPort {
  readOwnIntent(personRef: string, now: number): Promise<CommunityLobbyIntentView>;
  wantToPlay(personRef: string, now: number, canCommit: () => Promise<boolean>): Promise<CommunityLobbyIntentView | null>;
  withdrawIntent(personRef: string, now: number, canCommit: () => Promise<boolean>): Promise<CommunityLobbyIntentView | null>;
}

export type CommunityLobbyResult =
  | Readonly<{ status: 'ready'; intent: CommunityLobbyIntentView }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

const INTENT_TTL_MS = 2 * 60 * 60 * 1000;

/**
 * Keeps the member, TTL and revocation decisions server-owned. Reads and writes
 * are bracketed by current membership authorization; clients send no identity,
 * expiry, group or invitation fields.
 */
export class CommunityLobbyApplication {
  private readonly access: CommunityLobbyAccessPort;
  private readonly intents: CommunityLobbyIntentPort;
  private readonly now: () => number;

  constructor(access: CommunityLobbyAccessPort, intents: CommunityLobbyIntentPort, now: () => number = Date.now) {
    if (!access?.authorizeMember || !intents?.readOwnIntent || !intents?.wantToPlay || !intents?.withdrawIntent) {
      throw new TypeError('Community Lobby requires trusted membership Access and intent ports');
    }
    this.access = access;
    this.intents = intents;
    this.now = now;
  }

  async read(context: CommunityLobbyContext): Promise<CommunityLobbyResult> {
    const before = await this.authorize(context);
    if (!before) return { status: 'restricted' };
    try {
      const intent = await this.intents.readOwnIntent(context.principalId, this.now());
      const after = await this.authorize(context);
      return after?.accessRevision === before.accessRevision ? { status: 'ready', intent } : { status: 'restricted' };
    } catch { return { status: 'unavailable' }; }
  }

  async wantToPlay(context: CommunityLobbyContext): Promise<CommunityLobbyResult> {
    const before = await this.authorize(context);
    if (!before) return { status: 'restricted' };
    try {
      const intent = await this.intents.wantToPlay(context.principalId, this.now(), async () =>
        (await this.authorize(context))?.accessRevision === before.accessRevision);
      if (!intent) return { status: 'restricted' };
      const after = await this.authorize(context);
      return after?.accessRevision === before.accessRevision ? { status: 'ready', intent } : { status: 'restricted' };
    } catch { return { status: 'unavailable' }; }
  }

  async withdraw(context: CommunityLobbyContext): Promise<CommunityLobbyResult> {
    const before = await this.authorize(context);
    if (!before) return { status: 'restricted' };
    try {
      const intent = await this.intents.withdrawIntent(context.principalId, this.now(), async () =>
        (await this.authorize(context))?.accessRevision === before.accessRevision);
      if (!intent) return { status: 'restricted' };
      const after = await this.authorize(context);
      return after?.accessRevision === before.accessRevision ? { status: 'ready', intent } : { status: 'restricted' };
    } catch { return { status: 'unavailable' }; }
  }

  private async authorize(context: CommunityLobbyContext): Promise<Extract<CommunityLobbyAccessDecision, { allowed: true }> | null> {
    if (!context?.principalId || !context.sessionId) return null;
    try {
      const decision = await this.access.authorizeMember(context);
      return decision.allowed && decision.accessRevision ? decision : null;
    } catch { return null; }
  }
}

export const COMMUNITY_LOBBY_INTENT_TTL_MS = INTENT_TTL_MS;
