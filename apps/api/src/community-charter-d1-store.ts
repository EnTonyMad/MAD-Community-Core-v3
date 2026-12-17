import type { CharterRevisionDto } from '../../../packages/contracts/src/community-charter-http.ts';
import type { CommunityCharterRepositoryPort, CommunityCharterSnapshot } from '../../../modules/community/src/community-charter.ts';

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
}

export function createCommunityCharterD1Store(db: D1Database): CommunityCharterD1Store {
  return new CommunityCharterD1Store(db);
}
