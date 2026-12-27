import type {
  CommunityLifeCalendarCommand,
  CommunityLifeCalendarCommandPort,
  CommunityLifeCalendarCommitResult,
  CommunityLifeCalendarEvent,
  CommunityLifeCalendarUpdateCommand,
  CommunityLifeCalendarUpdateCommitResult,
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
  return typeof row.id === 'string' && /^(?:calendar|synthetic)-[a-z0-9-]{1,80}$/.test(row.id)
    && typeof row.revision === 'string' && /^(?:synthetic-)?r[1-9][0-9]*$/.test(row.revision)
    && (row.synthetic === undefined || typeof row.synthetic === 'boolean')
    && typeof row.title === 'string' && row.title.length > 0 && row.title.length <= 160
    && typeof row.description === 'string' && row.description.length > 0 && row.description.length <= 1000
    && typeof row.audience === 'string' && row.audience.length > 0 && row.audience.length <= 120
    && typeof row.time === 'string' && Number.isFinite(Date.parse(row.time));
}

function eventVersion(event: CommunityLifeCalendarEvent): number {
  const match = /^(?:synthetic-)?r([1-9][0-9]*)$/.exec(event.revision);
  if (!match) throw new Error('Stored calendar revision is invalid');
  const value = Number(match[1]);
  if (!Number.isSafeInteger(value)) throw new Error('Stored calendar revision is invalid');
  return value;
}

function eventSnapshotMatches(event: CommunityLifeCalendarEvent, expected: CommunityLifeCalendarUpdateCommand['expected']): boolean {
  return event.revision === expected.revision && event.title === expected.title && event.time === expected.time && event.description === expected.description;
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
    this.createId = options.createId ?? (() => `calendar-${crypto.randomUUID()}`);
  }

  async commit(command: CommunityLifeCalendarCommand): Promise<CommunityLifeCalendarCommitResult> {
    if (await this.canCommit(command) !== true) return { status: 'denied' };
    const eventId = this.createId();
    const synthetic = eventId.startsWith('synthetic-');
    const event: CommunityLifeCalendarEvent = {
      ...command.event, id: eventId, revision: synthetic ? 'synthetic-r1' : 'r1', ...(synthetic ? { synthetic: true } : {}),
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

  private async rowsForEvent(eventId: string): Promise<readonly StoredCreation[]> {
    const result = await this.db.prepare(`
      SELECT actor_id, command_id, digest, access_revision, created_at, event_json
      FROM community_calendar_creations
      WHERE json_extract(event_json, '$.id') = ?
      ORDER BY created_at COLLATE BINARY, actor_id COLLATE BINARY, command_id COLLATE BINARY
    `).bind(eventId).all<StoredCreation>();
    return [...rowsOf(result)].sort((left, right) => eventVersion(eventFrom(left)) - eventVersion(eventFrom(right)));
  }

  private eventHistory(rows: readonly StoredCreation[], eventId: string): { ownerId: string; latest: CommunityLifeCalendarEvent } | null {
    if (rows.length === 0) return null;
    let ownerId = '';
    let latest: CommunityLifeCalendarEvent | null = null;
    for (const row of rows) {
      const event = eventFrom(row);
      if (event.id !== eventId) throw new Error('Stored calendar event reference is inconsistent');
      if (!ownerId) ownerId = row.actor_id;
      if (!ownerId || row.actor_id !== ownerId) throw new Error('Calendar event ownership history is inconsistent');
      if (!latest) {
        if (eventVersion(event) !== 1) throw new Error('Calendar event history has no initial version');
        latest = event;
        continue;
      }
      if (event.audience !== latest.audience || eventVersion(event) !== eventVersion(latest) + 1) {
        throw new Error('Calendar event history is inconsistent');
      }
      latest = event;
    }
    if (!latest) throw new Error('Calendar event history is empty');
    return { ownerId, latest };
  }

  async readOwnedEvent(actorId: string, eventId: string): Promise<CommunityLifeCalendarEvent | null> {
    const history = this.eventHistory(await this.rowsForEvent(eventId), eventId);
    return history?.ownerId === actorId ? history.latest : null;
  }

  async update(command: CommunityLifeCalendarUpdateCommand): Promise<CommunityLifeCalendarUpdateCommitResult> {
    const accessCommand: CommunityLifeCalendarCommand = {
      commandId: command.commandId,
      digest: command.digest,
      actorId: command.actorId,
      sessionId: command.sessionId,
      accessRevision: command.accessRevision,
      event: command.event,
    };
    if (await this.canCommit(accessCommand) !== true) return { status: 'denied' };

    const priorResult = await this.db.prepare(`
      SELECT actor_id, command_id, digest, access_revision, created_at, event_json
      FROM community_calendar_creations
      WHERE actor_id = ? AND command_id = ?
    `).bind(command.actorId, command.commandId).all<StoredCreation>();
    const priorRows = rowsOf(priorResult);
    if (priorRows.length > 1) throw new Error('Calendar update receipt is not unique');
    if (priorRows[0]) {
      if (priorRows[0].digest !== command.digest) return { status: 'conflict' };
      const replayed = eventFrom(priorRows[0]);
      return replayed.id === command.eventId ? { status: 'replayed', event: replayed } : { status: 'conflict' };
    }

    const historyRows = await this.rowsForEvent(command.eventId);
    const history = this.eventHistory(historyRows, command.eventId);
    if (!history || history.ownerId !== command.actorId) return { status: 'denied' };
    const current = history.latest;
    if (current.audience !== command.event.audience || !eventSnapshotMatches(current, command.expected)) return { status: 'conflict' };
    const version = eventVersion(current);
    if (version >= Number.MAX_SAFE_INTEGER) throw new Error('Calendar event revision is exhausted');
    const event: CommunityLifeCalendarEvent = { ...command.event, id: current.id, revision: `${current.revision.startsWith('synthetic-r') ? 'synthetic-' : ''}r${version + 1}`, ...(current.synthetic === true ? { synthetic: true } : {}) };
    const createdAt = new Date(this.now()).toISOString();
    const results = await this.db.batch([
      this.db.prepare(`
        INSERT OR IGNORE INTO community_calendar_creations
          (actor_id, command_id, digest, access_revision, created_at, event_json)
        SELECT ?, ?, ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM community_calendar_creations current
          WHERE current.actor_id = ?
            AND json_extract(current.event_json, '$.id') = ?
            AND json_extract(current.event_json, '$.revision') = ?
            AND json_extract(current.event_json, '$.title') = ?
            AND json_extract(current.event_json, '$.time') = ?
            AND json_extract(current.event_json, '$.description') = ?
            AND json_extract(current.event_json, '$.audience') = ?
        )
        AND NOT EXISTS (
          SELECT 1 FROM community_calendar_creations newer
          WHERE json_extract(newer.event_json, '$.id') = ?
            AND json_extract(newer.event_json, '$.revision') = ?
        )
      `).bind(
        command.actorId, command.commandId, command.digest, command.accessRevision, createdAt, JSON.stringify(event),
        command.actorId, command.eventId, current.revision, command.expected.title, command.expected.time,
        command.expected.description, current.audience, command.eventId, `${current.revision.startsWith('synthetic-r') ? 'synthetic-' : ''}r${version + 1}`,
      ),
      this.db.prepare(`
        SELECT actor_id, command_id, digest, access_revision, created_at, event_json
        FROM community_calendar_creations
        WHERE actor_id = ? AND command_id = ?
      `).bind(command.actorId, command.commandId),
    ]);
    if (!Array.isArray(results) || results.length !== 2) throw new Error('D1 calendar update batch outcome is not confirmed');
    const changes = confirmedChanges(results[0] as D1WriteResult);
    const receipts = rowsOf(results[1] as D1Rows<StoredCreation>);
    if (receipts.length === 0) return { status: 'conflict' };
    if (receipts.length !== 1 || !receipts[0]) throw new Error('D1 calendar update receipt is not unique');
    const receipt = receipts[0];
    if (receipt.digest !== command.digest) return { status: 'conflict' };
    const saved = eventFrom(receipt);
    return changes === 1
      ? { status: 'committed', event: saved }
      : saved.id === command.eventId ? { status: 'replayed', event: saved } : { status: 'conflict' };
  }

  async readSnapshot(areas: readonly ('chronicle' | 'calendar' | 'assembly')[]): Promise<{ revision: string; value: CommunityLifeSnapshot }> {
    const base = await this.baseContent.readSnapshot(areas);
    if (!areas.includes('calendar')) return base;
    const result = await this.db.prepare(`
      SELECT actor_id, command_id, digest, access_revision, created_at, event_json
      FROM community_calendar_creations
      ORDER BY json_extract(event_json, '$.id') COLLATE BINARY,
        created_at COLLATE BINARY, actor_id COLLATE BINARY, command_id COLLATE BINARY
    `).all<StoredCreation>();
    const latestById = new Map<string, { ownerId: string; event: CommunityLifeCalendarEvent }>();
    const orderedRows = [...rowsOf(result)].sort((left, right) => {
      const idOrder = JSON.parse(left.event_json).id.localeCompare(JSON.parse(right.event_json).id);
      return idOrder || eventVersion(eventFrom(left)) - eventVersion(eventFrom(right));
    });
    for (const row of orderedRows) {
      const event = eventFrom(row);
      const previous = latestById.get(event.id);
      if (previous) {
        const priorVersion = eventVersion(previous.event);
        const currentVersion = eventVersion(event);
        if (previous.ownerId !== row.actor_id || previous.event.audience !== event.audience || currentVersion === priorVersion) {
          throw new Error('Calendar event history is inconsistent');
        }
        if (currentVersion > priorVersion) latestById.set(event.id, { ownerId: row.actor_id, event });
      } else {
        if (eventVersion(event) !== 1) throw new Error('Calendar event history has no initial version');
        latestById.set(event.id, { ownerId: row.actor_id, event });
      }
    }
    const records: CommunityLifeCalendarRecord[] = [];
    for (const { event } of latestById.values()) {
      if (await this.canReadAudience(event.audience) !== true) continue;
      const date = kyivDate(event.time);
      if (!date) throw new Error('Stored calendar time is invalid');
      records.push({
        key: event.id,
        date,
        title: localized(event.title),
        description: localized(event.description),
        revision: event.revision,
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
