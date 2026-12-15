import type { CommunityLifeAccessPort, CommunityLifeReadContext } from './community-life-application.ts';
import { lobbyPlayIntentExpiresAt } from './domain.ts';

/** Confirmed current Lobby intent; member identity remains inside the module boundary. */
export type CommunityLifeLobbyIntent = Readonly<{
  intentId: string;
  createdAt: string;
  expiresAt: string;
}>;

export type CommunityLifeLobbyIntentRecord = CommunityLifeLobbyIntent & Readonly<{ memberId: string }>;

export type LobbyIntentActivateResult =
  | Readonly<{ status: 'created' | 'active'; intent: CommunityLifeLobbyIntentRecord }>
  | Readonly<{ status: 'denied' }>;

/**
 * Owner-owned persistence boundary. Implementations must execute each method
 * atomically, keep at most one unexpired intent per member, treat expiresAt <=
 * now as inactive, and reject a commit if the supplied server access revision
 * is no longer current. No table or storage engine is selected here.
 */
export interface CommunityLifeLobbyIntentRepositoryPort {
  activate(input: CommunityLifeLobbyIntentRecord & Readonly<{ now: string; accessRevision: string }>): Promise<LobbyIntentActivateResult>;
  /** Atomically clears the member's current unexpired slot; expired/missing slots are no-ops and no history is retained. */
  withdraw(input: Readonly<{ memberId: string; now: string; accessRevision: string }>): Promise<'withdrawn' | 'no-active' | 'denied'>;
}

export interface CommunityLifeClockPort {
  now(): string;
}

export type LobbyIntentResult =
  | Readonly<{ status: 'created' | 'already-active'; intent: CommunityLifeLobbyIntent }>
  | Readonly<{ status: 'withdrawn' | 'no-active' }>
  | Readonly<{ status: 'denied' | 'unavailable' }>;

function instant(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : null;
}

function safeIntent(intent: CommunityLifeLobbyIntentRecord, memberId: string): CommunityLifeLobbyIntent | null {
  const createdAt = instant(intent.createdAt);
  const expiresAt = instant(intent.expiresAt);
  if (intent.memberId !== memberId || !/^[A-Za-z0-9:_-]{1,128}$/.test(intent.intentId)
    || createdAt === null || expiresAt === null || lobbyPlayIntentExpiresAt(intent.createdAt) !== intent.expiresAt) return null;
  return { intentId: intent.intentId, createdAt: intent.createdAt, expiresAt: intent.expiresAt };
}

/**
 * Server-side application for the approved F20 play intent only. Membership is
 * established by the existing trusted Community Access decision; clients send
 * no member ID or grant. Composition, invitations and notification are outside
 * this command.
 */
export class CommunityLifeLobbyIntentApplication {
  private readonly access: Pick<CommunityLifeAccessPort, 'authorize'>;
  private readonly repository: CommunityLifeLobbyIntentRepositoryPort;
  private readonly clock: CommunityLifeClockPort;
  private readonly allocateIntentId: () => string;

  constructor(dependencies: {
    access: Pick<CommunityLifeAccessPort, 'authorize'>;
    repository: CommunityLifeLobbyIntentRepositoryPort;
    clock: CommunityLifeClockPort;
    allocateIntentId: () => string;
  }) {
    this.access = dependencies.access;
    this.repository = dependencies.repository;
    this.clock = dependencies.clock;
    this.allocateIntentId = dependencies.allocateIntentId;
  }

  async expressIntent(context: CommunityLifeReadContext): Promise<LobbyIntentResult> {
    const authorized = await this.authorizedRevision(context);
    if (!authorized) return { status: 'denied' };
    const now = this.clock.now();
    const nowMs = instant(now);
    if (nowMs === null) return { status: 'unavailable' };
    const intentId = this.allocateIntentId();
    if (!/^[A-Za-z0-9:_-]{1,128}$/.test(intentId)) return { status: 'unavailable' };
    const expiresAt = lobbyPlayIntentExpiresAt(now);
    if (!expiresAt) return { status: 'unavailable' };

    try {
      const result = await this.repository.activate({
        intentId, memberId: context.principalId, createdAt: now, expiresAt, now, accessRevision: authorized,
      });
      if (result.status === 'denied') return { status: 'denied' };
      const intent = safeIntent(result.intent, context.principalId);
      if (!intent || Date.parse(intent.createdAt) > nowMs || Date.parse(intent.expiresAt) <= nowMs) return { status: 'unavailable' };
      return { status: result.status === 'created' ? 'created' : 'already-active', intent };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async withdrawIntent(context: CommunityLifeReadContext): Promise<LobbyIntentResult> {
    const authorized = await this.authorizedRevision(context);
    if (!authorized) return { status: 'denied' };
    const now = this.clock.now();
    if (instant(now) === null) return { status: 'unavailable' };
    try {
      const result = await this.repository.withdraw({ memberId: context.principalId, now, accessRevision: authorized });
      return result === 'denied' ? { status: 'denied' } : { status: result };
    } catch {
      return { status: 'unavailable' };
    }
  }

  private async authorizedRevision(context: CommunityLifeReadContext): Promise<string | null> {
    if (!context?.principalId?.trim() || !context?.sessionId?.trim()) return null;
    try {
      const initial = await this.access.authorize(context, 'lobby');
      if (!initial.allowed || !initial.accessRevision?.trim()) return null;
      const current = await this.access.authorize(context, 'lobby');
      return current.allowed && current.accessRevision === initial.accessRevision ? current.accessRevision : null;
    } catch {
      return null;
    }
  }
}

export function composeCommunityLifeLobbyIntentApplication(dependencies: {
  access: Pick<CommunityLifeAccessPort, 'authorize'>;
  repository: CommunityLifeLobbyIntentRepositoryPort;
  clock: CommunityLifeClockPort;
  allocateIntentId: () => string;
}): CommunityLifeLobbyIntentApplication {
  return new CommunityLifeLobbyIntentApplication(dependencies);
}
