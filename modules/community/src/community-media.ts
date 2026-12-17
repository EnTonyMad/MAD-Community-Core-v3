import type {
  CommunityMediaListResponseDto,
  CommunityMediaModerationResponseDto,
  CommunityMediaSubmitResponseDto,
  MediaCategoryDto,
  MediaItemDto,
  MediaModerationActionDto,
} from '../../../packages/contracts/src/community-media-http.js';

export type CommunityMediaContext = Readonly<{ principalId: string; sessionId: string }>;

export type CommunityMediaAccessDecision =
  | Readonly<{ allowed: true; accessRevision: string; canSubmit: boolean; canModerate: boolean }>
  | Readonly<{ allowed: false }>;

export interface CommunityMediaAccessPort {
  authorizeMedia(context: CommunityMediaContext): Promise<CommunityMediaAccessDecision>;
}

export type MediaCategoryFilter = 'all' | MediaCategoryDto;

export type CommunityMediaSnapshot = Readonly<{
  snapshotRevision: string;
  approved: readonly MediaItemDto[];
  pending: readonly MediaItemDto[];
}>;

export type CommunityMediaSubmitCommand = Readonly<{
  commandKey: string;
  requestDigest: string;
  actorRef: string;
  accessRevision: string;
  category: MediaCategoryDto;
  title: string;
  description: string;
  sourceUrl: string | null;
  submittedAt: string;
}>;

export type CommunityMediaModerationCommand = Readonly<{
  mediaId: string;
  action: MediaModerationActionDto;
  expectedRevision: number;
  reason: string | null;
  actorRef: string;
  accessRevision: string;
  moderatedAt: string;
}>;

export interface CommunityMediaRepositoryPort {
  readMedia(category: MediaCategoryFilter, includePending: boolean): Promise<CommunityMediaSnapshot>;
  submitMedia(
    command: CommunityMediaSubmitCommand,
    canCommit: () => Promise<boolean>,
  ): Promise<Readonly<{ status: 'submitted' | 'replayed'; item: MediaItemDto }> | Readonly<{ status: 'conflict' | 'denied' }>>;
  moderateMedia(
    command: CommunityMediaModerationCommand,
    canCommit: () => Promise<boolean>,
  ): Promise<Readonly<{ status: 'moderated'; revision: number }> | Readonly<{ status: 'not-found' | 'conflict' | 'denied' }>>;
}

export type CommunityMediaListResult =
  | Readonly<{ status: 'ok'; value: CommunityMediaListResponseDto; cachePolicy: 'private-no-store' }>
  | Readonly<{ status: 'invalid-query' | 'restricted' | 'unavailable'; cachePolicy: 'private-no-store' }>;

export type CommunityMediaSubmitResult =
  | Readonly<{ status: 'ok'; value: CommunityMediaSubmitResponseDto; cachePolicy: 'private-no-store' }>
  | Readonly<{ status: 'invalid' | 'restricted' | 'conflict' | 'unavailable'; cachePolicy: 'private-no-store' }>;

export type CommunityMediaModerationResult =
  | Readonly<{ status: 'ok'; value: CommunityMediaModerationResponseDto; cachePolicy: 'private-no-store' }>
  | Readonly<{ status: 'invalid' | 'restricted' | 'not-found' | 'conflict' | 'unavailable'; cachePolicy: 'private-no-store' }>;

/** Organizational roles granted contextual moderation rights per DATA_MODEL.md MAD-01.2.2. */
export const MEDIA_MODERATOR_ROLES: ReadonlySet<string> = new Set([
  'MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden',
]);

/** Explicit HTTPS host allowlist for permitted community media references. */
export const PERMITTED_MEDIA_HOSTS: ReadonlySet<string> = new Set([
  'discord.com',
  'cdn.discordapp.com',
  'media.discordapp.net',
  't.me',
  'youtube.com',
  'www.youtube.com',
  'youtu.be',
  'clips.twitch.tv',
  'www.twitch.tv',
  'steamcommunity.com',
  'steamuserimages-a.akamaihd.net',
  'images.steamusercontent.com',
]);

const VALID_CATEGORIES = new Set<string>(['photo', 'video', 'meme', 'highlight']);
const VALID_SOURCE_KINDS = new Set<string>(['discord', 'telegram', 'member-submission']);
const VALID_ACTIONS = new Set<string>(['approve', 'reject', 'remove']);

function validText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}

/** Validates an optional external media URL against HTTPS-only and permitted community hosts. */
export function validatePermittedMediaUrl(value: unknown): { ok: true; value: string | null } | { ok: false } {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > 500) return { ok: false };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return { ok: false };
    const hostname = parsed.hostname.toLowerCase();
    if (!PERMITTED_MEDIA_HOSTS.has(hostname)) return { ok: false };
    return { ok: true, value: parsed.toString() };
  } catch {
    return { ok: false };
  }
}

function isMediaItem(value: unknown, expectedStatus?: 'approved' | 'pending'): value is MediaItemDto {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const keys = Object.keys(item);
  if (keys.length !== 9) return false;
  if (typeof item.mediaId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/i.test(item.mediaId)) return false;
  if (typeof item.category !== 'string' || !VALID_CATEGORIES.has(item.category)) return false;
  if (!validText(item.title, 160) || !validText(item.description, 1000)) return false;
  if (typeof item.sourceKind !== 'string' || !VALID_SOURCE_KINDS.has(item.sourceKind)) return false;
  if (item.sourceUrl !== null) {
    const checked = validatePermittedMediaUrl(item.sourceUrl);
    if (!checked.ok || checked.value === null) return false;
  }
  if (typeof item.submittedAt !== 'string' || !Number.isFinite(Date.parse(item.submittedAt))) return false;
  if (!Number.isSafeInteger(item.revision) || Number(item.revision) < 1) return false;
  if (item.moderationStatus !== 'approved' && item.moderationStatus !== 'pending') return false;
  if (expectedStatus && item.moderationStatus !== expectedStatus) return false;
  return true;
}

/** Strict runtime validator shared by HTTP boundary tests and the web client. */
export function isCommunityMediaListResponse(value: unknown): value is CommunityMediaListResponseDto {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const body = value as Record<string, unknown>;
  const allowed = new Set(['status', 'items', 'moderationQueue', 'permissions']);
  if (Object.keys(body).some(key => !allowed.has(key))) return false;
  if (body.status !== 'ready' && body.status !== 'empty') return false;
  if (!Array.isArray(body.items) || !body.items.every(item => isMediaItem(item, 'approved'))) return false;
  if (body.status === 'ready' && body.items.length === 0) return false;
  if (body.status === 'empty' && body.items.length > 0) return false;
  if (body.moderationQueue !== undefined && (!Array.isArray(body.moderationQueue) || !body.moderationQueue.every(item => isMediaItem(item, 'pending')))) return false;
  if (!body.permissions || typeof body.permissions !== 'object' || Array.isArray(body.permissions)) return false;
  const permissions = body.permissions as Record<string, unknown>;
  if (Object.keys(permissions).length !== 2 || typeof permissions.canSubmit !== 'boolean' || typeof permissions.canModerate !== 'boolean') return false;
  if (!permissions.canModerate && body.moderationQueue !== undefined) return false;
  return true;
}

async function sha256Hex(parts: readonly unknown[]): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export class CommunityMediaApplication {
  private readonly access: CommunityMediaAccessPort;
  private readonly repository: CommunityMediaRepositoryPort;
  private readonly now: () => number;

  constructor(
    access: CommunityMediaAccessPort,
    repository: CommunityMediaRepositoryPort,
    now: () => number = Date.now,
  ) {
    if (!access?.authorizeMedia || !repository?.readMedia || !repository?.submitMedia || !repository?.moderateMedia) {
      throw new TypeError('Community Media requires trusted Access and repository ports');
    }
    this.access = access;
    this.repository = repository;
    this.now = now;
  }

  async list(context: CommunityMediaContext, category: string = 'all'): Promise<CommunityMediaListResult> {
    if (category !== 'all' && !VALID_CATEGORIES.has(category)) {
      return { status: 'invalid-query', cachePolicy: 'private-no-store' };
    }
    const before = await this.authorize(context);
    if (!before) return { status: 'restricted', cachePolicy: 'private-no-store' };
    try {
      const filter = category as MediaCategoryFilter;
      const snapshot = await this.repository.readMedia(filter, before.canModerate);
      if (!snapshot.snapshotRevision || !snapshot.approved.every(item => isMediaItem(item, 'approved'))) {
        return { status: 'unavailable', cachePolicy: 'private-no-store' };
      }
      if (before.canModerate && !snapshot.pending.every(item => isMediaItem(item, 'pending'))) {
        return { status: 'unavailable', cachePolicy: 'private-no-store' };
      }
      const latest = await this.repository.readMedia(filter, before.canModerate);
      const after = await this.authorize(context);
      if (!after || after.accessRevision !== before.accessRevision
        || after.canSubmit !== before.canSubmit || after.canModerate !== before.canModerate
        || latest.snapshotRevision !== snapshot.snapshotRevision) {
        return { status: 'restricted', cachePolicy: 'private-no-store' };
      }
      const permissions = Object.freeze({ canSubmit: after.canSubmit, canModerate: after.canModerate });
      const value: CommunityMediaListResponseDto = Object.freeze({
        status: snapshot.approved.length > 0 ? 'ready' : 'empty',
        items: Object.freeze([...snapshot.approved]),
        ...(after.canModerate ? { moderationQueue: Object.freeze([...snapshot.pending]) } : {}),
        permissions,
      });
      return { status: 'ok', value, cachePolicy: 'private-no-store' };
    } catch {
      return { status: 'unavailable', cachePolicy: 'private-no-store' };
    }
  }

  async submit(context: CommunityMediaContext, commandId: string, raw: unknown): Promise<CommunityMediaSubmitResult> {
    const cleanCommandId = validText(commandId, 120);
    if (!cleanCommandId || !/^[A-Za-z0-9._:-]+$/.test(cleanCommandId) || !raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }
    const payload = raw as Record<string, unknown>;
    const allowedKeys = new Set(['category', 'title', 'description', 'sourceUrl']);
    if (Object.keys(payload).some(key => !allowedKeys.has(key))) {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }
    if (typeof payload.category !== 'string' || !VALID_CATEGORIES.has(payload.category)) {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }
    const title = validText(payload.title, 160);
    const description = validText(payload.description, 1000);
    const urlResult = validatePermittedMediaUrl(payload.sourceUrl);
    if (!title || !description || !urlResult.ok) {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }

    const before = await this.authorize(context);
    if (!before || !before.canSubmit) return { status: 'restricted', cachePolicy: 'private-no-store' };
    try {
      const category = payload.category as MediaCategoryDto;
      const requestDigest = await sha256Hex([category, title, description, urlResult.value]);
      const submittedAt = new Date(this.now()).toISOString();
      const commandKey = `${context.principalId}:${cleanCommandId}`;
      const committed = await this.repository.submitMedia({
        commandKey,
        requestDigest,
        actorRef: context.principalId,
        accessRevision: before.accessRevision,
        category,
        title,
        description,
        sourceUrl: urlResult.value,
        submittedAt,
      }, async () => {
        const current = await this.authorize(context);
        return Boolean(current && current.canSubmit && current.accessRevision === before.accessRevision);
      });
      if (committed.status === 'denied') return { status: 'restricted', cachePolicy: 'private-no-store' };
      if (committed.status === 'conflict') return { status: 'conflict', cachePolicy: 'private-no-store' };
      if (committed.status === 'submitted' || committed.status === 'replayed') {
        return { status: 'ok', value: Object.freeze({ status: committed.status, item: committed.item }), cachePolicy: 'private-no-store' };
      }
      return { status: 'unavailable', cachePolicy: 'private-no-store' };
    } catch {
      return { status: 'unavailable', cachePolicy: 'private-no-store' };
    }
  }

  async moderate(context: CommunityMediaContext, mediaId: string, raw: unknown): Promise<CommunityMediaModerationResult> {
    if (typeof mediaId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/i.test(mediaId) || !raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }
    const payload = raw as Record<string, unknown>;
    const allowedKeys = new Set(['action', 'expectedRevision', 'reason']);
    if (Object.keys(payload).some(key => !allowedKeys.has(key))) {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }
    if (typeof payload.action !== 'string' || !VALID_ACTIONS.has(payload.action)) {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }
    if (!Number.isSafeInteger(payload.expectedRevision) || Number(payload.expectedRevision) < 1) {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }
    let reason: string | null = null;
    if (payload.reason !== undefined && payload.reason !== null) {
      if (typeof payload.reason !== 'string') return { status: 'invalid', cachePolicy: 'private-no-store' };
      const trimmed = payload.reason.trim();
      if (trimmed.length > 300) return { status: 'invalid', cachePolicy: 'private-no-store' };
      reason = trimmed.length > 0 ? trimmed : null;
    }

    const before = await this.authorize(context);
    if (!before || !before.canModerate) return { status: 'restricted', cachePolicy: 'private-no-store' };
    try {
      const action = payload.action as MediaModerationActionDto;
      const result = await this.repository.moderateMedia({
        mediaId,
        action,
        expectedRevision: Number(payload.expectedRevision),
        reason,
        actorRef: context.principalId,
        accessRevision: before.accessRevision,
        moderatedAt: new Date(this.now()).toISOString(),
      }, async () => {
        const current = await this.authorize(context);
        return Boolean(current && current.canModerate && current.accessRevision === before.accessRevision);
      });
      if (result.status === 'denied') return { status: 'restricted', cachePolicy: 'private-no-store' };
      if (result.status === 'not-found') return { status: 'not-found', cachePolicy: 'private-no-store' };
      if (result.status === 'conflict') return { status: 'conflict', cachePolicy: 'private-no-store' };
      if (result.status === 'moderated') {
        return {
          status: 'ok',
          value: Object.freeze({ status: 'moderated', mediaId, action, revision: result.revision }),
          cachePolicy: 'private-no-store',
        };
      }
      return { status: 'unavailable', cachePolicy: 'private-no-store' };
    } catch {
      return { status: 'unavailable', cachePolicy: 'private-no-store' };
    }
  }

  private async authorize(context: CommunityMediaContext): Promise<Extract<CommunityMediaAccessDecision, { allowed: true }> | null> {
    if (!context?.principalId || !context.sessionId) return null;
    try {
      const decision = await this.access.authorizeMedia(context);
      return decision.allowed && decision.accessRevision ? decision : null;
    } catch {
      return null;
    }
  }
}
