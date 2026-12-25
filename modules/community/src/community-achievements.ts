import type {
  AchievementCategoryDto,
  AchievementDatePrecisionDto,
  AchievementHolderOptionDto,
  AchievementLocaleTextDto,
  AchievementStatusDto,
  CommunityAchievementCreateRequestDto,
  CommunityAchievementDto,
  CommunityAchievementUpdateRequestDto,
  CommunityAchievementsListResponseDto,
} from '../../../packages/contracts/src/community-achievements-http.ts';

export type CommunityAchievementsContext = Readonly<{ principalId: string; sessionId: string }>;

export type CommunityAchievementsAccessDecision =
  | Readonly<{ allowed: true; accessRevision: string; canManage: boolean }>
  | Readonly<{ allowed: false }>;

export interface CommunityAchievementsAccessPort {
  authorizeAchievements(context: CommunityAchievementsContext): Promise<CommunityAchievementsAccessDecision>;
}

export type NormalizedAchievementCreate = Readonly<{
  category: AchievementCategoryDto;
  title: AchievementLocaleTextDto;
  description: AchievementLocaleTextDto;
  holderMemberRef: string | null;
  metricValue: string | null;
  evidenceNote: string;
  achievedDate: string | null;
  datePrecision: AchievementDatePrecisionDto;
}>;

export type NormalizedAchievementUpdate = Readonly<{
  expectedRevision: number;
  status?: AchievementStatusDto;
  metricValue?: string | null;
  evidenceNote?: string;
  reason: string | null;
}>;

export type AchievementCreateStoreResult =
  | Readonly<{ outcome: 'created'; item: CommunityAchievementDto }>
  | Readonly<{ outcome: 'conflict' }>
  | Readonly<{ outcome: 'holder_not_found' }>
  | Readonly<{ outcome: 'aborted' }>;

export type AchievementUpdateStoreResult =
  | Readonly<{ outcome: 'updated'; item: CommunityAchievementDto }>
  | Readonly<{ outcome: 'not_found' }>
  | Readonly<{ outcome: 'conflict' }>
  | Readonly<{ outcome: 'aborted' }>;

export interface CommunityAchievementsStorePort {
  listAchievements(includeArchived: boolean): Promise<readonly CommunityAchievementDto[]>;
  listHolderOptions(): Promise<readonly AchievementHolderOptionDto[]>;
  createAchievement(
    actorRef: string,
    idempotencyKey: string,
    input: NormalizedAchievementCreate,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<AchievementCreateStoreResult>;
  updateAchievement(
    achievementId: string,
    actorRef: string,
    input: NormalizedAchievementUpdate,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<AchievementUpdateStoreResult>;
}

export type CommunityAchievementsReadResult =
  | Readonly<{
      status: 'ready' | 'empty';
      items: readonly CommunityAchievementDto[];
      permissions: { readonly canManage: boolean };
      holders?: readonly AchievementHolderOptionDto[];
    }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

export type CommunityAchievementCreateResult =
  | Readonly<{ status: 'created'; item: CommunityAchievementDto }>
  | Readonly<{ status: 'conflict' }>
  | Readonly<{ status: 'invalid'; reason: string }>
  | Readonly<{ status: 'not_found' }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

export type CommunityAchievementUpdateResult =
  | Readonly<{ status: 'updated'; item: CommunityAchievementDto }>
  | Readonly<{ status: 'invalid'; reason: string }>
  | Readonly<{ status: 'not_found' }>
  | Readonly<{ status: 'conflict' }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

/** Strict leadership-only verification/recording (MAD DAD & President); zero invented role grants. */
export const ACHIEVEMENTS_MANAGER_ROLES: ReadonlySet<string> = new Set(['MAD DAD', 'President']);

const CATEGORIES: ReadonlySet<string> = new Set(['record', 'milestone', 'community_award']);
const DATE_PRECISIONS: ReadonlySet<string> = new Set(['day', 'month', 'year', 'unknown']);
const STATUSES: ReadonlySet<string> = new Set(['verified', 'archived']);
const ACHIEVEMENT_ID_PATTERN = /^ach-[a-z0-9-]{4,80}$/;
const HOLDER_REF_PATTERN = /^ach-member-[a-f0-9]{16,64}$/;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
}

function cleanOptionalText(value: unknown, maxLength: number): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) return undefined;
  return trimmed;
}

function validateLocaleText(value: unknown, maxLength: number): AchievementLocaleTextDto | null {
  if (!isRecord(value)) return null;
  const ru = cleanText(value.ru, maxLength);
  const uk = cleanText(value.uk, maxLength);
  const en = cleanText(value.en, maxLength);
  if (!ru || !uk || !en) return null;
  return Object.freeze({ ru, uk, en });
}

function isValidDateForPrecision(date: string | null, precision: AchievementDatePrecisionDto): boolean {
  if (precision === 'unknown') return date === null;
  if (typeof date !== 'string') return false;
  if (precision === 'year') {
    if (!/^\d{4}$/.test(date)) return false;
    const y = Number(date);
    return y >= 2018 && y <= 2100;
  }
  if (precision === 'month') {
    if (!/^\d{4}-\d{2}$/.test(date)) return false;
    const y = Number(date.slice(0, 4));
    const m = Number(date.slice(5, 7));
    return y >= 2018 && y <= 2100 && m >= 1 && m <= 12;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const d = Number(date.slice(8, 10));
  if (y < 2018 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

export function validateAchievementCreate(
  input: unknown,
): { ok: true; value: NormalizedAchievementCreate } | { ok: false; reason: string } {
  if (!isRecord(input)) return { ok: false, reason: 'invalid_payload' };
  const raw = input as Partial<CommunityAchievementCreateRequestDto>;
  if (typeof raw.category !== 'string' || !CATEGORIES.has(raw.category)) {
    return { ok: false, reason: 'invalid_category' };
  }
  const title = validateLocaleText(raw.title, 120);
  if (!title) return { ok: false, reason: 'invalid_title' };
  const description = validateLocaleText(raw.description, 1000);
  if (!description) return { ok: false, reason: 'invalid_description' };
  const evidenceNote = cleanText(raw.evidenceNote, 240);
  if (!evidenceNote) return { ok: false, reason: 'evidence_required' };

  let holderMemberRef: string | null = null;
  if (raw.holderMemberRef !== undefined && raw.holderMemberRef !== null && raw.holderMemberRef !== '') {
    if (typeof raw.holderMemberRef !== 'string' || !HOLDER_REF_PATTERN.test(raw.holderMemberRef)) {
      return { ok: false, reason: 'invalid_holder_ref' };
    }
    holderMemberRef = raw.holderMemberRef;
  }

  const metricValue = raw.metricValue === undefined ? null : cleanOptionalText(raw.metricValue, 80);
  if (metricValue === undefined) return { ok: false, reason: 'invalid_metric_value' };

  if (typeof raw.datePrecision !== 'string' || !DATE_PRECISIONS.has(raw.datePrecision)) {
    return { ok: false, reason: 'invalid_date_precision' };
  }
  const datePrecision = raw.datePrecision as AchievementDatePrecisionDto;
  const achievedDate = raw.achievedDate === undefined || raw.achievedDate === null || raw.achievedDate === ''
    ? null
    : typeof raw.achievedDate === 'string'
      ? raw.achievedDate.trim()
      : '__invalid__';
  if (achievedDate === '__invalid__' || !isValidDateForPrecision(achievedDate, datePrecision)) {
    return { ok: false, reason: 'invalid_achieved_date' };
  }

  return {
    ok: true,
    value: Object.freeze({
      category: raw.category as AchievementCategoryDto,
      title,
      description,
      holderMemberRef,
      metricValue,
      evidenceNote,
      achievedDate,
      datePrecision,
    }),
  };
}

export function validateAchievementUpdate(
  input: unknown,
): { ok: true; value: NormalizedAchievementUpdate } | { ok: false; reason: string } {
  if (!isRecord(input)) return { ok: false, reason: 'invalid_payload' };
  const raw = input as Partial<CommunityAchievementUpdateRequestDto>;
  if (!Number.isSafeInteger(raw.expectedRevision) || (raw.expectedRevision as number) < 1) {
    return { ok: false, reason: 'invalid_expected_revision' };
  }
  let status: AchievementStatusDto | undefined;
  if (raw.status !== undefined) {
    if (typeof raw.status !== 'string' || !STATUSES.has(raw.status)) return { ok: false, reason: 'invalid_status' };
    status = raw.status as AchievementStatusDto;
  }
  let metricValue: string | null | undefined;
  if (raw.metricValue !== undefined) {
    const cleaned = cleanOptionalText(raw.metricValue, 80);
    if (cleaned === undefined) return { ok: false, reason: 'invalid_metric_value' };
    metricValue = cleaned;
  }
  let evidenceNote: string | undefined;
  if (raw.evidenceNote !== undefined) {
    const cleaned = cleanText(raw.evidenceNote, 240);
    if (!cleaned) return { ok: false, reason: 'evidence_required' };
    evidenceNote = cleaned;
  }
  const reason = raw.reason === undefined ? null : cleanOptionalText(raw.reason, 300);
  if (reason === undefined) return { ok: false, reason: 'invalid_reason' };

  if (status === undefined && metricValue === undefined && evidenceNote === undefined) {
    return { ok: false, reason: 'empty_update' };
  }

  return {
    ok: true,
    value: Object.freeze({
      expectedRevision: raw.expectedRevision as number,
      ...(status !== undefined ? { status } : {}),
      ...(metricValue !== undefined ? { metricValue } : {}),
      ...(evidenceNote !== undefined ? { evidenceNote } : {}),
      reason,
    }),
  };
}

export function isCommunityAchievementsListResponse(value: unknown): value is CommunityAchievementsListResponseDto {
  if (!isRecord(value)) return false;
  if (value.status !== 'ready' && value.status !== 'empty') return false;
  if (!Array.isArray(value.items)) return false;
  if (value.status === 'empty' && value.items.length !== 0) return false;
  if (value.status === 'ready' && value.items.length === 0) return false;
  if (!isRecord(value.permissions) || typeof value.permissions.canManage !== 'boolean') return false;
  return true;
}

export class CommunityAchievementsApplication {
  private readonly access: CommunityAchievementsAccessPort;
  private readonly store: CommunityAchievementsStorePort;
  private readonly now: () => number;

  constructor(
    access: CommunityAchievementsAccessPort,
    store: CommunityAchievementsStorePort,
    now: () => number = Date.now,
  ) {
    if (!access?.authorizeAchievements || !store?.listAchievements || !store?.listHolderOptions
      || !store?.createAchievement || !store?.updateAchievement) {
      throw new TypeError('Community Achievements requires trusted access and store ports');
    }
    this.access = access;
    this.store = store;
    this.now = now;
  }

  async list(context: CommunityAchievementsContext): Promise<CommunityAchievementsReadResult> {
    const before = await this.authorize(context);
    if (!before) return { status: 'restricted' };
    try {
      const items = await this.store.listAchievements(before.canManage);
      const holders = before.canManage ? await this.store.listHolderOptions() : undefined;
      const after = await this.authorize(context);
      if (!after || after.accessRevision !== before.accessRevision || after.canManage !== before.canManage) {
        return { status: 'restricted' };
      }
      return {
        status: items.length === 0 ? 'empty' : 'ready',
        items,
        permissions: Object.freeze({ canManage: before.canManage }),
        ...(holders !== undefined ? { holders } : {}),
      };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async create(
    context: CommunityAchievementsContext,
    idempotencyKey: string,
    input: unknown,
  ): Promise<CommunityAchievementCreateResult> {
    const before = await this.authorize(context);
    if (!before || !before.canManage) return { status: 'restricted' };
    if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_PATTERN.test(idempotencyKey)) {
      return { status: 'invalid', reason: 'invalid_idempotency_key' };
    }
    const validated = validateAchievementCreate(input);
    if (!validated.ok) return { status: 'invalid', reason: validated.reason };
    try {
      const result = await this.store.createAchievement(
        context.principalId,
        idempotencyKey,
        validated.value,
        this.now(),
        async () => {
          const check = await this.authorize(context);
          return !!check && check.canManage && check.accessRevision === before.accessRevision;
        },
      );
      if (result.outcome === 'aborted') return { status: 'restricted' };
      if (result.outcome === 'holder_not_found') return { status: 'not_found' };
      if (result.outcome === 'conflict') return { status: 'conflict' };
      const after = await this.authorize(context);
      if (!after || !after.canManage || after.accessRevision !== before.accessRevision) {
        return { status: 'restricted' };
      }
      return { status: 'created', item: result.item };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async update(
    context: CommunityAchievementsContext,
    achievementId: string,
    input: unknown,
  ): Promise<CommunityAchievementUpdateResult> {
    const before = await this.authorize(context);
    if (!before || !before.canManage) return { status: 'restricted' };
    if (typeof achievementId !== 'string' || !ACHIEVEMENT_ID_PATTERN.test(achievementId)) {
      return { status: 'invalid', reason: 'invalid_achievement_id' };
    }
    const validated = validateAchievementUpdate(input);
    if (!validated.ok) return { status: 'invalid', reason: validated.reason };
    try {
      const result = await this.store.updateAchievement(
        achievementId,
        context.principalId,
        validated.value,
        this.now(),
        async () => {
          const check = await this.authorize(context);
          return !!check && check.canManage && check.accessRevision === before.accessRevision;
        },
      );
      if (result.outcome === 'aborted') return { status: 'restricted' };
      if (result.outcome === 'not_found') return { status: 'not_found' };
      if (result.outcome === 'conflict') return { status: 'conflict' };
      const after = await this.authorize(context);
      if (!after || !after.canManage || after.accessRevision !== before.accessRevision) {
        return { status: 'restricted' };
      }
      return { status: 'updated', item: result.item };
    } catch {
      return { status: 'unavailable' };
    }
  }

  private async authorize(
    context: CommunityAchievementsContext,
  ): Promise<Extract<CommunityAchievementsAccessDecision, { allowed: true }> | null> {
    if (!context?.principalId || !context.sessionId) return null;
    try {
      const decision = await this.access.authorizeAchievements(context);
      return decision.allowed && decision.accessRevision ? decision : null;
    } catch {
      return null;
    }
  }
}
