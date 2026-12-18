import type {
  AssemblyReplyDto,
  AssemblyThreadDto,
  AssemblyThreadStatusDto,
  CommunityAssemblyCreateReplyResponseDto,
  CommunityAssemblyCreateThreadResponseDto,
  CommunityAssemblyListResponseDto,
  CommunityAssemblyStatusResponseDto,
} from '../../../packages/contracts/src/community-assembly-http.js';

/** F19 MAD Assembly application boundary: proposals and discussions strictly without voting or Charter overrides. */
export type CommunityAssemblyContext = Readonly<{ principalId: string; sessionId: string }>;

export type CommunityAssemblyAccessDecision =
  | Readonly<{ allowed: true; accessRevision: string; canPropose: boolean; canReply: boolean; canArchive: boolean }>
  | Readonly<{ allowed: false }>;

export interface CommunityAssemblyAccessPort {
  authorizeAssembly(context: CommunityAssemblyContext): Promise<CommunityAssemblyAccessDecision>;
}

export type CommunityAssemblySnapshot = Readonly<{
  snapshotRevision: string;
  threads: readonly AssemblyThreadDto[];
}>;

export interface CommunityAssemblyRepositoryPort {
  readThreads(): Promise<CommunityAssemblySnapshot>;
  createThread(
    command: Readonly<{ commandKey: string; requestDigest: string; actorRef: string; title: string; summary: string; createdAt: string }>,
    canCommit: () => Promise<boolean>,
  ): Promise<Readonly<{ status: 'created' | 'replayed'; thread: AssemblyThreadDto }> | Readonly<{ status: 'conflict' | 'denied' }>>;
  createReply(
    command: Readonly<{ commandKey: string; requestDigest: string; actorRef: string; threadId: string; body: string; createdAt: string }>,
    canCommit: () => Promise<boolean>,
  ): Promise<Readonly<{ status: 'created' | 'replayed'; reply: AssemblyReplyDto }> | Readonly<{ status: 'not-found' | 'archived' | 'conflict' | 'denied' }>>;
  updateThreadStatus(
    command: Readonly<{ threadId: string; status: AssemblyThreadStatusDto; expectedRevision: number; updatedAt: string; actorRef?: string }>,
    canCommit: () => Promise<boolean>,
  ): Promise<Readonly<{ status: 'updated'; revision: number }> | Readonly<{ status: 'not-found' | 'conflict' | 'denied' }>>;
}

export type CommunityAssemblyListResult =
  | Readonly<{ status: 'ok'; value: CommunityAssemblyListResponseDto; cachePolicy: 'private-no-store' }>
  | Readonly<{ status: 'restricted' | 'unavailable'; cachePolicy: 'private-no-store' }>;

export type CommunityAssemblyCreateThreadResult =
  | Readonly<{ status: 'ok'; value: CommunityAssemblyCreateThreadResponseDto; cachePolicy: 'private-no-store' }>
  | Readonly<{ status: 'invalid' | 'restricted' | 'conflict' | 'unavailable'; cachePolicy: 'private-no-store' }>;

export type CommunityAssemblyCreateReplyResult =
  | Readonly<{ status: 'ok'; value: CommunityAssemblyCreateReplyResponseDto; cachePolicy: 'private-no-store' }>
  | Readonly<{ status: 'invalid' | 'restricted' | 'not-found' | 'conflict' | 'unavailable'; cachePolicy: 'private-no-store' }>;

export type CommunityAssemblyStatusResult =
  | Readonly<{ status: 'ok'; value: CommunityAssemblyStatusResponseDto; cachePolicy: 'private-no-store' }>
  | Readonly<{ status: 'invalid' | 'restricted' | 'not-found' | 'conflict' | 'unavailable'; cachePolicy: 'private-no-store' }>;

export const ASSEMBLY_MODERATOR_ROLES: ReadonlySet<string> = new Set([
  'MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden',
]);

function validText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}

function isReply(value: unknown): value is AssemblyReplyDto {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return Object.keys(row).length === 3
    && typeof row.replyId === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/i.test(row.replyId)
    && validText(row.body, 2000) !== null
    && typeof row.createdAt === 'string' && Number.isFinite(Date.parse(row.createdAt));
}

function isThread(value: unknown): value is AssemblyThreadDto {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return Object.keys(row).length === 8
    && typeof row.threadId === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/i.test(row.threadId)
    && validText(row.title, 160) !== null
    && validText(row.summary, 2000) !== null
    && (row.status === 'open' || row.status === 'archived')
    && typeof row.createdAt === 'string' && Number.isFinite(Date.parse(row.createdAt))
    && typeof row.updatedAt === 'string' && Number.isFinite(Date.parse(row.updatedAt))
    && Number.isSafeInteger(row.revision) && Number(row.revision) >= 1
    && Array.isArray(row.replies) && row.replies.every(isReply);
}

/** Strict runtime validator shared by tests and the web client. */
export function isCommunityAssemblyListResponse(value: unknown): value is CommunityAssemblyListResponseDto {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const body = value as Record<string, unknown>;
  if (Object.keys(body).length !== 3) return false;
  if (body.status !== 'ready' && body.status !== 'empty') return false;
  if (!Array.isArray(body.threads) || !body.threads.every(isThread)) return false;
  if (body.status === 'ready' && body.threads.length === 0) return false;
  if (body.status === 'empty' && body.threads.length > 0) return false;
  if (!body.permissions || typeof body.permissions !== 'object' || Array.isArray(body.permissions)) return false;
  const perms = body.permissions as Record<string, unknown>;
  return Object.keys(perms).length === 3
    && typeof perms.canPropose === 'boolean'
    && typeof perms.canReply === 'boolean'
    && typeof perms.canArchive === 'boolean';
}

async function sha256Hex(parts: readonly unknown[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export class CommunityAssemblyApplication {
  private readonly access: CommunityAssemblyAccessPort;
  private readonly repository: CommunityAssemblyRepositoryPort;
  private readonly now: () => number;

  constructor(access: CommunityAssemblyAccessPort, repository: CommunityAssemblyRepositoryPort, now: () => number = Date.now) {
    if (!access?.authorizeAssembly || !repository?.readThreads || !repository?.createThread || !repository?.createReply || !repository?.updateThreadStatus) {
      throw new TypeError('Community Assembly requires trusted Access and repository ports');
    }
    this.access = access;
    this.repository = repository;
    this.now = now;
  }

  async list(context: CommunityAssemblyContext): Promise<CommunityAssemblyListResult> {
    const before = await this.authorize(context);
    if (!before) return { status: 'restricted', cachePolicy: 'private-no-store' };
    try {
      const snapshot = await this.repository.readThreads();
      if (!snapshot.snapshotRevision || !snapshot.threads.every(isThread)) {
        return { status: 'unavailable', cachePolicy: 'private-no-store' };
      }
      const latest = await this.repository.readThreads();
      const after = await this.authorize(context);
      if (!after || after.accessRevision !== before.accessRevision
        || after.canPropose !== before.canPropose || after.canReply !== before.canReply || after.canArchive !== before.canArchive
        || latest.snapshotRevision !== snapshot.snapshotRevision) {
        return { status: 'restricted', cachePolicy: 'private-no-store' };
      }
      return {
        status: 'ok',
        cachePolicy: 'private-no-store',
        value: Object.freeze({
          status: snapshot.threads.length > 0 ? 'ready' : 'empty',
          threads: Object.freeze([...snapshot.threads]),
          permissions: Object.freeze({ canPropose: after.canPropose, canReply: after.canReply, canArchive: after.canArchive }),
        }),
      };
    } catch {
      return { status: 'unavailable', cachePolicy: 'private-no-store' };
    }
  }

  async createThread(context: CommunityAssemblyContext, commandId: string, raw: unknown): Promise<CommunityAssemblyCreateThreadResult> {
    const cleanId = validText(commandId, 120);
    if (!cleanId || !/^[A-Za-z0-9._:-]+$/.test(cleanId) || !raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }
    const payload = raw as Record<string, unknown>;
    if (Object.keys(payload).length !== 2 || !('title' in payload) || !('summary' in payload)) {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }
    const title = validText(payload.title, 160);
    const summary = validText(payload.summary, 2000);
    if (!title || !summary) return { status: 'invalid', cachePolicy: 'private-no-store' };

    const before = await this.authorize(context);
    if (!before || !before.canPropose) return { status: 'restricted', cachePolicy: 'private-no-store' };
    try {
      const requestDigest = await sha256Hex(['thread', title, summary]);
      const createdAt = new Date(this.now()).toISOString();
      const committed = await this.repository.createThread({
        commandKey: `${context.principalId}:${cleanId}`,
        requestDigest,
        actorRef: context.principalId,
        title,
        summary,
        createdAt,
      }, async () => {
        const current = await this.authorize(context);
        return Boolean(current && current.canPropose && current.accessRevision === before.accessRevision);
      });
      if (committed.status === 'denied') return { status: 'restricted', cachePolicy: 'private-no-store' };
      if (committed.status === 'conflict') return { status: 'conflict', cachePolicy: 'private-no-store' };
      if (committed.status === 'created' || committed.status === 'replayed') {
        return { status: 'ok', value: Object.freeze({ status: committed.status, thread: committed.thread }), cachePolicy: 'private-no-store' };
      }
      return { status: 'unavailable', cachePolicy: 'private-no-store' };
    } catch {
      return { status: 'unavailable', cachePolicy: 'private-no-store' };
    }
  }

  async createReply(context: CommunityAssemblyContext, threadId: string, commandId: string, raw: unknown): Promise<CommunityAssemblyCreateReplyResult> {
    const cleanId = validText(commandId, 120);
    if (!cleanId || !/^[A-Za-z0-9._:-]+$/.test(cleanId)
      || typeof threadId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/i.test(threadId)
      || !raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }
    const payload = raw as Record<string, unknown>;
    if (Object.keys(payload).length !== 1 || !('body' in payload)) {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }
    const body = validText(payload.body, 2000);
    if (!body) return { status: 'invalid', cachePolicy: 'private-no-store' };

    const before = await this.authorize(context);
    if (!before || !before.canReply) return { status: 'restricted', cachePolicy: 'private-no-store' };
    try {
      const requestDigest = await sha256Hex(['reply', threadId, body]);
      const createdAt = new Date(this.now()).toISOString();
      const committed = await this.repository.createReply({
        commandKey: `${context.principalId}:${cleanId}`,
        requestDigest,
        actorRef: context.principalId,
        threadId,
        body,
        createdAt,
      }, async () => {
        const current = await this.authorize(context);
        return Boolean(current && current.canReply && current.accessRevision === before.accessRevision);
      });
      if (committed.status === 'denied') return { status: 'restricted', cachePolicy: 'private-no-store' };
      if (committed.status === 'not-found') return { status: 'not-found', cachePolicy: 'private-no-store' };
      if (committed.status === 'conflict' || committed.status === 'archived') return { status: 'conflict', cachePolicy: 'private-no-store' };
      if (committed.status === 'created' || committed.status === 'replayed') {
        return { status: 'ok', value: Object.freeze({ status: committed.status, threadId, reply: committed.reply }), cachePolicy: 'private-no-store' };
      }
      return { status: 'unavailable', cachePolicy: 'private-no-store' };
    } catch {
      return { status: 'unavailable', cachePolicy: 'private-no-store' };
    }
  }

  async updateStatus(context: CommunityAssemblyContext, threadId: string, raw: unknown): Promise<CommunityAssemblyStatusResult> {
    if (typeof threadId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/i.test(threadId)
      || !raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }
    const payload = raw as Record<string, unknown>;
    if (Object.keys(payload).length !== 2 || !('status' in payload) || !('expectedRevision' in payload)) {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }
    if (payload.status !== 'open' && payload.status !== 'archived') return { status: 'invalid', cachePolicy: 'private-no-store' };
    if (!Number.isSafeInteger(payload.expectedRevision) || Number(payload.expectedRevision) < 1) {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }

    const before = await this.authorize(context);
    if (!before || !before.canArchive) return { status: 'restricted', cachePolicy: 'private-no-store' };
    try {
      const targetStatus = payload.status as AssemblyThreadStatusDto;
      const updated = await this.repository.updateThreadStatus({
        threadId,
        status: targetStatus,
        expectedRevision: Number(payload.expectedRevision),
        updatedAt: new Date(this.now()).toISOString(),
        actorRef: context.principalId,
      }, async () => {
        const current = await this.authorize(context);
        return Boolean(current && current.canArchive && current.accessRevision === before.accessRevision);
      });
      if (updated.status === 'denied') return { status: 'restricted', cachePolicy: 'private-no-store' };
      if (updated.status === 'not-found') return { status: 'not-found', cachePolicy: 'private-no-store' };
      if (updated.status === 'conflict') return { status: 'conflict', cachePolicy: 'private-no-store' };
      if (updated.status === 'updated') {
        return {
          status: 'ok',
          value: Object.freeze({ status: 'updated', threadId, threadStatus: targetStatus, revision: updated.revision }),
          cachePolicy: 'private-no-store',
        };
      }
      return { status: 'unavailable', cachePolicy: 'private-no-store' };
    } catch {
      return { status: 'unavailable', cachePolicy: 'private-no-store' };
    }
  }

  private async authorize(context: CommunityAssemblyContext): Promise<Extract<CommunityAssemblyAccessDecision, { allowed: true }> | null> {
    if (!context?.principalId || !context.sessionId) return null;
    try {
      const decision = await this.access.authorizeAssembly(context);
      return decision.allowed && decision.accessRevision ? decision : null;
    } catch {
      return null;
    }
  }
}
