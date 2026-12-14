import { DatabaseSync } from 'node:sqlite';

/** Isolated SQLite fixture for the identity owner port. */
export function openSyntheticIdentityState(filename) {
  const db = new DatabaseSync(filename);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS synthetic_identity_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        generation INTEGER NOT NULL,
        snapshot TEXT NOT NULL
      );
    `);
    const select = db.prepare('SELECT generation, snapshot FROM synthetic_identity_state WHERE id = 1');
    const current = db.prepare('SELECT generation FROM synthetic_identity_state WHERE id = 1');
    const insert = db.prepare('INSERT OR IGNORE INTO synthetic_identity_state VALUES (1, 1, ?)');
    const update = db.prepare('UPDATE synthetic_identity_state SET generation = generation + 1, snapshot = ? WHERE id = 1 AND generation = ?');
    return Object.freeze({
      loadOrInitialize(initial) {
        insert.run(JSON.stringify(initial));
        const { generation, snapshot } = select.get();
        return { generation, state: JSON.parse(snapshot) };
      },
      isCurrent(generation) { return current.get()?.generation === generation; },
      commit(generation, state) {
        const result = update.run(JSON.stringify(state), generation);
        return result.changes === 1 ? generation + 1 : null;
      },
      close() { db.close(); },
    });
  } catch (error) {
    db.close();
    throw error;
  }
}
