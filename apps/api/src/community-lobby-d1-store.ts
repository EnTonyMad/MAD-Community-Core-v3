import type { CommunityLobbyIntentPort, CommunityLobbyIntentView } from '../../../modules/community/src/community-lobby.ts';

type D1Rows<T> = { success?: unknown; results?: T[] };
type D1Write = { success?: unknown; meta?: { changes?: unknown } };
type IntentRow = { person_ref: string; created_at: number; expires_at: number; withdrawn_at: number | null };

function rowsOf<T>(result: D1Rows<T>): readonly T[] {
  if (result.success !== true || !Array.isArray(result.results)) throw new Error('Lobby D1 read was not confirmed');
  return result.results;
}
function changesOf(result: D1Write): number {
  const changes = result.meta?.changes;
  if (result.success !== true || !Number.isSafeInteger(changes) || (changes as number) < 0 || (changes as number) > 1) {
    throw new Error('Lobby D1 write was not confirmed');
  }
  return changes as number;
}
function project(row: IntentRow | undefined, now: number): CommunityLobbyIntentView {
  if (!row) return { status: 'none' };
  if (!Number.isSafeInteger(row.created_at) || !Number.isSafeInteger(row.expires_at)
    || row.expires_at !== row.created_at + 7_200_000
    || (row.withdrawn_at !== null && (!Number.isSafeInteger(row.withdrawn_at) || row.withdrawn_at < row.created_at))) {
    throw new Error('Stored Lobby intent is invalid');
  }
  const expiresAt = new Date(row.expires_at).toISOString();
  if (row.withdrawn_at !== null) return { status: 'withdrawn', expiresAt };
  return row.expires_at <= now ? { status: 'expired', expiresAt } : { status: 'active', expiresAt };
}

/** The Community-owned D1 row is keyed by canonical person reference, never Steam ID. */
export class CommunityLobbyD1Store implements CommunityLobbyIntentPort {
  private readonly db: D1Database;
  constructor(db: D1Database) {
    if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') throw new TypeError('Lobby store requires the shared D1 binding');
    this.db = db;
  }

  async readOwnIntent(personRef: string, now: number): Promise<CommunityLobbyIntentView> {
    const result = await this.db.prepare(`
      SELECT person_ref, created_at, expires_at, withdrawn_at
      FROM community_lobby_play_intents WHERE person_ref = ?
    `).bind(personRef).all<IntentRow>();
    const rows = rowsOf(result);
    if (rows.length > 1) throw new Error('Lobby has multiple own-intent rows');
    return project(rows[0], now);
  }

  async wantToPlay(personRef: string, now: number, canCommit: () => Promise<boolean>): Promise<CommunityLobbyIntentView | null> {
    if (!Number.isSafeInteger(now) || now < 0) throw new TypeError('Lobby clock is invalid');
    if (await canCommit() !== true) return null;
    const result = await this.db.batch([
      this.db.prepare(`
        INSERT INTO community_lobby_play_intents (person_ref, created_at, expires_at, withdrawn_at)
        SELECT ?, ?, ?, NULL
        WHERE EXISTS (SELECT 1 FROM community_recovery_gate WHERE gate_id = 'primary' AND state = 'open')
          AND EXISTS (
            SELECT 1 FROM community_roster_members m_auth
            WHERE m_auth.person_ref = ?
              AND m_auth.identity_status = 'confirmed'
              AND m_auth.membership_status = 'active'
              AND m_auth.role_status = 'confirmed'
              AND m_auth.role_value IN ('MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden', 'Game Warden', 'Ancient', 'Legend', 'Member', 'MAD Junior')
          )
        ON CONFLICT(person_ref) DO UPDATE SET
          created_at = excluded.created_at,
          expires_at = excluded.expires_at,
          withdrawn_at = NULL
        WHERE community_lobby_play_intents.expires_at <= excluded.created_at
          OR community_lobby_play_intents.withdrawn_at IS NOT NULL
      `).bind(personRef, now, now + 7_200_000, personRef),
      this.db.prepare(`
        SELECT person_ref, created_at, expires_at, withdrawn_at
        FROM community_lobby_play_intents WHERE person_ref = ?
      `).bind(personRef),
    ]);
    if (!Array.isArray(result) || result.length !== 2) throw new Error('Lobby D1 transaction outcome is not confirmed');
    changesOf(result[0] as D1Write);
    const rows = rowsOf(result[1] as D1Rows<IntentRow>);
    if (rows.length === 0) return null;
    if (rows.length !== 1) throw new Error('Lobby intent was not durable after write');
    return project(rows[0], now);
  }

  async withdrawIntent(personRef: string, now: number, canCommit: () => Promise<boolean>): Promise<CommunityLobbyIntentView | null> {
    if (!Number.isSafeInteger(now) || now < 0) throw new TypeError('Lobby clock is invalid');
    if (await canCommit() !== true) return null;
    const result = await this.db.batch([
      this.db.prepare(`
        UPDATE community_lobby_play_intents SET withdrawn_at = ?
        WHERE person_ref = ? AND withdrawn_at IS NULL AND expires_at > ?
          AND EXISTS (SELECT 1 FROM community_recovery_gate WHERE gate_id = 'primary' AND state = 'open')
          AND EXISTS (
            SELECT 1 FROM community_roster_members m_auth
            WHERE m_auth.person_ref = community_lobby_play_intents.person_ref
              AND m_auth.identity_status = 'confirmed'
              AND m_auth.membership_status = 'active'
              AND m_auth.role_status = 'confirmed'
              AND m_auth.role_value IN ('MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden', 'Game Warden', 'Ancient', 'Legend', 'Member', 'MAD Junior')
          )
      `).bind(now, personRef, now),
      this.db.prepare(`
        SELECT person_ref, created_at, expires_at, withdrawn_at
        FROM community_lobby_play_intents WHERE person_ref = ?
      `).bind(personRef),
    ]);
    if (!Array.isArray(result) || result.length !== 2) throw new Error('Lobby D1 withdrawal outcome is not confirmed');
    changesOf(result[0] as D1Write);
    const rows = rowsOf(result[1] as D1Rows<IntentRow>);
    if (rows.length > 1) throw new Error('Lobby has multiple own-intent rows');
    return project(rows[0], now);
  }
}

export function createCommunityLobbyD1Store(db: D1Database): CommunityLobbyD1Store {
  return new CommunityLobbyD1Store(db);
}
