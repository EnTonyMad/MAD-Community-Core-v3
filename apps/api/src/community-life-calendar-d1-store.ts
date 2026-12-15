import type {
  CommunityLifeCalendarCommand,
  CommunityLifeCalendarCommandPort,
  CommunityLifeCalendarCommitResult,
  CommunityLifeCalendarEvent,
} from '../../../modules/community/src/community-life-calendar-command.ts';
import type {
  CommunityLifeCalendarRecord,
  CommunityLifeContentPort,
  CommunityLifeSnapshot,
} from '../../../modules/community/src/community-life-application.ts';

type D1WriteResult = { success?: unknown; meta?: { changes?: unknown } };
type D1Rows<T> = { success?: unknown; results?: T[] };
type StoredCreation = {
  actor_id: string;
  command_id: string;
  digest: string;
  access_revision: string;
  created_at: string;
  event_json: string;
};

export type CommunityLifeCalendarD1StoreOptions = Readonly<{
  db: D1Database;
  baseContent: CommunityLifeContentPort;
  /** Recheck current server Access immediately before the atomic D1 write. */
  canCommit(command: CommunityLifeCalendarCommand): Promise<boolean>;
  /** Apply the same server-owned audience policy used by the existing calendar reader. */
  canReadAudience(audience: string): boolean | Promise<boolean>;
  now?: () => number;
  createId?: () => string;
}>;

const DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
});

function kyivDate(instant: string): string | null {
  const parsed = new Date(instant);
  if (!Number.isFinite(parsed.getTime())) return null;
  const parts = Object.fromEntries(DATE_FORMATTER.formatToParts(parsed).map(part => [part.type, part.value]));
  return parts.year && parts.month && parts.day ? `${parts.year}-${parts.month}-${parts.day}` : null;
}

function isEvent(value: unknown): value is CommunityLifeCalendarEvent {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<CommunityLifeCalendarEvent>;
  return typeof row.id === 'string' && /^synthetic-[a-z0-9-]{1,80}$/.test(row.id)
    && typeof row.revision === 'string' && row.revision.length > 0 && row.synthetic === true
    && typeof row.title === 'string' && row.title.length > 0 && row.title.length <= 160
    && typeof row.description === 'string' && row.description.length > 0 && row.description.length <= 1000
    && typeof row.audience === 'string' && row.audience.length > 0 && row.audience.length <= 120
    && typeof row.time === 'string' && Number.isFinite(Date.parse(row.time));
}

function eventFrom(row: StoredCreation): CommunityLifeCalendarEvent {
  let parsed: unknown;
  try { parsed = JSON.parse(row.event_json); } catch { throw new Error('Stored calendar event is invalid'); }
  if (!isEvent(parsed)) throw new Error('Stored calendar event is invalid');
  return parsed;
}

function localized(value: string) {
  return { ru: value, uk: value, en: value };
}

function confirmedChanges(result: D1WriteResult): number {
  const changes = result.meta?.changes;
  if (result.success !== true || !Number.isSafeInteger(changes) || (changes as number) < 0 || (changes as number) > 1) {
    throw new Error('D1 calendar write outcome is not confirmed');
  }
  return changes as number;
}

function rowsOf<T>(result: D1Rows<T>): readonly T[] {
  if (result.success !== true || !Array.isArray(result.results)) throw new Error('D1 calendar read outcome is not confirmed');
  return result.results;
}

/** Implements the existing command and content ports over the same immutable D1 ledger. */
export class CommunityLifeCalendarD1Store implements CommunityLifeCalendarCommandPort, CommunityLifeContentPort {
  private readonly db: D1Database;
  private readonly baseContent: CommunityLifeContentPort;
  private readonly canCommit: CommunityLifeCalendarD1StoreOptions['canCommit'];
  private readonly canReadAudience: CommunityLifeCalendarD1StoreOptions['canReadAudience'];
  private readonly now: () => number;
  private readonly createId: () => string;

  constructor(options: CommunityLifeCalendarD1StoreOptions) {
    if (!options?.db || typeof options.db.prepare !== 'function' || typeof options.db.batch !== 'function'
      || !options.baseContent?.readSnapshot || typeof options.canCommit !== 'function'
      || typeof options.canReadAudience !== 'function') {
      throw new TypeError('D1 Community Calendar store requires D1, existing content and trusted Access ports');
    }
    this.db = options.db;
    this.baseContent = options.baseContent;
    this.canCommit = options.canCommit;
    this.canReadAudience = options.canReadAudience;
    this.now = options.now ?? Date.now;
    this.createId = options.createId ?? (() => `synthetic-calendar-${crypto.randomUUID()}`);
  }

  async commit(command: CommunityLifeCalendarCommand): Promise<CommunityLifeCalendarCommitResult> {
    if (await this.canCommit(command) !== true) return { status: 'denied' };
    const event: CommunityLifeCalendarEvent = {
      ...command.event,
      id: this.createId(),
      revision: 'synthetic-r1',
      synthetic: true,
    };
    const createdAt = new Date(this.now()).toISOString();
    const results = await this.db.batch([
      this.db.prepare(`
        INSERT OR IGNORE INTO community_calendar_creations
          (actor_id, command_id, digest, access_revision, created_at, event_json)
        VALUES (?, ?, ?, ?, ?, ?)
      `).bind(command.actorId, command.commandId, command.digest, command.accessRevision, createdAt, JSON.stringify(event)),
      this.db.prepare(`
        SELECT actor_id, command_id, digest, access_revision, created_at, event_json
        FROM community_calendar_creations
        WHERE actor_id = ? AND command_id = ?
      `).bind(command.actorId, command.commandId),
    ]);
    if (!Array.isArray(results) || results.length !== 2) throw new Error('D1 calendar batch outcome is not confirmed');
    const changes = confirmedChanges(results[0] as D1WriteResult);
    const rows = rowsOf(results[1] as D1Rows<StoredCreation>);
    if (rows.length !== 1 || !rows[0]) throw new Error('D1 calendar receipt is unavailable after write');
    const stored = rows[0];
    if (stored.digest !== command.digest) return { status: 'conflict' };
    const committedEvent = eventFrom(stored);
    return changes === 1
      ? { status: 'committed', event: committedEvent }
      : { status: 'replayed', event: committedEvent };
  }

  async readSnapshot(areas: readonly ('chronicle' | 'calendar' | 'assembly')[]): Promise<{ revision: string; value: CommunityLifeSnapshot }> {
    const base = await this.baseContent.readSnapshot(areas);
    if (!areas.includes('calendar')) return base;
    const result = await this.db.prepare(`
      SELECT actor_id, command_id, digest, access_revision, created_at, event_json
      FROM community_calendar_creations
      ORDER BY created_at COLLATE BINARY, actor_id COLLATE BINARY, command_id COLLATE BINARY
    `).all<StoredCreation>();
    const records: CommunityLifeCalendarRecord[] = [];
    for (const row of rowsOf(result)) {
      const event = eventFrom(row);
      if (await this.canReadAudience(event.audience) !== true) continue;
      const date = kyivDate(event.time);
      if (!date) throw new Error('Stored calendar time is invalid');
      records.push({
        key: event.id,
        date,
        title: localized(event.title),
        description: localized(event.description),
        time: { status: 'confirmed', value: event.time },
      });
    }
    const calendar = [...base.value.calendar, ...records];
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([base.revision, calendar])));
    const revision = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
    return { revision, value: { ...base.value, calendar } };
  }
}

export function createCommunityLifeCalendarD1Store(options: CommunityLifeCalendarD1StoreOptions): CommunityLifeCalendarD1Store {
  return new CommunityLifeCalendarD1Store(options);
}
