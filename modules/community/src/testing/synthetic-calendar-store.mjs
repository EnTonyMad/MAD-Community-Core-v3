import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

/**
 * File-backed test adapter for CommunityLifeCalendarCommandPort. The single
 * insert records the event, its audit metadata and the replay receipt together.
 * The caller supplies the current synchronous Access check for this fixture.
 */
export function openSyntheticCalendarStore(path, { canCommit }) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS synthetic_calendar_creations (
        actor_id TEXT NOT NULL,
        command_id TEXT NOT NULL,
        digest TEXT NOT NULL,
        access_revision TEXT NOT NULL,
        created_at TEXT NOT NULL,
        event_json TEXT NOT NULL,
        PRIMARY KEY (actor_id, command_id)
      );
    `);
  } catch (error) {
    db.close();
    throw error;
  }
  const receipt = db.prepare('SELECT digest, event_json FROM synthetic_calendar_creations WHERE actor_id = ? AND command_id = ?');
  const insert = db.prepare('INSERT INTO synthetic_calendar_creations VALUES (?, ?, ?, ?, ?, ?)');
  const rows = db.prepare('SELECT * FROM synthetic_calendar_creations ORDER BY rowid');

  function decide(command) {
    if (canCommit(command) !== true) return { status: 'denied' };
    const prior = receipt.get(command.actorId, command.commandId);
    if (prior) {
      return prior.digest === command.digest
        ? { status: 'replayed', event: JSON.parse(prior.event_json) }
        : { status: 'conflict' };
    }
    const event = { ...command.event, id: `synthetic-calendar-${randomUUID()}`, revision: 'synthetic-r1', synthetic: true };
    insert.run(command.actorId, command.commandId, command.digest, command.accessRevision, new Date().toISOString(), JSON.stringify(event));
    return { status: 'committed', event };
  }

  return {
    async commit(command) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = decide(command);
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    /** Bind this existing ContentPort to a trusted reader and its audience check. */
    contentFor(baseContent, canReadAudience) {
      return {
        async readSnapshot(areas) {
          const base = await baseContent.readSnapshot(areas);
          if (!areas.includes('calendar')) return base;
          const events = rows.all().map(row => JSON.parse(row.event_json))
            .filter(event => canReadAudience(event.audience) === true);
          const calendar = events.map(event => ({
            key: event.id,
            date: event.time.slice(0, 10),
            title: authoredText(event.title),
            description: authoredText(event.description),
            time: { status: 'confirmed', value: event.time },
          }));
          const revision = createHash('sha256').update(JSON.stringify([base.revision, calendar])).digest('hex');
          return { revision, value: { ...base.value, calendar: [...base.value.calendar, ...calendar] } };
        },
      };
    },
    readAuditForTest() {
      return rows.all().map(row => ({
        kind: 'synthetic-calendar-event-created',
        actorId: row.actor_id,
        commandId: row.command_id,
        accessRevision: row.access_revision,
        createdAt: row.created_at,
        eventId: JSON.parse(row.event_json).id,
      }));
    },
    close() { db.close(); },
  };
}

// Display authored text consistently across UI locales where translations are absent.
const authoredText = value => ({ ru: value, uk: value, en: value });
