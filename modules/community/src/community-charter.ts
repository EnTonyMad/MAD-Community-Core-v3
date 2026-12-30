import type {
  CharterLocaleTextDto,
  CharterRevisionDto,
  CharterSectionDto,
  CommunityCharterResponseDto,
} from '../../../packages/contracts/src/community-charter-http.js';

/** Read-only F15 MAD Charter boundary. Displaying the Charter never alters its text or organizational permissions. */
export type CommunityCharterContext = Readonly<{ principalId: string; sessionId: string }>;
export type CommunityCharterAccessDecision =
  | Readonly<{ allowed: true; accessRevision: string; role?: string; canPublish?: boolean }>
  | Readonly<{ allowed: false }>;

export interface CommunityCharterAccessPort {
  authorizeCharterRead(context: CommunityCharterContext): Promise<CommunityCharterAccessDecision>;
}

export type CommunityCharterSnapshot = Readonly<{
  snapshotRevision: string;
  currentRevisionId: string | null;
  revisions: readonly CharterRevisionDto[];
}>;

export interface CommunityCharterRepositoryPort {
  readRevisions(): Promise<CommunityCharterSnapshot>;
  publishRevision(command: CharterPublishCommand, canCommit: () => Promise<boolean>): Promise<'published' | 'replayed' | 'conflict' | 'denied'>;
}

export type CharterPublishCommand = Readonly<{
  commandKey: string; requestDigest: string; actorRef: string; revisionId: string; versionLabel: string;
  effectiveAt: string | null; publishedAt: string; sourceRef: string; title: CharterLocaleTextDto;
  summary: CharterLocaleTextDto; sections: readonly CharterSectionDto[];
}>;

export type CommunityCharterReadResult =
  | Readonly<{ status: 'ok'; value: CommunityCharterResponseDto; cachePolicy: 'private-no-store' }>
  | Readonly<{ status: 'restricted'; cachePolicy: 'private-no-store' }>
  | Readonly<{ status: 'unavailable'; cachePolicy: 'private-no-store' }>;

export type CharterParagraphDiff = Readonly<{
  kind: 'unchanged' | 'added' | 'removed';
  text: CharterLocaleTextDto;
}>;

export type CharterSectionDiff = Readonly<{
  sectionId: string;
  kind: 'unchanged' | 'added' | 'removed' | 'changed';
  fromNumber: string | null;
  toNumber: string | null;
  fromHeading: CharterLocaleTextDto | null;
  toHeading: CharterLocaleTextDto | null;
  paragraphs: readonly CharterParagraphDiff[];
}>;

export type CharterRevisionDiff = Readonly<{
  fromRevisionId: string;
  toRevisionId: string;
  summary: Readonly<{ added: number; removed: number; changed: number; unchanged: number }>;
  sections: readonly CharterSectionDiff[];
}>;

function validText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLength ? trimmed : null;
}

function validIsoTimestamp(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return false;
  const [, ys, mos, ds, hs, mis, ss, , zone] = match;
  const year = Number(ys); const month = Number(mos); const day = Number(ds);
  const hour = Number(hs); const minute = Number(mis); const second = Number(ss);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
      || hour > 23 || minute > 59 || second > 59) return false;
  if (zone && zone !== 'Z') {
    const offsetHour = Number(zone.slice(1, 3)); const offsetMinute = Number(zone.slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) return false;
  }
  return true;
}

function validLocaleText(value: unknown, maxLength: number): CharterLocaleTextDto | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const ru = validText(candidate.ru, maxLength);
  const uk = validText(candidate.uk, maxLength);
  const en = validText(candidate.en, maxLength);
  return ru && uk && en ? Object.freeze({ ru, uk, en }) : null;
}

function validSection(value: unknown): CharterSectionDto | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const sectionId = validText(candidate.sectionId, 80);
  const number = validText(candidate.number, 24);
  const heading = validLocaleText(candidate.heading, 200);
  if (!sectionId || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(sectionId) || !number || !heading) return null;
  if (!Array.isArray(candidate.paragraphs) || candidate.paragraphs.length === 0) return null;
  const paragraphs: CharterLocaleTextDto[] = [];
  for (const paragraph of candidate.paragraphs) {
    const clean = validLocaleText(paragraph, 4000);
    if (!clean) return null;
    paragraphs.push(clean);
  }
  return Object.freeze({ sectionId, number, heading, paragraphs: Object.freeze(paragraphs) });
}

function validRevision(value: unknown): CharterRevisionDto | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const revisionId = validText(candidate.revisionId, 80);
  const versionLabel = validText(candidate.versionLabel, 60);
  const effectiveAt = candidate.effectiveAt === null ? null : validText(candidate.effectiveAt, 40);
  const publishedAt = validText(candidate.publishedAt, 40);
  const sourceRef = validText(candidate.sourceRef, 200);
  const title = validLocaleText(candidate.title, 200);
  const summary = validLocaleText(candidate.summary, 600);
  if (!revisionId || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(revisionId) || !versionLabel || (candidate.effectiveAt !== null && !effectiveAt) || !publishedAt || !sourceRef || !title || !summary) return null;
  if ((effectiveAt !== null && !validIsoTimestamp(effectiveAt)) || !validIsoTimestamp(publishedAt)) return null;
  if (!Array.isArray(candidate.sections) || candidate.sections.length === 0) return null;
  const seenSections = new Set<string>();
  const sections: CharterSectionDto[] = [];
  for (const section of candidate.sections) {
    const clean = validSection(section);
    if (!clean || seenSections.has(clean.sectionId)) return null;
    seenSections.add(clean.sectionId);
    sections.push(clean);
  }
  return Object.freeze({ revisionId, versionLabel, effectiveAt, publishedAt, sourceRef, title, summary, sections: Object.freeze(sections) });
}

/** Strict runtime validator shared by HTTP boundary tests and the web client. */
export function isCommunityCharterResponse(value: unknown): value is CommunityCharterResponseDto {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  const hasCanPublish = Object.hasOwn(candidate, 'canPublish');
  if (Object.keys(candidate).length !== (hasCanPublish ? 4 : 3)) return false;
  if (hasCanPublish && typeof candidate.canPublish !== 'boolean') return false;
  if (candidate.status === 'empty') {
    return candidate.currentRevisionId === null && Array.isArray(candidate.revisions) && candidate.revisions.length === 0;
  }
  if (candidate.status === 'ready') {
    if (typeof candidate.currentRevisionId !== 'string' || !Array.isArray(candidate.revisions) || candidate.revisions.length === 0) return false;
    const seen = new Set<string>();
    for (const revision of candidate.revisions) {
      const clean = validRevision(revision);
      if (!clean || seen.has(clean.revisionId)) return false;
      seen.add(clean.revisionId);
    }
    return seen.has(candidate.currentRevisionId);
  }
  return false;
}

function sameLocaleText(left: CharterLocaleTextDto, right: CharterLocaleTextDto): boolean {
  return left.ru === right.ru && left.uk === right.uk && left.en === right.en;
}

/** Deterministic LCS diff for localized paragraphs within a Charter section. */
function diffParagraphs(from: readonly CharterLocaleTextDto[], to: readonly CharterLocaleTextDto[]): readonly CharterParagraphDiff[] {
  const m = from.length;
  const n = to.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i]![j] = sameLocaleText(from[i]!, to[j]!)
        ? dp[i + 1]![j + 1]! + 1
        : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const result: CharterParagraphDiff[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (sameLocaleText(from[i]!, to[j]!)) {
      result.push(Object.freeze({ kind: 'unchanged', text: to[j]! }));
      i += 1; j += 1;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      result.push(Object.freeze({ kind: 'removed', text: from[i]! }));
      i += 1;
    } else {
      result.push(Object.freeze({ kind: 'added', text: to[j]! }));
      j += 1;
    }
  }
  while (i < m) { result.push(Object.freeze({ kind: 'removed', text: from[i]! })); i += 1; }
  while (j < n) { result.push(Object.freeze({ kind: 'added', text: to[j]! })); j += 1; }
  return Object.freeze(result);
}

/** Compares two verified MAD Charter revisions section-by-section without mutating inputs. */
export function compareCharterRevisions(from: CharterRevisionDto, to: CharterRevisionDto): CharterRevisionDiff {
  const fromById = new Map(from.sections.map(section => [section.sectionId, section]));
  const toById = new Map(to.sections.map(section => [section.sectionId, section]));
  const orderedIds: string[] = [];
  for (const section of to.sections) orderedIds.push(section.sectionId);
  for (const section of from.sections) {
    if (!toById.has(section.sectionId)) orderedIds.push(section.sectionId);
  }

  let added = 0;
  let removed = 0;
  let changed = 0;
  let unchanged = 0;
  const sections: CharterSectionDiff[] = [];

  for (const sectionId of orderedIds) {
    const before = fromById.get(sectionId) ?? null;
    const after = toById.get(sectionId) ?? null;
    if (!before && after) {
      added += 1;
      sections.push(Object.freeze({
        sectionId, kind: 'added', fromNumber: null, toNumber: after.number,
        fromHeading: null, toHeading: after.heading,
        paragraphs: Object.freeze(after.paragraphs.map(text => Object.freeze({ kind: 'added' as const, text }))),
      }));
    } else if (before && !after) {
      removed += 1;
      sections.push(Object.freeze({
        sectionId, kind: 'removed', fromNumber: before.number, toNumber: null,
        fromHeading: before.heading, toHeading: null,
        paragraphs: Object.freeze(before.paragraphs.map(text => Object.freeze({ kind: 'removed' as const, text }))),
      }));
    } else if (before && after) {
      const paragraphs = diffParagraphs(before.paragraphs, after.paragraphs);
      const headingChanged = before.number !== after.number || !sameLocaleText(before.heading, after.heading);
      const bodyChanged = paragraphs.some(item => item.kind !== 'unchanged');
      const kind = headingChanged || bodyChanged ? 'changed' : 'unchanged';
      if (kind === 'changed') changed += 1;
      else unchanged += 1;
      sections.push(Object.freeze({
        sectionId, kind, fromNumber: before.number, toNumber: after.number,
        fromHeading: before.heading, toHeading: after.heading, paragraphs,
      }));
    }
  }

  return Object.freeze({
    fromRevisionId: from.revisionId,
    toRevisionId: to.revisionId,
    summary: Object.freeze({ added, removed, changed, unchanged }),
    sections: Object.freeze(sections),
  });
}

export class CommunityCharterApplication {
  private readonly access: CommunityCharterAccessPort;
  private readonly repository: CommunityCharterRepositoryPort;
  private readonly now: () => number;

  constructor(access: CommunityCharterAccessPort, repository: CommunityCharterRepositoryPort, now: () => number = Date.now) {
    if (!access?.authorizeCharterRead || !repository?.readRevisions || !repository?.publishRevision) {
      throw new TypeError('Community Charter requires trusted Access and revision repository ports');
    }
    this.access = access;
    this.repository = repository;
    this.now = now;
  }

  async publish(context: CommunityCharterContext, idempotencyKey: string, raw: unknown): Promise<'created' | 'replayed' | 'invalid' | 'restricted' | 'conflict' | 'unavailable'> {
    const before = await this.authorize(context);
    if (!before || (before.role !== undefined && before.role !== 'MAD DAD' && before.role !== 'President')) return 'restricted';
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) return 'invalid';
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'invalid';
    const input = raw as Record<string, unknown>;
    if (Object.keys(input).length !== 8 || input.confirmCritical !== true) return 'invalid';
    const revisionId = validText(input.revisionId, 80); const versionLabel = validText(input.versionLabel, 60);
    const effectiveAt = input.effectiveAt === null ? null : validText(input.effectiveAt, 40); const sourceRef = validText(input.sourceRef, 200);
    const title = validLocaleText(input.title, 200); const summary = validLocaleText(input.summary, 600);
    if (!revisionId || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(revisionId) || !versionLabel || (input.effectiveAt !== null && (!effectiveAt || !validIsoTimestamp(effectiveAt))) || !sourceRef || !title || !summary || !Array.isArray(input.sections) || input.sections.length === 0) return 'invalid';
    const sections: CharterSectionDto[] = []; const seen = new Set<string>();
    for (const section of input.sections) { const clean = validSection(section); if (!clean || seen.has(clean.sectionId)) return 'invalid'; seen.add(clean.sectionId); sections.push(clean); }
    try {
      const publishedAt = new Date(this.now()).toISOString();
      if (!validIsoTimestamp(publishedAt)) return 'unavailable';
      const requestDigest = await sha256Hex([revisionId, versionLabel, effectiveAt, sourceRef, title, summary, sections]);
      const result = await this.repository.publishRevision({ commandKey: `${context.principalId}:${idempotencyKey}`, requestDigest, actorRef: context.principalId, revisionId, versionLabel, effectiveAt, publishedAt, sourceRef, title, summary, sections }, async () => {
        const current = await this.authorize(context);
        return Boolean(current && current.accessRevision === before.accessRevision && (current.role === undefined || current.role === 'MAD DAD' || current.role === 'President'));
      });
      if (result === 'denied') return 'restricted';
      return result === 'conflict' ? 'conflict' : result === 'replayed' ? 'replayed' : 'created';
    } catch { return 'unavailable'; }
  }

  async read(context: CommunityCharterContext): Promise<CommunityCharterReadResult> {
    const before = await this.authorize(context);
    if (!before) return { status: 'restricted', cachePolicy: 'private-no-store' };
    try {
      const snapshot = await this.repository.readRevisions();
      if (!snapshot.snapshotRevision || !Array.isArray(snapshot.revisions)) {
        return { status: 'unavailable', cachePolicy: 'private-no-store' };
      }
      const seen = new Set<string>();
      const revisions: CharterRevisionDto[] = [];
      for (const raw of snapshot.revisions) {
        const clean = validRevision(raw);
        if (!clean || seen.has(clean.revisionId)) return { status: 'unavailable', cachePolicy: 'private-no-store' };
        seen.add(clean.revisionId);
        revisions.push(clean);
      }
      if (revisions.length === 0 && snapshot.currentRevisionId !== null) {
        return { status: 'unavailable', cachePolicy: 'private-no-store' };
      }
      if (revisions.length > 0 && (!snapshot.currentRevisionId || !seen.has(snapshot.currentRevisionId))) {
        return { status: 'unavailable', cachePolicy: 'private-no-store' };
      }
      const latest = await this.repository.readRevisions();
      const after = await this.authorize(context);
      if (!after || after.accessRevision !== before.accessRevision || latest.snapshotRevision !== snapshot.snapshotRevision) {
        return { status: 'restricted', cachePolicy: 'private-no-store' };
      }
      if (revisions.length === 0) {
        return { status: 'ok', cachePolicy: 'private-no-store', value: Object.freeze({ status: 'empty' as const, currentRevisionId: null, revisions: Object.freeze([] as const), canPublish: before.canPublish === true }) };
      }
      return {
        status: 'ok',
        cachePolicy: 'private-no-store',
        value: Object.freeze({ status: 'ready', currentRevisionId: snapshot.currentRevisionId!, revisions: Object.freeze(revisions), canPublish: before.canPublish === true }),
      };
    } catch {
      return { status: 'unavailable', cachePolicy: 'private-no-store' };
    }
  }

  private async authorize(context: CommunityCharterContext): Promise<Extract<CommunityCharterAccessDecision, { allowed: true }> | null> {
    if (!context?.principalId || !context.sessionId) return null;
    try {
      const decision = await this.access.authorizeCharterRead(context);
      return decision.allowed && decision.accessRevision ? decision : null;
    } catch {
      return null;
    }
  }
}

async function sha256Hex(value: readonly unknown[]): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
