import type { AssemblyReplyDto, AssemblyThreadDto, AssemblyThreadStatusDto } from '../../../packages/contracts/src/community-assembly-http.ts';
import type { CommunityAssemblyRepositoryPort, CommunityAssemblySnapshot } from '../../../modules/community/src/community-assembly.ts';

type D1Rows<T> = { success?: unknown; results?: T[] };
type D1Write = { success?: unknown; meta?: { changes?: unknown } };

type ThreadRow = {
  thread_id: string;
  command_key: string;
  request_digest: string;
  title: string;
  summary: string;
  status: string;
  created_at: string;
  updated_at: string;
  revision: number;
};

type ReplyRow = {
  reply_id: string;
  thread_id: string;
  command_key: string;
  request_digest: string;
  body: string;
  created_at: string;
};

function rowsOf<T>(result: D1Rows<T>): readonly T[] {
  if (result.success !== true || !Array.isArray(result.results)) throw new Error('Assembly D1 read was not confirmed');
  return result.results;
}

function changesOf(result: D1Write): number {
  const changes = result.meta?.changes;
  if (result.success !== true || !Number.isSafeInteger(changes) || (changes as number) < 0 || (changes as number) > 1) {
    throw new Error('Assembly D1 write was not confirmed');
  }
  return changes as number;
}

function projectReply(row: ReplyRow): AssemblyReplyDto {
  return Object.freeze({ replyId: row.reply_id, body: row.body, createdAt: row.created_at });
}

function projectThread(row: ThreadRow, replies: readonly AssemblyReplyDto[]): AssemblyThreadDto {
  return Object.freeze({
    threadId: row.thread_id,
    title: row.title,
    summary: row.summary,
    status: row.status as AssemblyThreadStatusDto,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revision: row.revision,
    replies: Object.freeze([...replies]),
  });
}

/** Community-owned D1 store for F19 MAD Assembly proposals and discussion replies. */
export class CommunityAssemblyD1Store implements CommunityAssemblyRepositoryPort {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
      throw new TypeError('Assembly store requires the shared D1 binding');
    }
    this.db = db;
  }

  async readThreads(): Promise<CommunityAssemblySnapshot> {
    const threadRows = rowsOf(await this.db.prepare(`
      SELECT thread_id, command_key, request_digest, title, summary, status, created_at, updated_at, revision
      FROM community_assembly_threads
      ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, updated_at DESC, thread_id ASC
    `).all<ThreadRow>() as D1Rows<ThreadRow>);

    const replyRows = rowsOf(await this.db.prepare(`
      SELECT reply_id, thread_id, command_key, request_digest, body, created_at
      FROM community_assembly_replies
      ORDER BY created_at ASC, reply_id ASC
    `).all<ReplyRow>() as D1Rows<ReplyRow>);

    const byThread = new Map<string, AssemblyReplyDto[]>();
    for (const row of replyRows) {
      const list = byThread.get(row.thread_id) ?? [];
      list.push(projectReply(row));
      byThread.set(row.thread_id, list);
    }

    const threads = threadRows.map(row => projectThread(row, byThread.get(row.thread_id) ?? []));
    const digestInput = JSON.stringify([
      threadRows.map(t => [t.thread_id, t.status, t.revision, t.updated_at]),
      replyRows.map(r => [r.reply_id, r.thread_id]),
    ]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(digestInput));
    const snapshotRevision = `assembly-${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
    return Object.freeze({ snapshotRevision, threads: Object.freeze(threads) });
  }

  async createThread(
    command: Readonly<{ commandKey: string; requestDigest: string; actorRef: string; title: string; summary: string; createdAt: string }>,
    canCommit: () => Promise<boolean>,
  ): Promise<Readonly<{ status: 'created' | 'replayed'; thread: AssemblyThreadDto }> | Readonly<{ status: 'conflict' | 'denied' }>> {
    if (await canCommit() !== true) return { status: 'denied' };
    const threadId = `assembly-${crypto.randomUUID()}`;
    const results = await this.db.batch([
      this.db.prepare(`
        INSERT OR IGNORE INTO community_assembly_threads (
          thread_id, command_key, request_digest, title, summary, status, created_by, created_at, updated_at, revision
        ) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, 1)
      `).bind(threadId, command.commandKey, command.requestDigest, command.title, command.summary, command.actorRef, command.createdAt, command.createdAt),
      this.db.prepare(`
        SELECT thread_id, command_key, request_digest, title, summary, status, created_at, updated_at, revision
        FROM community_assembly_threads
        WHERE command_key = ?
      `).bind(command.commandKey),
    ]);
    if (!Array.isArray(results) || results.length !== 2) throw new Error('Assembly D1 thread batch outcome is not confirmed');
    const changes = changesOf(results[0] as D1Write);
    const rows = rowsOf(results[1] as D1Rows<ThreadRow>);
    if (rows.length !== 1 || !rows[0]) throw new Error('Assembly thread was not durable after write');
    const stored = rows[0];
    if (stored.request_digest !== command.requestDigest) return { status: 'conflict' };
    return { status: changes === 1 ? 'created' : 'replayed', thread: projectThread(stored, []) };
  }

  async createReply(
    command: Readonly<{ commandKey: string; requestDigest: string; actorRef: string; threadId: string; body: string; createdAt: string }>,
    canCommit: () => Promise<boolean>,
  ): Promise<Readonly<{ status: 'created' | 'replayed'; reply: AssemblyReplyDto }> | Readonly<{ status: 'not-found' | 'archived' | 'conflict' | 'denied' }>> {
    if (await canCommit() !== true) return { status: 'denied' };
    const thread = await this.db.prepare(`
      SELECT thread_id, status FROM community_assembly_threads WHERE thread_id = ? LIMIT 1
    `).bind(command.threadId).first<{ thread_id: string; status: string }>();
    if (!thread) return { status: 'not-found' };
    if (thread.status !== 'open') return { status: 'archived' };

    const replyId = `reply-${crypto.randomUUID()}`;
    const results = await this.db.batch([
      this.db.prepare(`
        INSERT OR IGNORE INTO community_assembly_replies (
          reply_id, thread_id, command_key, request_digest, body, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).bind(replyId, command.threadId, command.commandKey, command.requestDigest, command.body, command.actorRef, command.createdAt),
      this.db.prepare(`
        SELECT reply_id, thread_id, command_key, request_digest, body, created_at
        FROM community_assembly_replies
        WHERE command_key = ?
      `).bind(command.commandKey),
    ]);
    if (!Array.isArray(results) || results.length !== 2) throw new Error('Assembly D1 reply batch outcome is not confirmed');
    const changes = changesOf(results[0] as D1Write);
    const rows = rowsOf(results[1] as D1Rows<ReplyRow>);
    if (rows.length !== 1 || !rows[0]) throw new Error('Assembly reply was not durable after write');
    const stored = rows[0];
    if (stored.request_digest !== command.requestDigest || stored.thread_id !== command.threadId) return { status: 'conflict' };
    if (changes === 1) {
      await this.db.prepare(`
        UPDATE community_assembly_threads SET updated_at = ? WHERE thread_id = ?
      `).bind(command.createdAt, command.threadId).run();
    }
    return { status: changes === 1 ? 'created' : 'replayed', reply: projectReply(stored) };
  }

  async updateThreadStatus(
    command: Readonly<{ threadId: string; status: AssemblyThreadStatusDto; expectedRevision: number; updatedAt: string }>,
    canCommit: () => Promise<boolean>,
  ): Promise<Readonly<{ status: 'updated'; revision: number }> | Readonly<{ status: 'not-found' | 'conflict' | 'denied' }>> {
    if (await canCommit() !== true) return { status: 'denied' };
    const existing = await this.db.prepare(`
      SELECT thread_id, revision FROM community_assembly_threads WHERE thread_id = ? LIMIT 1
    `).bind(command.threadId).first<{ thread_id: string; revision: number }>();
    if (!existing) return { status: 'not-found' };
    if (existing.revision !== command.expectedRevision) return { status: 'conflict' };
    const nextRevision = existing.revision + 1;
    const write = await this.db.prepare(`
      UPDATE community_assembly_threads
      SET status = ?, updated_at = ?, revision = ?
      WHERE thread_id = ? AND revision = ?
    `).bind(command.status, command.updatedAt, nextRevision, command.threadId, command.expectedRevision).run() as D1Write;
    const changes = changesOf(write);
    return changes === 1 ? { status: 'updated', revision: nextRevision } : { status: 'conflict' };
  }
}

export function createCommunityAssemblyD1Store(db: D1Database): CommunityAssemblyD1Store {
  return new CommunityAssemblyD1Store(db);
}
