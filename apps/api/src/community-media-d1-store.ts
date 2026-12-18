import type { MediaCategoryDto, MediaItemDto, MediaSourceKindDto } from '../../../packages/contracts/src/community-media-http.ts';
import type {
  CommunityMediaModerationCommand,
  CommunityMediaRepositoryPort,
  CommunityMediaSnapshot,
  CommunityMediaSubmitCommand,
  MediaCategoryFilter,
} from '../../../modules/community/src/community-media.ts';

type D1Rows<T> = { success?: unknown; results?: T[] };
type D1Write = { success?: unknown; meta?: { changes?: unknown } };

type MediaRow = {
  media_id: string;
  command_key: string;
  request_digest: string;
  category: string;
  title: string;
  description: string;
  source_kind: string;
  source_url: string | null;
  audience: string;
  moderation_status: string;
  submitted_at: string;
  revision: number;
};

function rowsOf<T>(result: D1Rows<T>): readonly T[] {
  if (result.success !== true || !Array.isArray(result.results)) throw new Error('Media D1 read was not confirmed');
  return result.results;
}

function changesOf(result: D1Write): number {
  const changes = result.meta?.changes;
  if (result.success !== true || !Number.isSafeInteger(changes) || (changes as number) < 0 || (changes as number) > 1) {
    throw new Error('Media D1 write was not confirmed');
  }
  return changes as number;
}

function projectRow(row: MediaRow): MediaItemDto {
  if (row.moderation_status !== 'approved' && row.moderation_status !== 'pending') {
    throw new Error('Unexpected media moderation status in projection');
  }
  return Object.freeze({
    mediaId: row.media_id,
    category: row.category as MediaCategoryDto,
    title: row.title,
    description: row.description,
    sourceKind: row.source_kind as MediaSourceKindDto,
    sourceUrl: row.source_url,
    submittedAt: row.submitted_at,
    revision: row.revision,
    moderationStatus: row.moderation_status,
  });
}

function targetStatusFor(action: CommunityMediaModerationCommand['action']): { status: 'approved' | 'rejected' | 'removed'; auditAction: 'approved' | 'rejected' | 'removed' } {
  if (action === 'approve') return { status: 'approved', auditAction: 'approved' };
  if (action === 'reject') return { status: 'rejected', auditAction: 'rejected' };
  return { status: 'removed', auditAction: 'removed' };
}

const INTERNAL_ROLES_SQL = `'MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden', 'Game Warden', 'Ancient', 'Legend', 'Member', 'MAD Junior'`;
const MEDIA_MODERATOR_ROLES_SQL = `'MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden'`;
const RECOVERY_GATE_OPEN_SQL = `EXISTS (SELECT 1 FROM community_recovery_gate WHERE gate_id = 'primary' AND state = 'open')`;
const ACTIVE_INTERNAL_MEMBER_SQL = `EXISTS (
  SELECT 1 FROM community_roster_members m_auth
  WHERE m_auth.person_ref = ?
    AND m_auth.identity_status = 'confirmed'
    AND m_auth.membership_status = 'active'
    AND m_auth.role_status = 'confirmed'
    AND m_auth.role_value IN (${INTERNAL_ROLES_SQL})
)`;
const ACTIVE_MEDIA_MODERATOR_SQL = `EXISTS (
  SELECT 1 FROM community_roster_members m_auth
  WHERE m_auth.person_ref = ?
    AND m_auth.identity_status = 'confirmed'
    AND m_auth.membership_status = 'active'
    AND m_auth.role_status = 'confirmed'
    AND m_auth.role_value IN (${MEDIA_MODERATOR_ROLES_SQL})
)`;

/** Community-owned D1 store for F16 MAD Media items and append-only moderation audit records. */
export class CommunityMediaD1Store implements CommunityMediaRepositoryPort {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
      throw new TypeError('Media store requires the shared D1 binding');
    }
    this.db = db;
  }

  private async isActiveModeratorAndOpenGate(actorRef: string): Promise<boolean> {
    const row = await this.db.prepare(`
      SELECT 1 AS ok
      WHERE ${RECOVERY_GATE_OPEN_SQL}
        AND ${ACTIVE_MEDIA_MODERATOR_SQL}
    `).bind(actorRef).first<{ ok: number }>();
    return row?.ok === 1;
  }

  async readMedia(category: MediaCategoryFilter, includePending: boolean): Promise<CommunityMediaSnapshot> {
    const approvedQuery = category === 'all'
      ? this.db.prepare(`
          SELECT media_id, command_key, request_digest, category, title, description, source_kind, source_url,
                 audience, moderation_status, submitted_at, revision
          FROM community_media_items
          WHERE moderation_status = 'approved'
          ORDER BY submitted_at DESC, media_id ASC
        `).all<MediaRow>()
      : this.db.prepare(`
          SELECT media_id, command_key, request_digest, category, title, description, source_kind, source_url,
                 audience, moderation_status, submitted_at, revision
          FROM community_media_items
          WHERE moderation_status = 'approved' AND category = ?
          ORDER BY submitted_at DESC, media_id ASC
        `).bind(category).all<MediaRow>();

    const approvedRows = rowsOf(await approvedQuery as D1Rows<MediaRow>);
    const pendingRows = includePending
      ? rowsOf(await this.db.prepare(`
          SELECT media_id, command_key, request_digest, category, title, description, source_kind, source_url,
                 audience, moderation_status, submitted_at, revision
          FROM community_media_items
          WHERE moderation_status = 'pending'
          ORDER BY submitted_at ASC, media_id ASC
        `).all<MediaRow>() as D1Rows<MediaRow>)
      : [];

    const digestInput = JSON.stringify([
      approvedRows.map(r => [r.media_id, r.revision, r.moderation_status]),
      pendingRows.map(r => [r.media_id, r.revision, r.moderation_status]),
    ]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(digestInput));
    const snapshotRevision = `media-${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
    return Object.freeze({
      snapshotRevision,
      approved: Object.freeze(approvedRows.map(projectRow)),
      pending: Object.freeze(pendingRows.map(projectRow)),
    });
  }

  async submitMedia(
    command: CommunityMediaSubmitCommand,
    canCommit: () => Promise<boolean>,
  ): Promise<Readonly<{ status: 'submitted' | 'replayed'; item: MediaItemDto }> | Readonly<{ status: 'conflict' | 'denied' }>> {
    if (await canCommit() !== true) return { status: 'denied' };
    const mediaId = `media-${crypto.randomUUID()}`;
    const auditId = `media-audit-${crypto.randomUUID()}`;
    const results = await this.db.batch([
      this.db.prepare(`
        INSERT OR IGNORE INTO community_media_items (
          media_id, command_key, request_digest, category, title, description,
          source_kind, source_url, audience, moderation_status,
          submitted_by, submitted_at, moderated_by, moderated_at, moderation_reason, revision
        )
        SELECT ?, ?, ?, ?, ?, ?, 'member-submission', ?, 'internal', 'pending', ?, ?, NULL, NULL, NULL, 1
        WHERE ${RECOVERY_GATE_OPEN_SQL}
          AND ${ACTIVE_INTERNAL_MEMBER_SQL}
      `).bind(
        mediaId, command.commandKey, command.requestDigest, command.category,
        command.title, command.description, command.sourceUrl, command.actorRef, command.submittedAt,
        command.actorRef,
      ),
      this.db.prepare(`
        SELECT media_id, command_key, request_digest, category, title, description, source_kind, source_url,
               audience, moderation_status, submitted_at, revision
        FROM community_media_items
        WHERE command_key = ?
      `).bind(command.commandKey),
    ]);
    if (!Array.isArray(results) || results.length !== 2) throw new Error('Media D1 submission outcome is not confirmed');
    const changes = changesOf(results[0] as D1Write);
    const rows = rowsOf(results[1] as D1Rows<MediaRow>);
    if (changes === 0 && rows.length === 0) return { status: 'denied' };
    if (rows.length !== 1 || !rows[0]) throw new Error('Media submission was not durable after write');
    const stored = rows[0];
    if (stored.request_digest !== command.requestDigest) return { status: 'conflict' };
    if (changes === 1) {
      await this.db.prepare(`
        INSERT INTO community_media_audit (audit_id, media_id, action, actor_ref, access_revision, recorded_at, reason)
        VALUES (?, ?, 'submitted', ?, ?, ?, NULL)
      `).bind(auditId, stored.media_id, command.actorRef, command.accessRevision, command.submittedAt).run();
      return { status: 'submitted', item: projectRow(stored) };
    }
    return { status: 'replayed', item: projectRow(stored) };
  }

  async moderateMedia(
    command: CommunityMediaModerationCommand,
    canCommit: () => Promise<boolean>,
  ): Promise<Readonly<{ status: 'moderated'; revision: number }> | Readonly<{ status: 'not-found' | 'conflict' | 'denied' }>> {
    if (await canCommit() !== true) return { status: 'denied' };
    const existing = await this.db.prepare(`
      SELECT media_id, moderation_status, revision
      FROM community_media_items
      WHERE media_id = ?
      LIMIT 1
    `).bind(command.mediaId).first<{ media_id: string; moderation_status: string; revision: number }>();
    if (!existing) return { status: 'not-found' };
    if (existing.revision !== command.expectedRevision) return { status: 'conflict' };
    if (existing.moderation_status === 'removed') return { status: 'conflict' };
    if ((command.action === 'approve' || command.action === 'reject') && existing.moderation_status !== 'pending') {
      return { status: 'conflict' };
    }

    const { status: nextStatus, auditAction } = targetStatusFor(command.action);
    const nextRevision = existing.revision + 1;
    const auditId = `media-audit-${crypto.randomUUID()}`;
    const clearSourceUrl = command.action === 'remove';
    const results = await this.db.batch([
      clearSourceUrl
        ? this.db.prepare(`
            UPDATE community_media_items
            SET moderation_status = ?, source_url = NULL, moderated_by = ?, moderated_at = ?, moderation_reason = ?, revision = ?
            WHERE media_id = ? AND revision = ?
              AND ${RECOVERY_GATE_OPEN_SQL}
              AND ${ACTIVE_MEDIA_MODERATOR_SQL}
          `).bind(nextStatus, command.actorRef, command.moderatedAt, command.reason, nextRevision, command.mediaId, command.expectedRevision, command.actorRef)
        : this.db.prepare(`
            UPDATE community_media_items
            SET moderation_status = ?, moderated_by = ?, moderated_at = ?, moderation_reason = ?, revision = ?
            WHERE media_id = ? AND revision = ?
              AND ${RECOVERY_GATE_OPEN_SQL}
              AND ${ACTIVE_MEDIA_MODERATOR_SQL}
          `).bind(nextStatus, command.actorRef, command.moderatedAt, command.reason, nextRevision, command.mediaId, command.expectedRevision, command.actorRef),
      this.db.prepare(`
        INSERT INTO community_media_audit (audit_id, media_id, action, actor_ref, access_revision, recorded_at, reason)
        SELECT ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM community_media_items WHERE media_id = ? AND revision = ?)
      `).bind(
        auditId, command.mediaId, auditAction, command.actorRef, command.accessRevision, command.moderatedAt, command.reason,
        command.mediaId, nextRevision,
      ),
    ]);
    if (!Array.isArray(results) || results.length !== 2) throw new Error('Media moderation D1 batch outcome is not confirmed');
    const updated = changesOf(results[0] as D1Write);
    if (updated === 0) {
      if (!(await this.isActiveModeratorAndOpenGate(command.actorRef))) return { status: 'denied' };
      return { status: 'conflict' };
    }
    return { status: 'moderated', revision: nextRevision };
  }
}

export function createCommunityMediaD1Store(db: D1Database): CommunityMediaD1Store {
  return new CommunityMediaD1Store(db);
}
