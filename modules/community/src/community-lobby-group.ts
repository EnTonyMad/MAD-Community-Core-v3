import type {
  CommunityLobbyActiveResponseDto,
  CommunityLobbyCreateInvitationRequestDto,
  CommunityLobbyRespondInvitationRequestDto,
  LobbyActiveMemberDto,
  LobbyInvitationDto,
} from '../../../packages/contracts/src/community-lobby-http.ts';

export type CommunityLobbyGroupContext = Readonly<{ principalId: string; sessionId: string }>;

export type CommunityLobbyGroupAccessDecision =
  | Readonly<{ allowed: true; accessRevision: string }>
  | Readonly<{ allowed: false }>;

export interface CommunityLobbyGroupAccessPort {
  authorizeMember(context: CommunityLobbyGroupContext): Promise<CommunityLobbyGroupAccessDecision>;
}

export type CreateInvitationStoreResult =
  | Readonly<{ outcome: 'created'; invitation: LobbyInvitationDto }>
  | Readonly<{ outcome: 'conflict' }>
  | Readonly<{ outcome: 'sender_not_active' }>
  | Readonly<{ outcome: 'target_not_found' }>
  | Readonly<{ outcome: 'self_invite' }>
  | Readonly<{ outcome: 'aborted' }>;

export type RespondInvitationStoreResult =
  | Readonly<{ outcome: 'updated'; invitation: LobbyInvitationDto }>
  | Readonly<{ outcome: 'not_found' }>
  | Readonly<{ outcome: 'forbidden' }>
  | Readonly<{ outcome: 'conflict' }>
  | Readonly<{ outcome: 'expired' }>
  | Readonly<{ outcome: 'aborted' }>;

export interface CommunityLobbyGroupStorePort {
  readActiveLobby(
    personRef: string,
    now: number,
  ): Promise<Readonly<{ activeMembers: readonly LobbyActiveMemberDto[]; invitations: readonly LobbyInvitationDto[] }>>;
  createInvitation(
    senderRef: string,
    targetMemberRef: string,
    note: string | null,
    idempotencyKey: string,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<CreateInvitationStoreResult>;
  respondInvitation(
    invitationId: string,
    actorRef: string,
    action: 'accept' | 'decline' | 'cancel',
    expectedRevision: number,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<RespondInvitationStoreResult>;
}

export type CommunityLobbyActiveResult =
  | Readonly<{ status: 'ready'; activeMembers: readonly LobbyActiveMemberDto[]; invitations: readonly LobbyInvitationDto[] }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

export type CommunityLobbyCreateInvitationResult =
  | Readonly<{ status: 'created'; invitation: LobbyInvitationDto }>
  | Readonly<{ status: 'conflict' }>
  | Readonly<{ status: 'invalid'; reason: string }>
  | Readonly<{ status: 'not_found' }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

export type CommunityLobbyRespondInvitationResult =
  | Readonly<{ status: 'updated'; invitation: LobbyInvitationDto }>
  | Readonly<{ status: 'invalid'; reason: string }>
  | Readonly<{ status: 'not_found' }>
  | Readonly<{ status: 'conflict' }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

export const LOBBY_INVITATION_TTL_MS = 30 * 60 * 1000;

const MEMBER_REF_PATTERN = /^lobby-member-[a-f0-9]{16,64}$/;
const INVITATION_ID_PATTERN = /^lobby-inv-[a-z0-9-]{4,80}$/;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const MAX_NOTE_LENGTH = 160;
const ACTIONS: ReadonlySet<string> = new Set(['accept', 'decline', 'cancel']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isCommunityLobbyActiveResponse(value: unknown): value is CommunityLobbyActiveResponseDto {
  if (!isRecord(value) || value.status !== 'ready') return false;
  if (!Array.isArray(value.activeMembers) || !Array.isArray(value.invitations)) return false;
  return value.activeMembers.every(m => isRecord(m)
    && typeof m.memberRef === 'string' && MEMBER_REF_PATTERN.test(m.memberRef)
    && typeof m.nickname === 'string' && m.nickname.length > 0
    && typeof m.role === 'string' && m.role.length > 0
    && typeof m.expiresAt === 'string' && Number.isFinite(Date.parse(m.expiresAt))
    && typeof m.isSelf === 'boolean')
    && value.invitations.every(inv => isRecord(inv)
      && typeof inv.id === 'string' && INVITATION_ID_PATTERN.test(inv.id)
      && (inv.direction === 'incoming' || inv.direction === 'outgoing')
      && typeof inv.counterpartyNickname === 'string'
      && typeof inv.counterpartyRole === 'string'
      && typeof inv.status === 'string'
      && Number.isSafeInteger(inv.revision));
}

export class CommunityLobbyGroupApplication {
  private readonly access: CommunityLobbyGroupAccessPort;
  private readonly store: CommunityLobbyGroupStorePort;
  private readonly now: () => number;

  constructor(access: CommunityLobbyGroupAccessPort, store: CommunityLobbyGroupStorePort, now: () => number = Date.now) {
    if (!access?.authorizeMember || !store?.readActiveLobby || !store?.createInvitation || !store?.respondInvitation) {
      throw new TypeError('Community Lobby Group requires trusted access and store ports');
    }
    this.access = access;
    this.store = store;
    this.now = now;
  }

  async readActive(context: CommunityLobbyGroupContext): Promise<CommunityLobbyActiveResult> {
    const before = await this.authorize(context);
    if (!before) return { status: 'restricted' };
    try {
      const data = await this.store.readActiveLobby(context.principalId, this.now());
      const after = await this.authorize(context);
      if (!after || after.accessRevision !== before.accessRevision) return { status: 'restricted' };
      return { status: 'ready', activeMembers: data.activeMembers, invitations: data.invitations };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async invite(
    context: CommunityLobbyGroupContext,
    idempotencyKey: string,
    input: unknown,
  ): Promise<CommunityLobbyCreateInvitationResult> {
    const before = await this.authorize(context);
    if (!before) return { status: 'restricted' };
    if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_PATTERN.test(idempotencyKey)) {
      return { status: 'invalid', reason: 'invalid_idempotency_key' };
    }
    if (!isRecord(input)) return { status: 'invalid', reason: 'invalid_payload' };
    const raw = input as Partial<CommunityLobbyCreateInvitationRequestDto>;
    if (typeof raw.targetMemberRef !== 'string' || !MEMBER_REF_PATTERN.test(raw.targetMemberRef)) {
      return { status: 'invalid', reason: 'invalid_target_member_ref' };
    }
    let note: string | null = null;
    if (raw.note !== undefined && raw.note !== null) {
      if (typeof raw.note !== 'string') return { status: 'invalid', reason: 'invalid_note' };
      const trimmed = raw.note.trim();
      if (trimmed.length > MAX_NOTE_LENGTH) return { status: 'invalid', reason: 'invalid_note' };
      note = trimmed || null;
    }

    try {
      const result = await this.store.createInvitation(
        context.principalId,
        raw.targetMemberRef,
        note,
        idempotencyKey,
        this.now(),
        async () => (await this.authorize(context))?.accessRevision === before.accessRevision,
      );
      if (result.outcome === 'aborted') return { status: 'restricted' };
      if (result.outcome === 'conflict') return { status: 'conflict' };
      if (result.outcome === 'sender_not_active') return { status: 'invalid', reason: 'sender_intent_not_active' };
      if (result.outcome === 'self_invite') return { status: 'invalid', reason: 'cannot_invite_self' };
      if (result.outcome === 'target_not_found') return { status: 'not_found' };
      const after = await this.authorize(context);
      if (!after || after.accessRevision !== before.accessRevision) return { status: 'restricted' };
      return { status: 'created', invitation: result.invitation };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async respond(
    context: CommunityLobbyGroupContext,
    invitationId: string,
    input: unknown,
  ): Promise<CommunityLobbyRespondInvitationResult> {
    const before = await this.authorize(context);
    if (!before) return { status: 'restricted' };
    if (typeof invitationId !== 'string' || !INVITATION_ID_PATTERN.test(invitationId)) {
      return { status: 'invalid', reason: 'invalid_invitation_id' };
    }
    if (!isRecord(input)) return { status: 'invalid', reason: 'invalid_payload' };
    const raw = input as Partial<CommunityLobbyRespondInvitationRequestDto>;
    if (!Number.isSafeInteger(raw.expectedRevision) || (raw.expectedRevision as number) < 1) {
      return { status: 'invalid', reason: 'invalid_expected_revision' };
    }
    if (typeof raw.action !== 'string' || !ACTIONS.has(raw.action)) {
      return { status: 'invalid', reason: 'invalid_action' };
    }

    try {
      const result = await this.store.respondInvitation(
        invitationId,
        context.principalId,
        raw.action as 'accept' | 'decline' | 'cancel',
        raw.expectedRevision as number,
        this.now(),
        async () => (await this.authorize(context))?.accessRevision === before.accessRevision,
      );
      if (result.outcome === 'aborted' || result.outcome === 'forbidden') return { status: 'restricted' };
      if (result.outcome === 'not_found') return { status: 'not_found' };
      if (result.outcome === 'conflict') return { status: 'conflict' };
      if (result.outcome === 'expired') return { status: 'invalid', reason: 'invitation_expired' };
      const after = await this.authorize(context);
      if (!after || after.accessRevision !== before.accessRevision) return { status: 'restricted' };
      return { status: 'updated', invitation: result.invitation };
    } catch {
      return { status: 'unavailable' };
    }
  }

  private async authorize(
    context: CommunityLobbyGroupContext,
  ): Promise<Extract<CommunityLobbyGroupAccessDecision, { allowed: true }> | null> {
    if (!context?.principalId || !context.sessionId) return null;
    try {
      const decision = await this.access.authorizeMember(context);
      return decision.allowed && decision.accessRevision ? decision : null;
    } catch {
      return null;
    }
  }
}
