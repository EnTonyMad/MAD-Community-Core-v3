import type { CommunityLifeFreshnessPort, CommunityLifeFreshnessToken } from './community-life-freshness.ts';

/**
 * Read-only application boundary for the synthetic Community Life previews.
 * Product sources, publication audiences and Lobby write operations are injected
 * by composition; this module never assumes those rights or calls an integration.
 */
export type CommunityLifeArea = 'chronicle' | 'calendar' | 'assembly' | 'lobby';
export type CommunityLifeLocaleText = Readonly<{ ru: string; uk: string; en: string }>;
export type CommunityLifeChronicleRecord = Readonly<{
  key: string;
  date: string;
  event: CommunityLifeLocaleText;
  description: CommunityLifeLocaleText;
}>;
export type CommunityLifeCalendarRecord = Readonly<{
  key: string;
  date: string;
  title: CommunityLifeLocaleText;
  description: CommunityLifeLocaleText;
  /** Optional owner-store revision used for optimistic updates; base sources may omit it. */
  revision?: string;
  time: { status: 'confirmed'; value: string } | { status: 'unknown' };
}>;
export type CommunityLifeAssemblyRecord = Readonly<{
  key: string;
  title: CommunityLifeLocaleText;
  summary: CommunityLifeLocaleText;
  discussion: readonly CommunityLifeLocaleText[];
}>;
export type CommunityLifeLobbyRecord = Readonly<{ status: 'unavailable' }>;
export type CommunityLifeRecord = CommunityLifeChronicleRecord | CommunityLifeCalendarRecord | CommunityLifeAssemblyRecord | CommunityLifeLobbyRecord;
export type CommunityLifeSnapshot = Readonly<{
  chronicle: readonly CommunityLifeChronicleRecord[];
  calendar: readonly CommunityLifeCalendarRecord[];
  assembly: readonly CommunityLifeAssemblyRecord[];
  lobby: CommunityLifeLobbyRecord;
}>;

export type CommunityLifeReadContext = Readonly<{ principalId: string; sessionId: string }>;
export type CommunityLifeReadDecision =
  | Readonly<{ allowed: true; accessRevision: string; fields: readonly string[] }>
  | Readonly<{ allowed: false; accessRevision: string }>;
export interface CommunityLifeAccessPort {
  authorize(context: CommunityLifeReadContext, area: CommunityLifeArea): Promise<CommunityLifeReadDecision>;
}
export interface CommunityLifeContentPort {
  readSnapshot(areas: readonly Exclude<CommunityLifeArea, 'lobby'>[]): Promise<{ revision: string; value: CommunityLifeSnapshot }>;
}
export type CommunityLifeAreaResult<T> =
  | Readonly<{ status: 'ready'; items: readonly T[] }>
  | Readonly<{ status: 'empty'; items: readonly [] }>
  | Readonly<{ status: 'restricted' }>
  | Readonly<{ status: 'error' }>;
export type CommunityLifeReadResult = Readonly<{
  /** HTTP composition must emit Cache-Control: private, no-store for this projection. */
  cachePolicy: 'private-no-store';
  chronicle: CommunityLifeAreaResult<CommunityLifeChronicleRecord>;
  calendar: CommunityLifeAreaResult<CommunityLifeCalendarRecord>;
  assembly: CommunityLifeAreaResult<CommunityLifeAssemblyRecord>;
  /** No approved server operation exists for Lobby writes; Home must render this unavailable state. */
  lobby: Readonly<{ status: 'unavailable' | 'restricted' | 'error' }>;
}>;

const FIELD_ALLOWLIST: Readonly<Record<CommunityLifeArea, readonly string[]>> = {
  chronicle: ['date', 'event', 'description'],
  calendar: ['date', 'title', 'description', 'time'],
  assembly: ['title', 'summary', 'discussion'],
  lobby: [],
};

function grantedFields(decision: CommunityLifeReadDecision): readonly string[] | null {
  if (!decision.allowed || !decision.accessRevision || !Array.isArray(decision.fields)) return null;
  return [...new Set(decision.fields.filter(field => typeof field === 'string'))].sort();
}
function sameFields(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((field, index) => field === right[index]);
}
function safeText(value: unknown, maximum = 240): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text ? text.slice(0, maximum) : null;
}
function safeLocalized(value: CommunityLifeLocaleText): CommunityLifeLocaleText | null {
  const ru = safeText(value?.ru); const uk = safeText(value?.uk); const en = safeText(value?.en);
  return ru && uk && en ? { ru, uk, en } : null;
}
function safeDate(value: unknown): string | null {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}
function safeKey(value: unknown): string | null {
  return typeof value === 'string' && /^(?:calendar|synthetic)-[a-z0-9-]{1,80}$/.test(value) ? value : null;
}
function exactlyGranted(fields: readonly string[], area: CommunityLifeArea): boolean {
  const required = FIELD_ALLOWLIST[area];
  return required.length > 0 && required.every(field => fields.includes(field));
}
function projectChronicle(rows: readonly CommunityLifeChronicleRecord[], fields: readonly string[]): CommunityLifeChronicleRecord[] {
  if (!exactlyGranted(fields, 'chronicle')) return [];
  return rows.flatMap(row => {
    const key = safeKey(row.key); const date = safeDate(row.date);
    const event = safeLocalized(row.event); const description = safeLocalized(row.description);
    return key && date && event && description ? [{ key, date, event, description }] : [];
  });
}
function projectCalendar(rows: readonly CommunityLifeCalendarRecord[], fields: readonly string[]): CommunityLifeCalendarRecord[] {
  if (!exactlyGranted(fields, 'calendar')) return [];
  const projected = rows.flatMap(row => {
    const key = safeKey(row.key); const date = safeDate(row.date);
    const title = safeLocalized(row.title); const description = safeLocalized(row.description);
    const revision = row.revision === undefined ? undefined
      : typeof row.revision === 'string' && /^(?:synthetic-)?r[1-9][0-9]*$/.test(row.revision) ? row.revision : null;
    const time = row.time?.status === 'confirmed' && safeText(row.time.value, 40)
      ? { status: 'confirmed' as const, value: safeText(row.time.value, 40)! }
      : { status: 'unknown' as const };
    return key && date && title && description && revision !== null
      ? [{ key, date, title, description, ...(revision ? { revision } : {}), time }] : [];
  });
  // Project one canonical calendar order regardless of source or storage order.
  // Unknown times stay unknown: they are grouped after confirmed instants for
  // that date and use the stable key only to order among themselves.
  return projected.sort((left, right) => {
    const dateOrder = left.date.localeCompare(right.date);
    if (dateOrder) return dateOrder;
    if (left.time.status === 'confirmed' && right.time.status === 'unknown') return -1;
    if (left.time.status === 'unknown' && right.time.status === 'confirmed') return 1;
    if (left.time.status === 'confirmed' && right.time.status === 'confirmed') {
      const leftInstant = Date.parse(left.time.value);
      const rightInstant = Date.parse(right.time.value);
      if (Number.isFinite(leftInstant) && Number.isFinite(rightInstant) && leftInstant !== rightInstant) {
        return leftInstant - rightInstant;
      }
    }
    return left.key.localeCompare(right.key);
  });
}
function projectAssembly(rows: readonly CommunityLifeAssemblyRecord[], fields: readonly string[]): CommunityLifeAssemblyRecord[] {
  if (!exactlyGranted(fields, 'assembly')) return [];
  return rows.flatMap(row => {
    const key = safeKey(row.key); const title = safeLocalized(row.title); const summary = safeLocalized(row.summary);
    const discussion = Array.isArray(row.discussion) ? row.discussion.map(safeLocalized) : [];
    return key && title && summary && discussion.every(Boolean)
      ? [{ key, title, summary, discussion: discussion as CommunityLifeLocaleText[] }]
      : [];
  });
}
function areaResult<T>(items: readonly T[]): CommunityLifeAreaResult<T> {
  return items.length ? { status: 'ready', items } : { status: 'empty', items: [] };
}

/** A minimal application contract: each projection is authorized before and after the async read. */
export class CommunityLifeReadApplication {
  private readonly access: CommunityLifeAccessPort;
  private readonly content: CommunityLifeContentPort;
  private readonly freshness: CommunityLifeFreshnessPort;
  constructor(access: CommunityLifeAccessPort, content: CommunityLifeContentPort, freshness: CommunityLifeFreshnessPort) {
    this.access = access;
    this.content = content;
    this.freshness = freshness;
  }

  /** Trusted server Access hook; never invoke from a client supplied grant/revision. */
  invalidateOnAccessRevocation(context: CommunityLifeReadContext, area?: CommunityLifeArea): void {
    this.freshness.invalidate(context, area);
  }

  async home(context: CommunityLifeReadContext): Promise<CommunityLifeReadResult> {
    const denied = (): CommunityLifeReadResult => ({
      cachePolicy: 'private-no-store', chronicle: { status: 'restricted' }, calendar: { status: 'restricted' },
      assembly: { status: 'restricted' }, lobby: { status: 'unavailable' },
    });
    let snapshot: Awaited<ReturnType<CommunityLifeContentPort['readSnapshot']>>;
    const initial = new Map<CommunityLifeArea, { fields: readonly string[]; accessRevision: string; token?: CommunityLifeFreshnessToken }>();
    try {
      for (const area of ['chronicle', 'calendar', 'assembly'] as const) {
        const decision = await this.access.authorize(context, area);
        const fields = grantedFields(decision);
        if (!fields || !exactlyGranted(fields, area)) {
          initial.set(area, { fields: [], accessRevision: decision.accessRevision });
          continue;
        }
        const token = this.freshness.capture(context, area, decision.accessRevision);
        if (!this.freshness.isCurrent(context, token)) return denied();
        initial.set(area, { fields, accessRevision: decision.accessRevision, token });
      }
      const requestedAreas = (['chronicle', 'calendar', 'assembly'] as const).filter(area => (initial.get(area)?.fields.length ?? 0) > 0);
      if (requestedAreas.length === 0) return denied();
      snapshot = await this.content.readSnapshot(requestedAreas);
      const final = new Map<CommunityLifeArea, { fields: readonly string[]; token?: CommunityLifeFreshnessToken }>();
      for (const area of ['chronicle', 'calendar', 'assembly'] as const) {
        const prior = initial.get(area) ?? { fields: [], accessRevision: '' };
        if (!prior.fields.length) { final.set(area, { fields: [] }); continue; }
        const decision = await this.access.authorize(context, area);
        const fields = grantedFields(decision);
        if (!fields || !prior.token || decision.accessRevision !== prior.accessRevision || !sameFields(prior.fields, fields)
          || !this.freshness.isCurrent(context, prior.token)) return denied();
        final.set(area, { fields, token: prior.token });
      }
      const currentSnapshot = await this.content.readSnapshot(requestedAreas);
      if (!snapshot.revision || currentSnapshot.revision !== snapshot.revision) return denied();

      const chronicleState = final.get('chronicle') ?? { fields: [] };
      const calendarState = final.get('calendar') ?? { fields: [] };
      const assemblyState = final.get('assembly') ?? { fields: [] };
      const chronicle = chronicleState.fields.length ? areaResult(projectChronicle(snapshot.value.chronicle, chronicleState.fields)) : { status: 'restricted' as const };
      const calendar = calendarState.fields.length ? areaResult(projectCalendar(snapshot.value.calendar, calendarState.fields)) : { status: 'restricted' as const };
      const assembly = assemblyState.fields.length ? areaResult(projectAssembly(snapshot.value.assembly, assemblyState.fields)) : { status: 'restricted' as const };
      const result = { cachePolicy: 'private-no-store' as const, chronicle, calendar, assembly, lobby: { status: 'unavailable' as const } };
      for (const area of ['chronicle', 'calendar', 'assembly'] as const) {
        const token = final.get(area)?.token;
        if (token && !this.freshness.isCurrent(context, token)) return denied();
      }
      return result;
    } catch {
      return { cachePolicy: 'private-no-store', chronicle: { status: 'error' }, calendar: { status: 'error' }, assembly: { status: 'error' }, lobby: { status: 'unavailable' } };
    }
  }
}

/** Explicit dependency composition; no platform, database, or live service is selected here. */
export function composeCommunityLifeReadApplication(dependencies: {
  access: CommunityLifeAccessPort;
  content: CommunityLifeContentPort;
  freshness: CommunityLifeFreshnessPort;
}): CommunityLifeReadApplication {
  return new CommunityLifeReadApplication(dependencies.access, dependencies.content, dependencies.freshness);
}
