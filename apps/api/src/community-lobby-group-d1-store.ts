import type {
  LobbyActiveMemberDto,
  LobbyInvitationDto,
  LobbyInvitationStatusDto,
} from '../../../packages/contracts/src/community-lobby-http.ts';
import {
  LOBBY_INVITATION_TTL_MS,
  type CommunityLobbyGroupStorePort,
  type CreateInvitationStoreResult,
  type RespondInvitationStoreResult,
} from '../../../modules/community/src/community-lobby-group.ts';

type D1Rows<T> = { success?: unknown; results?: T[] };
type D1Write = { success?: unknown; meta?: { changes?: unknown } };

type ActiveLobbyRow = {
  person_ref: string;
  nickname: string;
  organizational_role: string;
  expires_at: number;
};

type InvitationRow = {
  invitation_id: string;
  sender_person_ref: string;
  recipient_person_ref: string;
  sender_nickname: string;
  sender_role: string;
  recipient_nickname: string;
  recipient_role: string;
  note: string | null;
  request_digest: string | null;
  status: 'pending' | 'accepted' | 'declined' | 'cancelled';
  revision: number;
  created_at: number;
  expires_at: number;
  responded_at: number | null;
};

const INTERNAL_ROLES_SQL = `'MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden', 'Game Warden', 'Ancient', 'Legend', 'Member', 'MAD Junior'`;
const RECOVERY_GATE_OPEN_SQL = `EXISTS (SELECT 1 FROM community_recovery_gate WHERE gate_id = 'primary' AND state = 'open')`;
const ACTIVE_INTERNAL_MEMBER_SQL = `EXISTS (
  SELECT 1 FROM community_roster_members m_auth
  WHERE m_auth.person_ref = ?
    AND m_auth.identity_status = 'confirmed'
    AND m_auth.membership_status = 'active'
    AND m_auth.role_status = 'confirmed'
    AND m_auth.role_value IN (${INTERNAL_ROLES_SQL})
)`;

function rowsOf<T>(result: D1Rows<T>): readonly T[] {
  if (result.success !== true || !Array.isArray(result.results)) {
    throw new Error('Lobby group D1 read was not confirmed');
  }
  return result.results;
}

function changesOf(result: D1Write): number {
  const changes = result.meta?.changes;
  if (result.success !== true || !Number.isSafeInteger(changes) || (changes as number) < 0) {
    throw new Error('Lobby group D1 write was not confirmed');
  }
  return changes as number;
}

function makeId(prefix: string): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return `${prefix}-${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}

export async function opaqueLobbyMemberRef(personRef: string): Promise<string> {
  const bytes = new TextEncoder().encode(`mad-lobby-member-ref-v1:${personRef}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('');
  return `lobby-member-${hex}`;
}

async function lobbyInvitationRequestDigest(targetMemberRef: string, note: string | null): Promise<string> {
  const canonical = JSON.stringify({ targetMemberRef, note });
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)));
  return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
}

async function matchesExistingInvitationPayload(
  row: InvitationRow,
  targetMemberRef: string,
  note: string | null,
  requestDigest: string,
): Promise<boolean> {
  if (row.request_digest !== null) {
    return row.request_digest === requestDigest;
  }
  return (await opaqueLobbyMemberRef(row.recipient_person_ref)) === targetMemberRef && row.note === note;
}

function projectInvitation(row: InvitationRow, viewerRef: string, now: number): LobbyInvitationDto {
  const direction = row.recipient_person_ref === viewerRef ? 'incoming' : 'outgoing';
  const effectiveStatus: LobbyInvitationStatusDto =
    row.status === 'pending' && row.expires_at <= now ? 'expired' : row.status;
  return Object.freeze({
    id: row.invitation_id,
    direction,
    counterpartyNickname: direction === 'incoming' ? row.sender_nickname : row.recipient_nickname,
    counterpartyRole: direction === 'incoming' ? row.sender_role : row.recipient_role,
    status: effectiveStatus,
    note: row.note,
    revision: row.revision,
    createdAt: new Date(row.created_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    respondedAt: row.responded_at !== null ? new Date(row.responded_at).toISOString() : null,
  });
}

const INVITATION_SELECT = `
  SELECT
    i.invitation_id,
    i.sender_person_ref,
    i.recipient_person_ref,
    COALESCE(
      (SELECT n.nickname FROM community_nickname_periods n WHERE n.person_ref = i.sender_person_ref AND n.status = 'confirmed' AND n.end_status = 'open' LIMIT 1),
      '—'
    ) AS sender_nickname,
    COALESCE(s.role_value, 'Member') AS sender_role,
    COALESCE(
      (SELECT n.nickname FROM community_nickname_periods n WHERE n.person_ref = i.recipient_person_ref AND n.status = 'confirmed' AND n.end_status = 'open' LIMIT 1),
      '—'
    ) AS recipient_nickname,
    COALESCE(r.role_value, 'Member') AS recipient_role,
    i.note,
    i.request_digest,
    i.status,
    i.revision,
    i.created_at,
    i.expires_at,
    i.responded_at
  FROM community_lobby_invitations i
  JOIN community_roster_members s ON s.person_ref = i.sender_person_ref
  JOIN community_roster_members r ON r.person_ref = i.recipient_person_ref
`;

export class CommunityLobbyGroupD1Store implements CommunityLobbyGroupStorePort {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
      throw new TypeError('Community Lobby group store requires the shared D1 binding');
    }
    this.db = db;
  }

  private async hasActiveMemberAndOpenGate(personRef: string): Promise<boolean> {
    const row = await this.db.prepare(`
      SELECT 1 AS ok
      WHERE ${RECOVERY_GATE_OPEN_SQL}
        AND ${ACTIVE_INTERNAL_MEMBER_SQL}
    `).bind(personRef).first<{ ok: number }>();
    return row?.ok === 1;
  }

  async readActiveLobby(
    personRef: string,
    now: number,
  ): Promise<Readonly<{ activeMembers: readonly LobbyActiveMemberDto[]; invitations: readonly LobbyInvitationDto[] }>> {
    const activeRows = rowsOf(await this.db.prepare(`
      SELECT
        i.person_ref,
        COALESCE(
          (SELECT n.nickname FROM community_nickname_periods n WHERE n.person_ref = m.person_ref AND n.status = 'confirmed' AND n.end_status = 'open' LIMIT 1),
          '—'
        ) AS nickname,
        m.role_value AS organizational_role,
        i.expires_at
      FROM community_lobby_play_intents i
      JOIN community_roster_members m ON m.person_ref = i.person_ref
      WHERE i.withdrawn_at IS NULL
        AND i.expires_at > ?
        AND m.identity_status = 'confirmed'
        AND m.membership_status = 'active'
        AND m.role_status = 'confirmed'
        AND m.role_value IN (${INTERNAL_ROLES_SQL})
      ORDER BY i.created_at DESC
    `).bind(now).all<ActiveLobbyRow>());

    const activeMembers = await Promise.all(activeRows.map(async row => Object.freeze({
      memberRef: await opaqueLobbyMemberRef(row.person_ref),
      nickname: row.nickname,
      role: row.organizational_role,
      expiresAt: new Date(row.expires_at).toISOString(),
      isSelf: row.person_ref === personRef,
    })));

    const invRows = rowsOf(await this.db.prepare(`
      ${INVITATION_SELECT}
      WHERE (i.sender_person_ref = ? OR i.recipient_person_ref = ?)
        AND i.expires_at > ?
      ORDER BY i.created_at DESC
      LIMIT 40
    `).bind(personRef, personRef, now - LOBBY_INVITATION_TTL_MS).all<InvitationRow>());

    const invitations = invRows.map(row => projectInvitation(row, personRef, now));
    return Object.freeze({
      activeMembers: Object.freeze(activeMembers),
      invitations: Object.freeze(invitations),
    });
  }

  async createInvitation(
    senderRef: string,
    targetMemberRef: string,
    note: string | null,
    idempotencyKey: string,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<CreateInvitationStoreResult> {
    if (await canCommit() !== true) return { outcome: 'aborted' };

    const requestDigest = await lobbyInvitationRequestDigest(targetMemberRef, note);

    const existing = rowsOf(await this.db.prepare(`
      ${INVITATION_SELECT}
      WHERE i.sender_person_ref = ? AND i.idempotency_key = ?
    `).bind(senderRef, idempotencyKey).all<InvitationRow>());
    if (existing.length > 0) {
      if (!(await this.hasActiveMemberAndOpenGate(senderRef))) return { outcome: 'aborted' };
      const samePayload = await matchesExistingInvitationPayload(existing[0]!, targetMemberRef, note, requestDigest);
      if (!samePayload) return { outcome: 'conflict' };
      return { outcome: 'created', invitation: projectInvitation(existing[0]!, senderRef, now) };
    }

    const senderIntent = await this.db.prepare(`
      SELECT person_ref FROM community_lobby_play_intents
      WHERE person_ref = ? AND withdrawn_at IS NULL AND expires_at > ?
    `).bind(senderRef, now).first<{ person_ref: string }>();
    if (!senderIntent) return { outcome: 'sender_not_active' };

    const candidates = rowsOf(await this.db.prepare(`
      SELECT
        i.person_ref,
        COALESCE(
          (SELECT n.nickname FROM community_nickname_periods n WHERE n.person_ref = m.person_ref AND n.status = 'confirmed' AND n.end_status = 'open' LIMIT 1),
          '—'
        ) AS nickname,
        m.role_value AS organizational_role,
        i.expires_at
      FROM community_lobby_play_intents i
      JOIN community_roster_members m ON m.person_ref = i.person_ref
      WHERE i.withdrawn_at IS NULL
        AND i.expires_at > ?
        AND m.identity_status = 'confirmed'
        AND m.membership_status = 'active'
        AND m.role_status = 'confirmed'
        AND m.role_value IN (${INTERNAL_ROLES_SQL})
    `).bind(now).all<ActiveLobbyRow>());

    let target: ActiveLobbyRow | null = null;
    for (const candidate of candidates) {
      if (await opaqueLobbyMemberRef(candidate.person_ref) === targetMemberRef) {
        target = candidate;
        break;
      }
    }
    if (!target) return { outcome: 'target_not_found' };
    if (target.person_ref === senderRef) return { outcome: 'self_invite' };

    const invitationId = makeId('lobby-inv');
    const expiresAt = Math.min(now + LOBBY_INVITATION_TTL_MS, target.expires_at);

    const batchRes = await this.db.batch([
      this.db.prepare(`
        INSERT OR IGNORE INTO community_lobby_invitations (
          invitation_id, sender_person_ref, recipient_person_ref, note, request_digest, status,
          revision, idempotency_key, created_at, expires_at, responded_at
        )
        SELECT ?, ?, ?, ?, ?, 'pending', 1, ?, ?, ?, NULL
        WHERE ${RECOVERY_GATE_OPEN_SQL}
          AND ${ACTIVE_INTERNAL_MEMBER_SQL}
          AND EXISTS (
            SELECT 1 FROM community_lobby_play_intents
            WHERE person_ref = ? AND withdrawn_at IS NULL AND expires_at > ?
          )
          AND ${ACTIVE_INTERNAL_MEMBER_SQL}
          AND EXISTS (
            SELECT 1 FROM community_lobby_play_intents
            WHERE person_ref = ? AND withdrawn_at IS NULL AND expires_at > ?
          )
      `).bind(
        invitationId,
        senderRef,
        target.person_ref,
        note,
        requestDigest,
        idempotencyKey,
        now,
        expiresAt,
        senderRef,
        senderRef,
        now,
        target.person_ref,
        target.person_ref,
        now,
      ),
      this.db.prepare(`
        ${INVITATION_SELECT}
        WHERE i.sender_person_ref = ? AND i.idempotency_key = ?
      `).bind(senderRef, idempotencyKey),
    ]);
    const inserted = changesOf(batchRes[0] as D1Write);
    const rows = rowsOf(batchRes[1] as D1Rows<InvitationRow>);
    if (inserted === 0) {
      if (rows.length === 1) {
        const samePayload = await matchesExistingInvitationPayload(rows[0]!, targetMemberRef, note, requestDigest);
        if (!samePayload) return { outcome: 'conflict' };
        return { outcome: 'created', invitation: projectInvitation(rows[0]!, senderRef, now) };
      }
      return { outcome: 'aborted' };
    }
    if (rows.length !== 1) throw new Error('Lobby invitation not durable after create');
    return { outcome: 'created', invitation: projectInvitation(rows[0]!, senderRef, now) };
  }

  async respondInvitation(
    invitationId: string,
    actorRef: string,
    action: 'accept' | 'decline' | 'cancel',
    expectedRevision: number,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<RespondInvitationStoreResult> {
    if (await canCommit() !== true) return { outcome: 'aborted' };

    const existingRows = rowsOf(await this.db.prepare(`
      ${INVITATION_SELECT}
      WHERE i.invitation_id = ?
    `).bind(invitationId).all<InvitationRow>());
    if (existingRows.length === 0) return { outcome: 'not_found' };
    const current = existingRows[0]!;

    if (action === 'cancel') {
      if (current.sender_person_ref !== actorRef) return { outcome: 'forbidden' };
    } else {
      if (current.recipient_person_ref !== actorRef) return { outcome: 'forbidden' };
    }

    if (current.revision !== expectedRevision || current.status !== 'pending') {
      return { outcome: 'conflict' };
    }
    if (current.expires_at <= now) return { outcome: 'expired' };

    const nextStatus = action === 'accept' ? 'accepted' : action === 'decline' ? 'declined' : 'cancelled';
    const nextRevision = current.revision + 1;

    const senderActiveClause = action === 'accept'
      ? ` AND ${ACTIVE_INTERNAL_MEMBER_SQL}`
      : '';
    const updateBindings: unknown[] = [
      nextStatus,
      nextRevision,
      now,
      invitationId,
      expectedRevision,
      now,
      actorRef,
    ];
    if (action === 'accept') {
      updateBindings.push(current.sender_person_ref);
    }

    const batchRes = await this.db.batch([
      this.db.prepare(`
        UPDATE community_lobby_invitations
        SET status = ?, revision = ?, responded_at = ?
        WHERE invitation_id = ?
          AND revision = ?
          AND status = 'pending'
          AND expires_at > ?
          AND ${RECOVERY_GATE_OPEN_SQL}
          AND ${ACTIVE_INTERNAL_MEMBER_SQL}${senderActiveClause}
      `).bind(...updateBindings),
      this.db.prepare(`
        ${INVITATION_SELECT}
        WHERE i.invitation_id = ?
      `).bind(invitationId),
    ]);
    if (changesOf(batchRes[0] as D1Write) === 0) {
      if (!(await this.hasActiveMemberAndOpenGate(actorRef))) return { outcome: 'aborted' };
      if (action === 'accept' && !(await this.hasActiveMemberAndOpenGate(current.sender_person_ref))) {
        return { outcome: 'aborted' };
      }
      return { outcome: 'conflict' };
    }
    const rows = rowsOf(batchRes[1] as D1Rows<InvitationRow>);
    if (rows.length !== 1) throw new Error('Lobby invitation not durable after update');
    return { outcome: 'updated', invitation: projectInvitation(rows[0]!, actorRef, now) };
  }
}

export function createCommunityLobbyGroupD1Store(db: D1Database): CommunityLobbyGroupD1Store {
  return new CommunityLobbyGroupD1Store(db);
}
