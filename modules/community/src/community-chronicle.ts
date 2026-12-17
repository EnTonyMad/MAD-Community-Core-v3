import type {
  ChronicleDatePrecisionDto,
  ChronicleEntryDto,
  ChronicleEntryStatusDto,
  ChronicleLocaleTextDto,
  CommunityChronicleCreateRequestDto,
  CommunityChronicleListResponseDto,
  CommunityChronicleUpdateRequestDto,
} from '../../../packages/contracts/src/community-chronicle-http.ts';

export type CommunityChronicleContext = Readonly<{ principalId: string; sessionId: string }>;

export type CommunityChronicleAccessDecision =
  | Readonly<{ allowed: true; accessRevision: string; canEdit: boolean }>
  | Readonly<{ allowed: false }>;

export interface CommunityChronicleAccessPort {
  authorizeChronicle(context: CommunityChronicleContext): Promise<CommunityChronicleAccessDecision>;
}

export type NormalizedChronicleCreate = Readonly<{
  eventDate: string;
  datePrecision: ChronicleDatePrecisionDto;
  title: ChronicleLocaleTextDto;
  summary: ChronicleLocaleTextDto;
  sourceNote: string | null;
}>;

export type NormalizedChronicleUpdate = Readonly<{
  expectedRevision: number;
  eventDate?: string;
  datePrecision?: ChronicleDatePrecisionDto;
  title?: ChronicleLocaleTextDto;
  summary?: ChronicleLocaleTextDto;
  sourceNote?: string | null;
  status?: ChronicleEntryStatusDto;
  reason: string | null;
}>;

export type ChronicleUpdateStoreResult =
  | Readonly<{ outcome: 'updated'; item: ChronicleEntryDto }>
  | Readonly<{ outcome: 'not_found' }>
  | Readonly<{ outcome: 'conflict' }>
  | Readonly<{ outcome: 'aborted' }>;

export interface CommunityChronicleStorePort {
  listEntries(includeArchived: boolean): Promise<readonly ChronicleEntryDto[]>;
  createEntry(
    actorRef: string,
    idempotencyKey: string,
    input: NormalizedChronicleCreate,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<ChronicleEntryDto | null>;
  updateEntry(
    entryId: string,
    actorRef: string,
    input: NormalizedChronicleUpdate,
    now: number,
    canCommit: () => Promise<boolean>,
  ): Promise<ChronicleUpdateStoreResult>;
}

export type CommunityChronicleReadResult =
  | Readonly<{ status: 'ready' | 'empty'; items: readonly ChronicleEntryDto[]; permissions: { readonly canEdit: boolean } }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

export type CommunityChronicleCreateResult =
  | Readonly<{ status: 'created'; item: ChronicleEntryDto }>
  | Readonly<{ status: 'invalid'; reason: string }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

export type CommunityChronicleUpdateResult =
  | Readonly<{ status: 'updated'; item: ChronicleEntryDto }>
  | Readonly<{ status: 'invalid'; reason: string }>
  | Readonly<{ status: 'not_found' }>
  | Readonly<{ status: 'conflict' }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'unavailable' }>;

/** DATA_MODEL.md MAD-01.2.2 §4: MAD DAD, President, plus active Site Administrator. */
export const CHRONICLE_EDITOR_ROLES: ReadonlySet<string> = new Set(['MAD DAD', 'President']);

const DATE_PRECISIONS: ReadonlySet<string> = new Set(['day', 'month', 'year']);
const ENTRY_STATUSES: ReadonlySet<string> = new Set(['published', 'archived']);
const MAX_TITLE_LENGTH = 140;
const MAX_SUMMARY_LENGTH = 2000;
const MAX_SOURCE_NOTE_LENGTH = 240;
const MAX_REASON_LENGTH = 300;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const ENTRY_ID_PATTERN = /^chronicle-[a-z0-9-]{4,80}$/;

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

function validateLocaleText(value: unknown, maxLength: number): ChronicleLocaleTextDto | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const ru = cleanText(raw.ru, maxLength);
  const uk = cleanText(raw.uk, maxLength);
  const en = cleanText(raw.en, maxLength);
  if (!ru || !uk || !en) return null;
  return Object.freeze({ ru, uk, en });
}

export function isValidChronicleDate(date: unknown, precision: ChronicleDatePrecisionDto): date is string {
  if (typeof date !== 'string') return false;
  if (precision === 'year') {
    if (!/^\d{4}$/.test(date)) return false;
    const year = Number(date);
    return year >= 2018 && year <= 2100;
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

export function validateChronicleCreate(input: unknown): { ok: true; value: NormalizedChronicleCreate } | { ok: false; reason: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, reason: 'invalid_payload' };
  const raw = input as Partial<CommunityChronicleCreateRequestDto>;
  if (typeof raw.datePrecision !== 'string' || !DATE_PRECISIONS.has(raw.datePrecision)) {
    return { ok: false, reason: 'invalid_date_precision' };
  }
  const datePrecision = raw.datePrecision as ChronicleDatePrecisionDto;
  if (!isValidChronicleDate(raw.eventDate, datePrecision)) {
    return { ok: false, reason: 'invalid_event_date' };
  }
  const title = validateLocaleText(raw.title, MAX_TITLE_LENGTH);
  if (!title) return { ok: false, reason: 'invalid_title' };
  const summary = validateLocaleText(raw.summary, MAX_SUMMARY_LENGTH);
  if (!summary) return { ok: false, reason: 'invalid_summary' };
  const sourceNote = raw.sourceNote === undefined ? null : cleanOptionalText(raw.sourceNote, MAX_SOURCE_NOTE_LENGTH);
  if (sourceNote === undefined) return { ok: false, reason: 'invalid_source_note' };
  return {
    ok: true,
    value: Object.freeze({ eventDate: raw.eventDate, datePrecision, title, summary, sourceNote }),
  };
}

export function validateChronicleUpdate(input: unknown): { ok: true; value: NormalizedChronicleUpdate } | { ok: false; reason: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, reason: 'invalid_payload' };
  const raw = input as Partial<CommunityChronicleUpdateRequestDto>;
  if (!Number.isSafeInteger(raw.expectedRevision) || (raw.expectedRevision as number) < 1) {
    return { ok: false, reason: 'invalid_expected_revision' };
  }
  let datePrecision: ChronicleDatePrecisionDto | undefined;
  if (raw.datePrecision !== undefined) {
    if (typeof raw.datePrecision !== 'string' || !DATE_PRECISIONS.has(raw.datePrecision)) {
      return { ok: false, reason: 'invalid_date_precision' };
    }
    datePrecision = raw.datePrecision as ChronicleDatePrecisionDto;
  }
  let eventDate: string | undefined;
  if (raw.eventDate !== undefined) {
    if (!datePrecision) return { ok: false, reason: 'date_precision_required_with_date' };
    if (!isValidChronicleDate(raw.eventDate, datePrecision)) return { ok: false, reason: 'invalid_event_date' };
    eventDate = raw.eventDate;
  } else if (datePrecision !== undefined) {
    return { ok: false, reason: 'event_date_required_with_precision' };
  }
  let title: ChronicleLocaleTextDto | undefined;
  if (raw.title !== undefined) {
    const valid = validateLocaleText(raw.title, MAX_TITLE_LENGTH);
    if (!valid) return { ok: false, reason: 'invalid_title' };
    title = valid;
  }
  let summary: ChronicleLocaleTextDto | undefined;
  if (raw.summary !== undefined) {
    const valid = validateLocaleText(raw.summary, MAX_SUMMARY_LENGTH);
    if (!valid) return { ok: false, reason: 'invalid_summary' };
    summary = valid;
  }
  let sourceNote: string | null | undefined;
  if (raw.sourceNote !== undefined) {
    const valid = cleanOptionalText(raw.sourceNote, MAX_SOURCE_NOTE_LENGTH);
    if (valid === undefined) return { ok: false, reason: 'invalid_source_note' };
    sourceNote = valid;
  }
  let status: ChronicleEntryStatusDto | undefined;
  if (raw.status !== undefined) {
    if (typeof raw.status !== 'string' || !ENTRY_STATUSES.has(raw.status)) {
      return { ok: false, reason: 'invalid_status' };
    }
    status = raw.status as ChronicleEntryStatusDto;
  }
  const reason = raw.reason === undefined ? null : cleanOptionalText(raw.reason, MAX_REASON_LENGTH);
  if (reason === undefined) return { ok: false, reason: 'invalid_reason' };

  if (eventDate === undefined && title === undefined && summary === undefined && sourceNote === undefined && status === undefined) {
    return { ok: false, reason: 'empty_update' };
  }
  return {
    ok: true,
    value: Object.freeze({
      expectedRevision: raw.expectedRevision as number,
      ...(eventDate !== undefined && datePrecision !== undefined ? { eventDate, datePrecision } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(summary !== undefined ? { summary } : {}),
      ...(sourceNote !== undefined ? { sourceNote } : {}),
      ...(status !== undefined ? { status } : {}),
      reason,
    }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isLocaleDto(value: unknown, maxLength: number): value is ChronicleLocaleTextDto {
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 3
    && typeof value.ru === 'string' && value.ru.length > 0 && value.ru.length <= maxLength
    && typeof value.uk === 'string' && value.uk.length > 0 && value.uk.length <= maxLength
    && typeof value.en === 'string' && value.en.length > 0 && value.en.length <= maxLength;
}

export function isChronicleEntryDto(value: unknown): value is ChronicleEntryDto {
  if (!isRecord(value)) return false;
  if (typeof value.id !== 'string' || !ENTRY_ID_PATTERN.test(value.id)) return false;
  if (typeof value.datePrecision !== 'string' || !DATE_PRECISIONS.has(value.datePrecision)) return false;
  if (!isValidChronicleDate(value.eventDate, value.datePrecision as ChronicleDatePrecisionDto)) return false;
  if (!isLocaleDto(value.title, MAX_TITLE_LENGTH)) return false;
  if (!isLocaleDto(value.summary, MAX_SUMMARY_LENGTH)) return false;
  if (value.sourceNote !== null && (typeof value.sourceNote !== 'string' || value.sourceNote.length > MAX_SOURCE_NOTE_LENGTH)) return false;
  if (typeof value.status !== 'string' || !ENTRY_STATUSES.has(value.status)) return false;
  if (!Number.isSafeInteger(value.revision) || (value.revision as number) < 1) return false;
  if (typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt))) return false;
  return true;
}

export function isCommunityChronicleListResponse(value: unknown): value is CommunityChronicleListResponseDto {
  if (!isRecord(value)) return false;
  if (value.status !== 'ready' && value.status !== 'empty') return false;
  if (!Array.isArray(value.items) || !value.items.every(isChronicleEntryDto)) return false;
  if (value.status === 'empty' && value.items.length !== 0) return false;
  if (value.status === 'ready' && value.items.length === 0) return false;
  if (!isRecord(value.permissions) || typeof value.permissions.canEdit !== 'boolean') return false;
  return true;
}

export class CommunityChronicleApplication {
  private readonly access: CommunityChronicleAccessPort;
  private readonly store: CommunityChronicleStorePort;
  private readonly now: () => number;

  constructor(access: CommunityChronicleAccessPort, store: CommunityChronicleStorePort, now: () => number = Date.now) {
    if (!access?.authorizeChronicle || !store?.listEntries || !store?.createEntry || !store?.updateEntry) {
      throw new TypeError('Community Chronicle requires trusted access and store ports');
    }
    this.access = access;
    this.store = store;
    this.now = now;
  }

  async list(context: CommunityChronicleContext): Promise<CommunityChronicleReadResult> {
    const before = await this.authorize(context);
    if (!before) return { status: 'restricted' };
    try {
      const items = await this.store.listEntries(before.canEdit);
      const after = await this.authorize(context);
      if (!after || after.accessRevision !== before.accessRevision || after.canEdit !== before.canEdit) {
        return { status: 'restricted' };
      }
      return {
        status: items.length === 0 ? 'empty' : 'ready',
        items,
        permissions: Object.freeze({ canEdit: before.canEdit }),
      };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async create(
    context: CommunityChronicleContext,
    idempotencyKey: string,
    input: unknown,
  ): Promise<CommunityChronicleCreateResult> {
    const before = await this.authorize(context);
    if (!before || !before.canEdit) return { status: 'restricted' };
    if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_PATTERN.test(idempotencyKey)) {
      return { status: 'invalid', reason: 'invalid_idempotency_key' };
    }
    const validated = validateChronicleCreate(input);
    if (!validated.ok) return { status: 'invalid', reason: validated.reason };
    try {
      const item = await this.store.createEntry(
        context.principalId,
        idempotencyKey,
        validated.value,
        this.now(),
        async () => {
          const check = await this.authorize(context);
          return !!check && check.canEdit && check.accessRevision === before.accessRevision;
        },
      );
      if (!item) return { status: 'restricted' };
      const after = await this.authorize(context);
      if (!after || !after.canEdit || after.accessRevision !== before.accessRevision) {
        return { status: 'restricted' };
      }
      return { status: 'created', item };
    } catch {
      return { status: 'unavailable' };
    }
  }

  async update(
    context: CommunityChronicleContext,
    entryId: string,
    input: unknown,
  ): Promise<CommunityChronicleUpdateResult> {
    const before = await this.authorize(context);
    if (!before || !before.canEdit) return { status: 'restricted' };
    if (typeof entryId !== 'string' || !ENTRY_ID_PATTERN.test(entryId)) {
      return { status: 'invalid', reason: 'invalid_entry_id' };
    }
    const validated = validateChronicleUpdate(input);
    if (!validated.ok) return { status: 'invalid', reason: validated.reason };
    try {
      const result = await this.store.updateEntry(
        entryId,
        context.principalId,
        validated.value,
        this.now(),
        async () => {
          const check = await this.authorize(context);
          return !!check && check.canEdit && check.accessRevision === before.accessRevision;
        },
      );
      if (result.outcome === 'aborted') return { status: 'restricted' };
      if (result.outcome === 'not_found') return { status: 'not_found' };
      if (result.outcome === 'conflict') return { status: 'conflict' };
      const after = await this.authorize(context);
      if (!after || !after.canEdit || after.accessRevision !== before.accessRevision) {
        return { status: 'restricted' };
      }
      return { status: 'updated', item: result.item };
    } catch {
      return { status: 'unavailable' };
    }
  }

  private async authorize(
    context: CommunityChronicleContext,
  ): Promise<Extract<CommunityChronicleAccessDecision, { allowed: true }> | null> {
    if (!context?.principalId || !context.sessionId) return null;
    try {
      const decision = await this.access.authorizeChronicle(context);
      return decision.allowed && decision.accessRevision ? decision : null;
    } catch {
      return null;
    }
  }
}
