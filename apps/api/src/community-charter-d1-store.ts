import type { CharterRevisionDto } from '../../../packages/contracts/src/community-charter-http.ts';
import type { CharterPublishCommand, CommunityCharterRepositoryPort, CommunityCharterSnapshot } from '../../../modules/community/src/community-charter.ts';

type D1Rows<T> = { success?: unknown; results?: T[] };
type CharterRevisionRow = {
  revision_id: string;
  version_label: string;
  revision_order: number;
  effective_at: string;
  published_at: string;
  source_ref: string;
  title_json: string;
  summary_json: string;
  sections_json: string;
  content_digest: string;
  is_current: number;
};

function parseJson(raw: string, label: string): unknown {
  try { return JSON.parse(raw); } catch { throw new Error(`Stored Charter ${label} JSON is invalid`); }
}

/** Community-owned D1 reader for verified official MAD Charter revisions. */
export class CommunityCharterD1Store implements CommunityCharterRepositoryPort {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    if (!db || typeof db.prepare !== 'function') throw new TypeError('Charter store requires the shared D1 binding');
    this.db = db;
  }

  async readRevisions(): Promise<CommunityCharterSnapshot> {
    const result = await this.db.prepare(`
      SELECT revision_id, version_label, revision_order, effective_at, published_at,
             source_ref, title_json, summary_json, sections_json, content_digest, is_current
      FROM community_charter_revisions
      ORDER BY revision_order DESC, revision_id COLLATE BINARY ASC
    `).all<CharterRevisionRow>() as D1Rows<CharterRevisionRow>;
    if (result.success !== true || !Array.isArray(result.results)) {
      throw new Error('Charter D1 read was not confirmed');
    }
    const rows = result.results;
    let currentRevisionId: string | null = null;
    const revisions: CharterRevisionDto[] = [];
    for (const row of rows) {
      if (row.is_current === 1) {
        if (currentRevisionId !== null) throw new Error('Multiple current Charter revisions found');
        currentRevisionId = row.revision_id;
      } else if (row.is_current !== 0) {
        throw new Error('Invalid Charter current revision marker');
      }
      revisions.push(Object.freeze({
        revisionId: row.revision_id,
        versionLabel: row.version_label,
        effectiveAt: row.effective_at,
        publishedAt: row.published_at,
        sourceRef: row.source_ref,
        title: parseJson(row.title_json, 'title') as CharterRevisionDto['title'],
        summary: parseJson(row.summary_json, 'summary') as CharterRevisionDto['summary'],
        sections: parseJson(row.sections_json, 'sections') as CharterRevisionDto['sections'],
      }));
    }
    const digestInput = JSON.stringify(rows.map(row => [row.revision_id, row.revision_order, row.content_digest, row.is_current]));
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(digestInput));
    const snapshotRevision = `charter-${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
    return Object.freeze({ snapshotRevision, currentRevisionId, revisions: Object.freeze(revisions) });
  }

  async publishRevision(command: CharterPublishCommand, canCommit: () => Promise<boolean>): Promise<'published' | 'replayed' | 'conflict' | 'denied'> {
    if (!(await canCommit())) return 'denied';
    const prior = await this.db.prepare(`SELECT payload_checksum FROM event_receipts WHERE event_id = ? AND handler_id = 'community_charter_revision_publish'`)
      .bind(command.commandKey).first<{ payload_checksum: string }>();
    if (prior) return prior.payload_checksum === command.requestDigest ? 'replayed' : 'conflict';
    const actor = command.actorRef;
    const activeEditor = `EXISTS (
      SELECT 1 FROM community_roster_members m
      WHERE m.person_ref = ? AND m.identity_status = 'confirmed' AND m.membership_status = 'active'
        AND m.role_status = 'confirmed' AND m.role_value IN ('MAD DAD', 'President')
    )`;
    const gate = `EXISTS (SELECT 1 FROM community_recovery_gate WHERE gate_id = 'primary' AND state = 'open')`;
    const normalizedSections = JSON.stringify(command.sections);
    const canonicalContent = JSON.stringify([command.title, command.summary, command.sections]);
    const digestBuffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalContent));
    const contentDigest = [...new Uint8Array(digestBuffer)].map(byte => byte.toString(16).padStart(2, '0')).join('');
    const freshKey = `NOT EXISTS (SELECT 1 FROM event_receipts WHERE event_id = ? AND handler_id = 'community_charter_revision_publish')`;
    const noRevisionConflict = `NOT EXISTS (SELECT 1 FROM community_charter_revisions WHERE revision_id = ? OR version_label = ?)`;
    const auditExists = await this.db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'community_admin_audit'").first<{ ok: number }>();
    const statements = [
      this.db.prepare(`UPDATE community_charter_revisions SET is_current = 0
        WHERE is_current = 1 AND ${gate} AND ${activeEditor} AND ${freshKey} AND ${noRevisionConflict}`)
        .bind(actor, command.commandKey, command.revisionId, command.versionLabel),
      this.db.prepare(`INSERT INTO community_charter_revisions (
          revision_id, version_label, revision_order, effective_at, published_at, source_ref,
          title_json, summary_json, sections_json, content_digest, is_current
        ) SELECT ?, ?, COALESCE((SELECT MAX(revision_order) + 1 FROM community_charter_revisions), 1), ?, ?, ?, ?, ?, ?, ?, 1
        WHERE ${gate} AND ${activeEditor} AND ${freshKey} AND ${noRevisionConflict}`)
        .bind(command.revisionId, command.versionLabel, command.effectiveAt, command.publishedAt, command.sourceRef,
          JSON.stringify(command.title), JSON.stringify(command.summary), normalizedSections, contentDigest,
          actor, command.commandKey, command.revisionId, command.versionLabel),
      this.db.prepare(`INSERT OR IGNORE INTO event_receipts (event_id, handler_id, payload_checksum, completed_at)
        SELECT ?, 'community_charter_revision_publish', ?, ?
        WHERE ${gate} AND ${activeEditor} AND EXISTS (
          SELECT 1 FROM community_charter_revisions WHERE revision_id = ? AND content_digest = ?
        )`)
        .bind(command.commandKey, command.requestDigest, command.publishedAt, actor, command.revisionId, contentDigest),
    ];
    if (auditExists?.ok === 1) {
      statements.push(this.db.prepare(`INSERT INTO community_admin_audit (
        audit_id, category, target_key, action, actor_ref, previous_state, next_state, reason, recorded_at
      ) SELECT ?, 'automation_control', ?, 'charter_revision_published', ?, NULL, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM event_receipts WHERE event_id = ? AND handler_id = 'community_charter_revision_publish' AND payload_checksum = ?)
          AND (SELECT changes() = 1)`)
        .bind(`charter-audit-${command.revisionId}`, command.revisionId, actor, contentDigest, command.versionLabel, Date.parse(command.publishedAt), command.commandKey, command.requestDigest));
    }
    await this.db.batch(statements);
    const receipt = await this.db.prepare(`SELECT payload_checksum FROM event_receipts WHERE event_id = ? AND handler_id = 'community_charter_revision_publish'`)
      .bind(command.commandKey).first<{ payload_checksum: string }>();
    const target = await this.db.prepare(`SELECT content_digest FROM community_charter_revisions WHERE revision_id = ? AND version_label = ?`)
      .bind(command.revisionId, command.versionLabel).first<{ content_digest: string }>();
    if (receipt?.payload_checksum === command.requestDigest && target?.content_digest === contentDigest) return 'published';
    if (receipt || target) return 'conflict';
    if (!(await this.isActiveEditorAndOpenGate(actor))) return 'denied';
    return 'conflict';
  }

  private async isActiveEditorAndOpenGate(actorRef: string): Promise<boolean> {
    const row = await this.db.prepare(`SELECT 1 AS ok
      WHERE EXISTS (SELECT 1 FROM community_recovery_gate WHERE gate_id = 'primary' AND state = 'open')
        AND EXISTS (SELECT 1 FROM community_roster_members WHERE person_ref = ? AND identity_status = 'confirmed'
          AND membership_status = 'active' AND role_status = 'confirmed' AND role_value IN ('MAD DAD', 'President'))`)
      .bind(actorRef).first<{ ok: number }>();
    return row?.ok === 1;
  }
}

export function createCommunityCharterD1Store(db: D1Database): CommunityCharterD1Store {
  return new CommunityCharterD1Store(db);
}
