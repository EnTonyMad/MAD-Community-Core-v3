import { accumulateChemistryPairs, finalizeChemistryPairs, type CanonicalMatchReadRecord, type ChemistryPairAccumulator, type MatchOutcome, type MatchProfilePeriod } from '../../../modules/matches/src/application.ts';
import { aggregateMatchStatistics, kyivCalendarBounds, kyivCalendarRangeBounds, type MatchDateFact, type PlayerMatchStatistics } from '../../../modules/matches/src/domain.ts';
import type { MatchArchiveSummaryDto, MatchCardResponseDto, MatchListItemDto, MatchListResponseDto, MatchProjectionDto, RosterProfileResponseDto } from '../../../packages/contracts/src/index.ts';
import apiWorker from './index.ts';
import { STEAM_LOGOUT_PATH } from './steam-openid-adapter.ts';

interface PreviewEnvironment {
  ASSETS: Fetcher;
  DB?: D1Database;
  MAD_ISOLATED_WEB_ENABLED?: string;
  MAD_PUBLIC_ORIGIN?: string;
  MAD_STEAM_START_PATH?: string;
  MAD_STEAM_CALLBACK_PATH?: string;
  MAD_STEAM_SUCCESS_PATH?: string;
  MAD_SESSION_COOKIE_NAME?: string;
  MAD_PREVIEW_BUILD_SHA?: string;
}

function privateJson(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
    pragma: 'no-cache', expires: '0', 'x-content-type-options': 'nosniff',
  } });
}

const robots = 'User-agent: *\nDisallow: /\n';
const crawlerPolicy = 'noindex, nofollow, noarchive';
const MATCH_VIEW_ID = 'canonical-match-list-v1';

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

async function opaqueProfileRef(personRef: string): Promise<string> {
  return 'preview-' + await sha256Hex('mad-preview-roster:' + personRef);
}

async function opaqueMatchRef(matchId: string): Promise<string> {
  return 'preview-match-' + await sha256Hex('mad-preview-match:' + matchId);
}

// Deterministic UUIDv4 derived from the canonical D1 read-view revision so
// pagination, card expansion, and cross-route navigation stay consistent without D1 writes.
async function opaqueProjectionContext(viewRevision: number): Promise<string> {
  const hex = await sha256Hex(`mad-preview-projection:r${viewRevision}`);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function assertRecoveryGateOpen(db: D1Database): Promise<void> {
  const gate = await db.prepare("SELECT state FROM community_recovery_gate WHERE gate_id = 'primary'").first<{ state: string }>();
  if (gate?.state !== 'open') throw new Error('unavailable');
}

async function readViewRevision(db: D1Database): Promise<number> {
  const row = await db.prepare('SELECT revision FROM match_read_state WHERE view_id = ?').bind(MATCH_VIEW_ID).first<{ revision: number }>();
  if (!row || !Number.isSafeInteger(row.revision) || row.revision < 0) return 0;
  return row.revision;
}

type PublicMember = { personRef: string; profileRef: string; nickname: string; role: string; steamId?: string | null };

// Owner-approved public Preview roster: only active display fields, not Steam IDs,
// internal person references, source evidence, or either account's credentials.
async function readPublicRoster(env: PreviewEnvironment, forAvatar = false): Promise<PublicMember[]> {
  if (!env.DB) throw new Error('unavailable');
  await assertRecoveryGateOpen(env.DB);
  const { results } = await env.DB.prepare(`
    SELECT m.person_ref AS personRef, m.role_value AS role,
      (SELECT n.nickname FROM community_nickname_periods n
        WHERE n.person_ref=m.person_ref AND n.status='confirmed' AND n.end_status='open'
        ORDER BY n.confirmed_at DESC, n.nickname_period_id DESC LIMIT 1) AS nickname
      ${forAvatar ? `, (SELECT CASE WHEN COUNT(DISTINCT l.subject)=1 THEN MIN(l.subject) ELSE NULL END
        FROM community_external_account_links l WHERE l.person_ref=m.person_ref
          AND l.provider='steam' AND l.status='confirmed' AND l.valid_until IS NULL
          AND (l.valid_from IS NULL OR l.valid_from <= strftime('%Y-%m-%dT%H:%M:%fZ','now'))) AS steamId` : ''}
    FROM community_roster_members m
    WHERE m.membership_status='active' AND m.identity_status='confirmed'
      AND m.role_status='confirmed'
      AND NOT EXISTS (SELECT 1 FROM community_processing_restrictions r
        WHERE r.subject_ref=m.person_ref AND r.status='active'
          AND r.scope IN ('public_display','external_publication','all_non_essential'))
      AND EXISTS (SELECT 1 FROM community_recovery_gate g WHERE g.gate_id='primary' AND g.state='open')
    ORDER BY CASE m.role_value WHEN 'MAD DAD' THEN 0 WHEN 'President' THEN 1
      WHEN 'Vice-President' THEN 2 WHEN 'Main Warden' THEN 3 WHEN 'Warden' THEN 4
      WHEN 'Ancient' THEN 5 WHEN 'Legend' THEN 6 ELSE 7 END, nickname COLLATE NOCASE
  `).all<{ personRef: string; role: string; nickname: string | null; steamId?: string | null }>();
  return Promise.all(results.filter(row => row.nickname).map(async row => ({
    personRef: row.personRef,
    profileRef: await opaqueProfileRef(row.personRef),
    nickname: row.nickname!,
    role: row.role,
    ...(forAvatar ? { steamId: row.steamId } : {}),
  })));
}

function projectDate(record: CanonicalMatchReadRecord): MatchProjectionDto['matchDate'] | undefined {
  const fact: MatchDateFact | undefined = record.matchDate
    ?? (record.playedAt?.status === 'confirmed'
      ? { status: 'confirmed', precision: 'date-time', instant: record.playedAt.value.instant, evidenceRef: record.playedAt.evidenceRef }
      : record.playedAt?.status === 'unknown' ? { status: 'unknown' } : undefined);
  if (!fact) return undefined;
  if (fact.status === 'unknown') return { status: 'unknown' };
  if (fact.status !== 'confirmed') return undefined;
  if (fact.precision === 'date-time') return { status: 'confirmed', precision: 'date-time', instant: fact.instant };
  if (fact.precision === 'day') return { status: 'confirmed', precision: 'day', day: fact.day };
  if (fact.precision === 'month') return { status: 'confirmed', precision: 'month', month: fact.month };
  return { status: 'confirmed', precision: 'year', year: fact.year };
}

function validCalendarDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

type DateWindow = { from: number; to: number; point: boolean };

function dateWindow(record: CanonicalMatchReadRecord): DateWindow | null {
  const fact: MatchDateFact | undefined = record.matchDate
    ?? (record.playedAt?.status === 'confirmed'
      ? { status: 'confirmed', precision: 'date-time', instant: record.playedAt.value.instant, evidenceRef: record.playedAt.evidenceRef }
      : undefined);
  if (!fact || fact.status !== 'confirmed') return null;
  if (fact.precision === 'date-time') {
    const from = Date.parse(fact.instant);
    return Number.isFinite(from) ? { from, to: from, point: true } : null;
  }
  if (fact.precision === 'day') {
    if (!validCalendarDay(fact.day)) return null;
    const next = new Date(`${fact.day}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    const bounds = kyivCalendarRangeBounds(fact.day, next.toISOString().slice(0, 10));
    return bounds ? { from: Date.parse(bounds.from), to: Date.parse(bounds.to), point: false } : null;
  }
  if (fact.precision === 'month') {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(fact.month)) return null;
    const [year, month] = fact.month.split('-').map(Number);
    const nextYear = month === 12 ? year! + 1 : year!;
    const nextMonth = month === 12 ? 1 : month! + 1;
    const bounds = kyivCalendarRangeBounds(`${fact.month}-01`, `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-01`);
    return bounds ? { from: Date.parse(bounds.from), to: Date.parse(bounds.to), point: false } : null;
  }
  const bounds = kyivCalendarRangeBounds(`${String(fact.year).padStart(4, '0')}-01-01`, `${String(fact.year + 1).padStart(4, '0')}-01-01`);
  return bounds ? { from: Date.parse(bounds.from), to: Date.parse(bounds.to), point: false } : null;
}

function resolvePeriodRange(period: MatchProfilePeriod, from?: string, to?: string): { from: number; to: number } | null | 'invalid' {
  if (period === 'all') return null;
  if (period === 'custom') {
    if (!from || !to) return 'invalid';
    const bounds = kyivCalendarRangeBounds(from, to);
    return bounds ? { from: Date.parse(bounds.from), to: Date.parse(bounds.to) } : 'invalid';
  }
  const bounds = kyivCalendarBounds(new Date().toISOString(), period);
  return { from: Date.parse(bounds.from), to: Date.parse(bounds.to) };
}

function classifyDateInRange(record: CanonicalMatchReadRecord, range: { from: number; to: number } | null): 'in' | 'out' | 'uncertain' {
  if (!range) return 'in';
  const window = dateWindow(record);
  if (!window) return 'uncertain';
  if (window.point) return window.from >= range.from && window.from < range.to ? 'in' : 'out';
  if (window.from >= range.from && window.to <= range.to) return 'in';
  if (window.to <= range.from || window.from >= range.to) return 'out';
  return 'uncertain';
}

async function summaryRecordQuery(
  db: D1Database,
  range: { from: number; to: number } | null,
  scope: StatsScopeMode,
): Promise<{ sql: string; values: number[] }> {
  const conditions: string[] = [];
  const values: number[] = [];
  if (scope === 'strict') {
    const schema = await db.prepare('PRAGMA table_info(match_canonical_records)').all<{ name?: unknown }>();
    if (!Array.isArray(schema.results) || schema.results.some(column => !column || typeof column.name !== 'string')) {
      throw new Error('canonical match scope projection schema could not be verified');
    }
    const names = new Set(schema.results.map(column => column.name as string));
    const hasStatisticalScope = names.has('statistical_scope');
    const hasHistoricalEligibility = names.has('historical_eligibility');
    if (hasStatisticalScope !== hasHistoricalEligibility) {
      throw new Error('canonical match scope projection schema is incomplete');
    }
    if (hasStatisticalScope) conditions.push("statistical_scope = 'eligible'");
  }
  if (range) {
    // date_sort_key stores the lower bound of confirmed date intervals. A 367-day
    // lookback retains every day/month/year interval that could overlap the range;
    // NULL keys stay included because they contribute to the existing uncertain count.
    const maximumDateWindowMs = 367 * 24 * 60 * 60 * 1000;
    conditions.push('(date_sort_key IS NULL OR (date_sort_key >= ? AND date_sort_key < ?))');
    values.push(range.from - maximumDateWindowMs, range.to);
  }
  return {
    sql: `SELECT record_json FROM match_canonical_records${conditions.length ? ` WHERE ${conditions.join(' AND ')}` : ''}`,
    values,
  };
}

const PUBLIC_PROVENANCE_KEYS = new Set(['kda', 'adr', 'hsPercent', 'kast', 'rating', 'accuracy', 'sAcc']);
const PUBLIC_PROVENANCE_KINDS = new Set(['exact', 'source-reported-rounded', 'computed', 'unknown', 'excluded']);
const PUBLIC_PROVENANCE_CONFIDENCES = new Set(['confirmed', 'ambiguous', 'unverified', 'unknown']);

function isSafePublicLabel(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 80) return false;
  // Never emit file paths, URIs, or internal source-record/evidence locators on guest/public cards.
  if (/[\\/:]/.test(trimmed) || trimmed.includes('..') || /\.json$/i.test(trimmed)) return false;
  return true;
}

export function sanitizePublicMetricProvenance(
  raw: Record<string, {
    source?: string | null;
    provider?: string | null;
    sourceRecordId?: string | null;
    evidenceRef?: string | null;
    rawValue?: number | string | null;
    kind: 'exact' | 'source-reported-rounded' | 'computed' | 'unknown' | 'excluded';
    sourceReported?: boolean;
    method?: string | null;
    version?: string | null;
    precision?: string | null;
    confidence?: 'confirmed' | 'ambiguous' | 'unverified' | 'unknown';
  }> | undefined,
): Record<string, {
  kind: 'exact' | 'source-reported-rounded' | 'computed' | 'unknown' | 'excluded';
  provider?: string;
  sourceReported?: boolean;
  method?: string;
  version?: string;
  precision?: string;
  confidence?: 'confirmed' | 'ambiguous' | 'unverified' | 'unknown';
}> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const sanitized: Record<string, {
    kind: 'exact' | 'source-reported-rounded' | 'computed' | 'unknown' | 'excluded';
    provider?: string;
    sourceReported?: boolean;
    method?: string;
    version?: string;
    precision?: string;
    confidence?: 'confirmed' | 'ambiguous' | 'unverified' | 'unknown';
  }> = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (!PUBLIC_PROVENANCE_KEYS.has(key) || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (!PUBLIC_PROVENANCE_KINDS.has(entry.kind)) continue;
    const out: {
      kind: 'exact' | 'source-reported-rounded' | 'computed' | 'unknown' | 'excluded';
      provider?: string;
      sourceReported?: boolean;
      method?: string;
      version?: string;
      precision?: string;
      confidence?: 'confirmed' | 'ambiguous' | 'unverified' | 'unknown';
    } = { kind: entry.kind };
    if (isSafePublicLabel(entry.provider)) out.provider = entry.provider.trim();
    if (typeof entry.sourceReported === 'boolean') out.sourceReported = entry.sourceReported;
    if (isSafePublicLabel(entry.method)) out.method = entry.method.trim();
    if (isSafePublicLabel(entry.version)) out.version = entry.version.trim();
    if (isSafePublicLabel(entry.precision)) out.precision = entry.precision.trim();
    if (entry.confidence && PUBLIC_PROVENANCE_CONFIDENCES.has(entry.confidence)) out.confidence = entry.confidence;
    sanitized[key] = out;
  }
  return Object.keys(sanitized).length > 0 ? sanitized : undefined;
}

export function projectPlayerStats(stats: PlayerMatchStatistics & {
  adr?: number | null;
  hsPercent?: number | null;
  kastPercent?: number | null;
  ratingVersion?: string | null;
  shotsFired?: number | null;
  shotsHit?: number | null;
  sAccPercent?: number | null;
  metricProvenance?: Record<string, {
    source?: string | null;
    provider?: string | null;
    sourceRecordId?: string | null;
    evidenceRef?: string | null;
    rawValue?: number | string | null;
    kind: 'exact' | 'source-reported-rounded' | 'computed' | 'unknown' | 'excluded';
    sourceReported?: boolean;
    method?: string | null;
    version?: string | null;
    precision?: string | null;
    confidence?: 'confirmed' | 'ambiguous' | 'unverified' | 'unknown';
  }>;
}) {
  const hasKills = typeof stats.kills === 'number' && Number.isFinite(stats.kills);
  const hasDeaths = typeof stats.deaths === 'number' && Number.isFinite(stats.deaths);
  const sAccProv = stats.metricProvenance?.sAcc;
  const sAccAllowed = !sAccProv || (sAccProv.confidence !== 'unverified' && sAccProv.confidence !== 'ambiguous' && sAccProv.kind !== 'excluded');
  const ratingObj = stats.rating as { value?: number; version?: string | null } | undefined;
  const ratingVersion = typeof ratingObj?.version === 'string' && ratingObj.version.length > 0
    ? ratingObj.version
    : typeof stats.ratingVersion === 'string' && stats.ratingVersion.length > 0
      ? stats.ratingVersion
      : null;
  const publicProvenance = sanitizePublicMetricProvenance(stats.metricProvenance);
  return {
    kills: hasKills ? stats.kills! : null,
    deaths: hasDeaths ? stats.deaths! : null,
    assists: typeof stats.assists === 'number' && Number.isFinite(stats.assists) ? stats.assists : null,
    damage: typeof stats.damage === 'number' && Number.isFinite(stats.damage) ? stats.damage : null,
    roundsPlayed: typeof stats.roundsPlayed === 'number' && Number.isFinite(stats.roundsPlayed) ? stats.roundsPlayed : null,
    headshotKills: typeof stats.headshotKills === 'number' && Number.isFinite(stats.headshotKills) ? stats.headshotKills : null,
    plusMinus: hasKills && hasDeaths ? stats.kills! - stats.deaths! : null,
    kast: stats.kast && stats.kast.denominator > 0
      ? { status: 'confirmed' as const, numerator: stats.kast.numerator, denominator: stats.kast.denominator, coverage: 'incomplete' as const }
      : { status: 'unknown' as const },
    rating: ratingObj && typeof ratingObj.value === 'number' && Number.isFinite(ratingObj.value)
      ? { status: 'confirmed' as const, value: ratingObj.value, ...(ratingVersion ? { version: ratingVersion } : {}), coverage: 'incomplete' as const }
      : { status: 'unknown' as const },
    accuracy: stats.accuracy && stats.accuracy.denominator > 0
      ? { status: 'confirmed' as const, numerator: stats.accuracy.numerator, denominator: stats.accuracy.denominator, coverage: 'incomplete' as const }
      : { status: 'unknown' as const },
    ...(typeof stats.adr === 'number' && Number.isFinite(stats.adr) && stats.adr >= 0 ? { adr: stats.adr } : {}),
    ...(typeof stats.hsPercent === 'number' && Number.isFinite(stats.hsPercent) && stats.hsPercent >= 0 && stats.hsPercent <= 100 ? { hsPercent: stats.hsPercent } : {}),
    ...(typeof stats.kastPercent === 'number' && Number.isFinite(stats.kastPercent) && stats.kastPercent >= 0 && stats.kastPercent <= 100 ? { kastPercent: stats.kastPercent } : {}),
    ...(typeof stats.shotsFired === 'number' && Number.isSafeInteger(stats.shotsFired) && stats.shotsFired >= 0 ? { shotsFired: stats.shotsFired } : {}),
    ...(typeof stats.shotsHit === 'number' && Number.isSafeInteger(stats.shotsHit) && stats.shotsHit >= 0 ? { shotsHit: stats.shotsHit } : {}),
    ...(sAccAllowed && typeof stats.sAccPercent === 'number' && Number.isFinite(stats.sAccPercent) && stats.sAccPercent >= 0 && stats.sAccPercent <= 100 ? { sAccPercent: stats.sAccPercent } : {}),
    ...(publicProvenance ? { metricProvenance: publicProvenance } : {}),
  };
}

function projectMatchFields(
  record: CanonicalMatchReadRecord,
  membersByPersonRef: ReadonlyMap<string, PublicMember>,
  includeParticipants: boolean,
): MatchProjectionDto {
  const output: MatchProjectionDto = {};
  const outcome: MatchOutcome = record.outcome;
  if (outcome === 'win' || outcome === 'draw' || outcome === 'loss' || outcome === 'unknown') output.result = outcome;
  if (record.completeness === 'complete' || record.completeness === 'incomplete') output.completeness = record.completeness;
  if (record.map?.status === 'confirmed' && typeof record.map.value === 'string' && record.map.value.length > 0 && record.map.value.length <= 80) {
    output.map = { status: 'confirmed', name: record.map.value };
  } else if (record.map?.status === 'unknown') {
    output.map = { status: 'unknown' };
  }
  const date = projectDate(record);
  if (date) output.matchDate = date;
  if (record.format?.status === 'confirmed' && typeof record.format.value === 'string' && record.format.value.length <= 40) {
    output.matchFormat = record.format.value;
  }
  const teamSideIndex = new Map<string, 0 | 1>();
  if (record.teams?.status === 'confirmed' && record.teams.value.length === 2) {
    const [a, b] = record.teams.value;
    if (a && b) {
      teamSideIndex.set(a.teamId, 0);
      teamSideIndex.set(b.teamId, 1);
      output.composition = {
        status: 'confirmed',
        sides: [{ participantCount: a.rosterSize }, { participantCount: b.rosterSize }],
      };
      output.teams = {
        status: 'confirmed',
        sides: [
          { name: a.displayName?.status === 'confirmed' ? a.displayName.value : null },
          { name: b.displayName?.status === 'confirmed' ? b.displayName.value : null },
        ],
      };
    }
  } else if (record.teams?.status === 'unknown') {
    output.composition = { status: 'unknown' };
    output.teams = { status: 'unknown' };
  }
  if (record.score?.status === 'confirmed' && record.score.sides.length === 2) {
    const [s0, s1] = record.score.sides;
    if (s0 && s1) {
      const madSide = record.concession?.status === 'confirmed' ? teamSideIndex.get(record.concession.teamId) : undefined;
      output.score = {
        status: 'confirmed',
        sides: [{ score: s0.score }, { score: s1.score }],
        ...(madSide === 0 || madSide === 1 ? { madSide } : {}),
      };
    }
  } else if (record.score?.status === 'unknown') {
    output.score = { status: 'unknown' };
  }
  if (record.concession?.status === 'confirmed') output.concession = 'confirmed';
  if (includeParticipants && Array.isArray(record.participants)) {
    output.participants = record.participants.map(participant => {
      const member = participant.identityStatus === 'confirmed' && participant.personId
        ? membersByPersonRef.get(participant.personId)
        : undefined;
      const side = participant.teamAssignment === 'confirmed' && participant.teamId
        ? (teamSideIndex.get(participant.teamId) ?? null)
        : null;
      const kind: 'member' | 'external' | 'unknown' = participant.membershipAtMatch === 'confirmed'
        ? 'member'
        : participant.membershipAtMatch === 'not_member' ? 'external' : 'unknown';
      const row: NonNullable<MatchProjectionDto['participants']>[number] = { side, kind };
      // Only expose nickname/profileRef for active, non-restricted MAD roster members.
      if (member) {
        row.profileRef = member.profileRef;
        row.currentMadNickname = member.nickname;
        row.organizationRole = member.role;
      }
      if (participant.matchNickname?.status === 'confirmed' && (member || kind === 'external')) {
        row.matchNickname = participant.matchNickname.value;
      }
      if (participant.statistics && (member || kind === 'external')) {
        row.statistics = projectPlayerStats(participant.statistics);
      }
      return row;
    });
  }
  return output;
}

function decodeCanonicalRow(recordJson: string | null): CanonicalMatchReadRecord | null {
  if (!recordJson) return null;
  try {
    const parsed: unknown = JSON.parse(recordJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as CanonicalMatchReadRecord;
    return record.matchId && record.revision ? record : null;
  } catch {
    return null;
  }
}

function encodePreviewCursor(payload: { v: number; f: string; o: number }): string {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return 'pcur-' + btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decodePreviewCursor(token: string): { v: number; f: string; o: number } | null {
  if (!token.startsWith('pcur-') || token.length > 512) return null;
  try {
    const padded = token.slice(5).replaceAll('-', '+').replaceAll('_', '/');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    if (!Number.isSafeInteger(parsed.v) || Number(parsed.v) < 0) return null;
    if (typeof parsed.f !== 'string') return null;
    if (!Number.isSafeInteger(parsed.o) || Number(parsed.o) < 0) return null;
    return { v: Number(parsed.v), f: parsed.f, o: Number(parsed.o) };
  } catch {
    return null;
  }
}

function parseListQuery(url: URL): { limit: number; cursor: string | null; map?: string; outcome?: string; from?: string; to?: string } | { error: 'invalid_query' | 'invalid_cursor' } {
  const allowed = new Set(['limit', 'cursor', 'map', 'outcome', 'from', 'to']);
  for (const key of url.searchParams.keys()) if (!allowed.has(key)) return { error: 'invalid_query' };
  const limits = url.searchParams.getAll('limit');
  const cursors = url.searchParams.getAll('cursor');
  const maps = url.searchParams.getAll('map');
  const outcomes = url.searchParams.getAll('outcome');
  const froms = url.searchParams.getAll('from');
  const tos = url.searchParams.getAll('to');
  if (limits.length !== 1 || !/^[1-9][0-9]*$/.test(limits[0]!)) return { error: 'invalid_query' };
  const limit = Number(limits[0]);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return { error: 'invalid_query' };
  if (cursors.length > 1 || (cursors.length === 1 && (cursors[0]!.length === 0 || cursors[0]!.length > 512))) return { error: 'invalid_cursor' };
  if (maps.length > 1 || outcomes.length > 1 || froms.length > 1 || tos.length > 1) return { error: 'invalid_query' };
  const map = maps[0]?.trim().toLowerCase();
  const outcome = outcomes[0];
  const from = froms[0];
  const to = tos[0];
  if ((map && map.length > 80) || (outcome !== undefined && !['all', 'win', 'draw', 'loss', 'unknown'].includes(outcome))) return { error: 'invalid_query' };
  if ((from === undefined) !== (to === undefined)
    || (from !== undefined && (!validCalendarDay(from) || !validCalendarDay(to!) || from >= to!))) return { error: 'invalid_query' };
  return {
    limit,
    cursor: cursors.length === 1 ? cursors[0]! : null,
    ...(map ? { map } : {}),
    ...(outcome && outcome !== 'all' ? { outcome } : {}),
    ...(from === undefined ? {} : { from, to }),
  };
}

type StatsScopeMode = 'all' | 'historical' | 'strict';

function recordMatchesScope(record: CanonicalMatchReadRecord, scope: StatsScopeMode): boolean {
  if (scope === 'strict') return record.statisticalScope === 'eligible';
  if (scope === 'historical') {
    const h = (record as { historicalEligibility?: unknown }).historicalEligibility;
    return h === 'eligible' || h === 'eligible-historical';
  }
  return true;
}

function participantOutcome(
  record: CanonicalMatchReadRecord,
  participant: CanonicalMatchReadRecord['participants'][number] | undefined,
): 'win' | 'draw' | 'loss' | 'unknown' {
  const individual = (participant as { result?: unknown } | undefined)?.result;
  if (individual === 'win' || individual === 'draw' || individual === 'loss') return individual;
  const opposing = (record as { opposingResults?: unknown }).opposingResults === true;
  if (!opposing && (record.outcome === 'win' || record.outcome === 'draw' || record.outcome === 'loss')) {
    return record.outcome;
  }
  return 'unknown';
}

function parsePeriodQuery(url: URL): { period: MatchProfilePeriod; scope: StatsScopeMode; from?: string; to?: string } | null {
  const allowed = new Set(['period', 'from', 'to', 'scope']);
  for (const key of url.searchParams.keys()) if (!allowed.has(key)) return null;
  const periods = url.searchParams.getAll('period');
  const froms = url.searchParams.getAll('from');
  const tos = url.searchParams.getAll('to');
  const scopes = url.searchParams.getAll('scope');
  if (periods.length > 1 || froms.length > 1 || tos.length > 1 || scopes.length > 1) return null;
  const period = periods[0] ?? 'all';
  const scope = scopes[0] ?? 'all';
  const from = froms[0];
  const to = tos[0];
  if (!['all', 'current-month', 'current-year', 'custom'].includes(period)
    || !['all', 'historical', 'strict'].includes(scope)
    || (from !== undefined && !validCalendarDay(from))
    || (to !== undefined && !validCalendarDay(to))
    || (period === 'custom' ? from === undefined || to === undefined || from >= to : from !== undefined || to !== undefined)) return null;
  return {
    period: period as MatchProfilePeriod,
    scope: scope as StatsScopeMode,
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
  };
}

function buildFilterClause(query: { map?: string; outcome?: string; from?: string; to?: string }): { sql: string; values: unknown[]; key: string } {
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (query.map !== undefined) {
    conditions.push(`json_extract(m.record_json, '$.map.status') = 'confirmed' AND instr(lower(json_extract(m.record_json, '$.map.value')), ?) > 0`);
    values.push(query.map);
  }
  if (query.outcome !== undefined) {
    conditions.push(`json_extract(m.record_json, '$.outcome') = ?`);
    values.push(query.outcome);
  }
  if (query.from !== undefined && query.to !== undefined) {
    const bounds = kyivCalendarRangeBounds(query.from, query.to);
    if (!bounds) throw new Error('invalid_query');
    const dateStatus = `COALESCE(json_extract(m.record_json, '$.matchDate.status'), json_extract(m.record_json, '$.playedAt.status'))`;
    const datePrecision = `COALESCE(json_extract(m.record_json, '$.matchDate.precision'), CASE WHEN json_extract(m.record_json, '$.playedAt.status') = 'confirmed' THEN 'date-time' END)`;
    const dateTime = `(${datePrecision} = 'date-time' AND m.date_sort_key >= ? AND m.date_sort_key < ?)`;
    const day = `((${datePrecision} = 'day') AND json_extract(m.record_json, '$.matchDate.day') >= ? AND date(json_extract(m.record_json, '$.matchDate.day'), '+1 day') <= ?)`;
    const monthStart = `date(json_extract(m.record_json, '$.matchDate.month') || '-01')`;
    const month = `((${datePrecision} = 'month') AND ${monthStart} >= ? AND date(${monthStart}, '+1 month') <= ?)`;
    const yearStart = `date(printf('%04d-01-01', json_extract(m.record_json, '$.matchDate.year')))`;
    const year = `((${datePrecision} = 'year') AND ${yearStart} >= ? AND date(${yearStart}, '+1 year') <= ?)`;
    conditions.push(`(${dateStatus} = 'confirmed' AND (${dateTime} OR ${day} OR ${month} OR ${year}))`);
    values.push(Date.parse(bounds.from), Date.parse(bounds.to), query.from, query.to, query.from, query.to, query.from, query.to);
  }
  const key = JSON.stringify([query.map ?? null, query.outcome ?? null, query.from ?? null, query.to ?? null]);
  return { sql: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', values, key };
}

async function buildProfileResponse(
  env: PreviewEnvironment,
  profileRef: string,
  rangeQuery: { period: MatchProfilePeriod; scope: StatsScopeMode; from?: string; to?: string },
): Promise<Response> {
  if (!env.DB) return privateJson({ error: 'unavailable' }, 503);
  const members = await readPublicRoster(env);
  const member = members.find(item => item.profileRef === profileRef);
  if (!member) return privateJson({ error: 'not_found' }, 404);
  const range = resolvePeriodRange(rangeQuery.period, rangeQuery.from, rangeQuery.to);
  if (range === 'invalid') return privateJson({ error: 'invalid_query' }, 400);
  const viewRevision = await readViewRevision(env.DB);
  const projectionContext = await opaqueProjectionContext(viewRevision);

  const { results } = await env.DB.prepare(`
    SELECT m.record_json
    FROM match_participations AS p
    JOIN match_canonical_records AS m ON m.match_id = p.match_id
    WHERE p.person_id = ?
    ORDER BY m.date_sort_key DESC, m.match_id COLLATE BINARY ASC
  `).bind(member.personRef).all<{ record_json: string | null }>();

  const history: NonNullable<RosterProfileResponseDto['history']>[number][] = [];
  const statInputs: Parameters<typeof aggregateMatchStatistics>[0][number][] = [];
  const seenMatches = new Set<string>();
  let eligibleMatches = 0;
  let wins = 0;
  let draws = 0;
  let losses = 0;
  let unknownOutcomes = 0;

  for (const row of results) {
    const record = decodeCanonicalRow(row.record_json);
    if (!record || seenMatches.has(record.matchId)) continue;
    seenMatches.add(record.matchId);
    if (classifyDateInRange(record, range) !== 'in') continue;
    if (!recordMatchesScope(record, rangeQuery.scope)) continue;
    const participant = record.participants.find(item => item.identityStatus === 'confirmed' && item.personId === member.personRef);
    const resolvedOutcome = participantOutcome(record, participant);
    const date = projectDate(record);
    const map = record.map?.status === 'confirmed'
      ? { status: 'confirmed' as const, name: record.map.value }
      : record.map?.status === 'unknown' ? { status: 'unknown' as const } : undefined;
    history.push({
      cardRef: await opaqueMatchRef(record.matchId),
      ...(date ? { date } : {}),
      result: resolvedOutcome,
      ...(map ? { map } : {}),
    });
    eligibleMatches += 1;
    if (resolvedOutcome === 'win') wins += 1;
    else if (resolvedOutcome === 'draw') draws += 1;
    else if (resolvedOutcome === 'loss') losses += 1;
    else unknownOutcomes += 1;
    statInputs.push({
      canonicalMatchId: record.matchId,
      revision: record.revision,
      outcome: resolvedOutcome,
      eligible: true,
      completeness: record.completeness,
      statistics: participant?.statistics ?? {},
    });
  }

  const aggregated = aggregateMatchStatistics(statInputs);
  const knownOutcomeMatches = wins + draws + losses;
  let killsMatches = 0;
  let deathsMatches = 0;
  let assistsMatches = 0;
  let kdPairedMatches = 0;
  let kdPairedKills = 0;
  let kdPairedDeaths = 0;
  let observedAdrMatches = 0;
  let observedHsMatches = 0;
  let observedKastMatches = 0;
  let observedRatingMatches = 0;
  let observedSAccMatches = 0;
  for (const item of statInputs) {
    const s = item.statistics as Record<string, unknown>;
    const k = typeof s.kills === 'number' && Number.isSafeInteger(s.kills) && s.kills >= 0 ? s.kills : null;
    const d = typeof s.deaths === 'number' && Number.isSafeInteger(s.deaths) && s.deaths >= 0 ? s.deaths : null;
    const a = typeof s.assists === 'number' && Number.isSafeInteger(s.assists) && s.assists >= 0 ? s.assists : null;
    if (k !== null) killsMatches += 1;
    if (d !== null) deathsMatches += 1;
    if (a !== null) assistsMatches += 1;
    if (k !== null && d !== null) {
      kdPairedMatches += 1;
      kdPairedKills += k;
      kdPairedDeaths += d;
    }
    const hasPrimaryAdr = typeof s.damage === 'number' && Number.isFinite(s.damage) && s.damage >= 0
      && typeof s.roundsPlayed === 'number' && Number.isFinite(s.roundsPlayed) && s.roundsPlayed > 0;
    if ((typeof s.adr === 'number' && Number.isFinite(s.adr) && s.adr >= 0) || hasPrimaryAdr) observedAdrMatches += 1;
    const hasPrimaryHs = typeof s.headshotKills === 'number' && Number.isFinite(s.headshotKills) && s.headshotKills >= 0
      && k !== null && k > 0;
    if ((typeof s.hsPercent === 'number' && Number.isFinite(s.hsPercent) && s.hsPercent >= 0 && s.hsPercent <= 100) || hasPrimaryHs) observedHsMatches += 1;
    const hasPrimaryKast = !!(s.kast && typeof s.kast === 'object' && typeof (s.kast as { denominator?: unknown }).denominator === 'number' && (s.kast as { denominator: number }).denominator > 0);
    if ((typeof s.kastPercent === 'number' && Number.isFinite(s.kastPercent) && s.kastPercent >= 0 && s.kastPercent <= 100) || hasPrimaryKast) observedKastMatches += 1;
    if (s.rating && typeof s.rating === 'object' && typeof (s.rating as { value?: unknown }).value === 'number' && Number.isFinite((s.rating as { value: number }).value)) observedRatingMatches += 1;
    const prov = s.metricProvenance as { sAcc?: { confidence?: string; kind?: string } } | undefined;
    const sAccAllowed = !prov?.sAcc || (prov.sAcc.confidence !== 'unverified' && prov.sAcc.confidence !== 'ambiguous' && prov.sAcc.kind !== 'excluded');
    if (sAccAllowed && typeof s.sAccPercent === 'number' && Number.isFinite(s.sAccPercent) && s.sAccPercent >= 0 && s.sAccPercent <= 100) observedSAccMatches += 1;
  }
  const body: RosterProfileResponseDto = {
    projectionContext,
    nickname: member.nickname,
    role: member.role,
    history,
    statistics: {
      matches: aggregated.matches,
      wins: aggregated.wins,
      draws: aggregated.draws,
      losses: aggregated.losses,
      kills: aggregated.kills,
      deaths: aggregated.deaths,
      assists: aggregated.assists,
      plusMinus: aggregated.plusMinus,
      plusMinusCoverage: aggregated.plusMinusCoverage,
      kd: aggregated.kd,
      adr: aggregated.adr,
      headshotPercent: aggregated.headshotPercent,
      winPercent: aggregated.winPercent,
      kast: aggregated.kast,
      rating: aggregated.rating.status === 'confirmed'
        ? { status: 'confirmed', value: aggregated.rating.value, coverage: aggregated.rating.coverage }
        : { status: 'unknown' },
      accuracy: aggregated.accuracy,
      completeness: aggregated.completeness,
      wrapped: {
        eligibleMatches,
        knownOutcomeMatches,
        unknownOutcomeMatches: unknownOutcomes,
        confirmedOutcomes: { wins, draws, losses },
        winPercent: knownOutcomeMatches > 0 ? (100 * wins) / knownOutcomeMatches : null,
        coverage: 'unknown',
      },
      sampleCoverage: {
        totalMatches: eligibleMatches,
        killsMatches,
        deathsMatches,
        assistsMatches,
        kdPairedMatches,
        kdPairedKills,
        kdPairedDeaths,
        knownOutcomeMatches,
        unknownOutcomeMatches: unknownOutcomes,
        observedAdrMatches,
        observedHsMatches,
        observedKastMatches,
        observedRatingMatches,
        observedSAccMatches,
      },
    },
  };
  return privateJson(body, 200);
}

async function publicRosterApi(request: Request, path: string, env: PreviewEnvironment): Promise<Response> {
  try {
    if (path === '/api/roster') {
      if (!env.DB) throw new Error('unavailable');
      const items = (await readPublicRoster(env)).map(({ profileRef, nickname, role }) => ({ profileRef, nickname, role }));
      const projectionContext = await opaqueProjectionContext(await readViewRevision(env.DB));
      return privateJson({ projectionContext, items }, 200);
    }
    const url = new URL(request.url);
    const range = parsePeriodQuery(url);
    if (!range) return privateJson({ error: 'invalid_query' }, 400);
    const profileRef = path.slice('/api/roster/profiles/'.length);
    return await buildProfileResponse(env, profileRef, range);
  } catch {
    return privateJson({ error: 'unavailable' }, 503);
  }
}

async function publicMatchesListApi(request: Request, env: PreviewEnvironment): Promise<Response> {
  try {
    if (!env.DB) throw new Error('unavailable');
    await assertRecoveryGateOpen(env.DB);
    const query = parseListQuery(new URL(request.url));
    if ('error' in query) return privateJson({ error: query.error }, 400);
    const viewRevision = await readViewRevision(env.DB);
    const filter = buildFilterClause(query);
    let offset = 0;
    if (query.cursor !== null) {
      const decoded = decodePreviewCursor(query.cursor);
      if (!decoded) return privateJson({ error: 'invalid_cursor' }, 400);
      if (decoded.v !== viewRevision || decoded.f !== filter.key) return privateJson({ error: 'stale_cursor' }, 409);
      offset = decoded.o;
    }
    const members = await readPublicRoster(env);
    const membersByPersonRef = new Map(members.map(m => [m.personRef, m]));
    const { results } = await env.DB.prepare(`
      SELECT m.match_id, m.revision, m.record_json
      FROM match_canonical_records AS m
      ${filter.sql}
      ORDER BY m.date_sort_key DESC, m.match_id COLLATE BINARY ASC
      LIMIT ? OFFSET ?
    `).bind(...filter.values, query.limit + 1, offset).all<{ match_id: string; revision: string; record_json: string | null }>();
    const hasMore = results.length > query.limit;
    const pageRows = results.slice(0, query.limit);
    const items: MatchListItemDto[] = [];
    for (const row of pageRows) {
      const record = decodeCanonicalRow(row.record_json);
      if (!record) continue;
      items.push({
        cardRef: await opaqueMatchRef(row.match_id),
        revision: row.revision,
        ...projectMatchFields(record, membersByPersonRef, false),
      });
    }
    const projectionContext = await opaqueProjectionContext(viewRevision);
    const nextCursor = hasMore ? encodePreviewCursor({ v: viewRevision, f: filter.key, o: offset + pageRows.length }) : null;
    const body: MatchListResponseDto = { projectionContext, items, nextCursor };
    return privateJson(body, 200);
  } catch {
    return privateJson({ error: 'unavailable' }, 503);
  }
}

async function publicMatchCardApi(cardRef: string, env: PreviewEnvironment): Promise<Response> {
  try {
    if (!env.DB) throw new Error('unavailable');
    await assertRecoveryGateOpen(env.DB);
    let matchedId: string | null = null;
    try {
      const refRow = await env.DB.prepare(
        "SELECT entity_id FROM match_opaque_references WHERE reference_kind = 'match' AND reference = ?",
      ).bind(cardRef).first<{ entity_id: string }>();
      if (refRow?.entity_id) matchedId = refRow.entity_id;
    } catch {
      // Safe fallback when match_opaque_references is unavailable or empty before backfill.
    }
    if (!matchedId) {
      const idRows = await env.DB.prepare('SELECT match_id FROM match_canonical_records').all<{ match_id: string }>();
      for (const row of idRows.results) {
        if (await opaqueMatchRef(row.match_id) === cardRef) {
          matchedId = row.match_id;
          break;
        }
      }
    }
    if (!matchedId) return privateJson({ error: 'not_found' }, 404);
    const row = await env.DB.prepare('SELECT match_id, revision, record_json FROM match_canonical_records WHERE match_id = ?')
      .bind(matchedId).first<{ match_id: string; revision: string; record_json: string | null }>();
    const record = row ? decodeCanonicalRow(row.record_json) : null;
    if (!row || !record) return privateJson({ error: 'not_found' }, 404);
    const members = await readPublicRoster(env);
    const membersByPersonRef = new Map(members.map(m => [m.personRef, m]));
    const projectionContext = await opaqueProjectionContext(await readViewRevision(env.DB));
    const body: MatchCardResponseDto = {
      projectionContext,
      revision: row.revision,
      ...projectMatchFields(record, membersByPersonRef, true),
    };
    return privateJson(body, 200);
  } catch {
    return privateJson({ error: 'unavailable' }, 503);
  }
}

async function publicMatchesSummaryApi(request: Request, env: PreviewEnvironment): Promise<Response> {
  try {
    if (!env.DB) throw new Error('unavailable');
    await assertRecoveryGateOpen(env.DB);
    const query = parsePeriodQuery(new URL(request.url));
    if (!query) return privateJson({ error: 'invalid_query' }, 400);
    const range = resolvePeriodRange(query.period, query.from, query.to);
    if (range === 'invalid') return privateJson({ error: 'invalid_query' }, 400);
    const members = await readPublicRoster(env);
    const membersByPersonRef = new Map(members.map(m => [m.personRef, m]));
    const recordQuery = await summaryRecordQuery(env.DB, range, query.scope);
    const { results } = await env.DB.prepare(recordQuery.sql).bind(...recordQuery.values).all<{ record_json: string | null }>();

    let eligibleMatches = 0;
    let dateUncertainMatches = 0;
    let wins = 0;
    let draws = 0;
    let losses = 0;
    let unknownOutcomeMatches = 0;
    let maxKills = -1;
    const maxHolders = new Set<string>();
    const pairMatches: ChemistryPairAccumulator = new Map();

    const seenMatches = new Set<string>();
    for (const row of results) {
      const record = decodeCanonicalRow(row.record_json);
      if (!record || seenMatches.has(record.matchId)) continue;
      seenMatches.add(record.matchId);
      if (!recordMatchesScope(record, query.scope)) continue;
      const placement = classifyDateInRange(record, range);
      if (placement === 'out') continue;
      if (placement === 'uncertain') {
        dateUncertainMatches += 1;
        continue;
      }
      eligibleMatches += 1;
      const opposing = (record as { opposingResults?: unknown }).opposingResults === true;
      const resolvedOutcome: MatchOutcome = !opposing && (record.outcome === 'win' || record.outcome === 'draw' || record.outcome === 'loss')
        ? record.outcome
        : 'unknown';
      if (resolvedOutcome === 'win') wins += 1;
      else if (resolvedOutcome === 'draw') draws += 1;
      else if (resolvedOutcome === 'loss') losses += 1;
      else unknownOutcomeMatches += 1;

      if (record.statisticalScope === 'eligible') {
        accumulateChemistryPairs(
          pairMatches,
          record.matchId,
          resolvedOutcome,
          record.participants.map(participant => {
            const publicMember = participant.identityStatus === 'confirmed' && participant.personId
              ? membersByPersonRef.get(participant.personId)
              : undefined;
            return {
              personId: participant.personId ?? null,
              identityStatus: participant.identityStatus,
              membershipAtMatch: participant.membershipAtMatch,
              teamAssignment: participant.teamAssignment,
              teamId: participant.teamId ?? null,
              displayName: publicMember?.nickname ?? null,
            };
          }),
        );
      }

      for (const participant of record.participants) {
        const kills = participant.statistics?.kills;
        if (typeof kills !== 'number' || !Number.isSafeInteger(kills) || kills < 0) continue;
        const member = participant.identityStatus === 'confirmed' && participant.personId
          ? membersByPersonRef.get(participant.personId)
          : undefined;
        if (!member) continue;
        if (kills > maxKills) {
          maxKills = kills;
          maxHolders.clear();
          maxHolders.add(member.nickname);
        } else if (kills === maxKills) {
          maxHolders.add(member.nickname);
        }
      }
    }

    const knownOutcomeMatches = wins + draws + losses;
    const chemistry = finalizeChemistryPairs(pairMatches);
    const body: MatchArchiveSummaryDto = {
      period: query.period,
      ...(query.period === 'custom' ? { from: query.from!, to: query.to! } : {}),
      dateUncertainMatches,
      eligibleMatches,
      knownOutcomeMatches,
      unknownOutcomeMatches,
      confirmedOutcomes: { wins, draws, losses },
      winPercent: knownOutcomeMatches > 0 ? (100 * wins) / knownOutcomeMatches : null,
      metrics: { kd: 'unknown', adr: 'unknown', headshotPercent: 'unknown', rating: 'unknown' },
      coverage: 'unknown',
      maximumKills: maxKills >= 0 && maxHolders.size > 0
        ? { status: 'confirmed', kills: maxKills, holders: [...maxHolders].sort(), coverage: 'unknown' }
        : { status: 'unknown' },
      chemistry,
    };
    return privateJson(body, 200);
  } catch {
    return privateJson({ error: 'unavailable' }, 503);
  }
}

async function publicMatchesCoverageApi(env: PreviewEnvironment): Promise<Response> {
  try {
    if (!env.DB) throw new Error('unavailable');
    await assertRecoveryGateOpen(env.DB);
    let canonical: {
      canonicalMatches: number | null;
      canonicalIncompleteMatches: number | null;
      eligibleMatches: number | null;
      unknownScopeMatches: number | null;
    } | null = null;
    try {
      canonical = await env.DB.prepare(`
        SELECT
          COUNT(*) AS canonicalMatches,
          SUM(CASE WHEN completeness = 'incomplete' THEN 1 ELSE 0 END) AS canonicalIncompleteMatches,
          SUM(CASE WHEN statistical_scope = 'eligible' THEN 1 ELSE 0 END) AS eligibleMatches,
          SUM(CASE WHEN statistical_scope = 'unknown' THEN 1 ELSE 0 END) AS unknownScopeMatches
        FROM match_canonical_records
      `).first();
    } catch {
      canonical = await env.DB.prepare(`
        SELECT
          COUNT(*) AS canonicalMatches,
          SUM(CASE WHEN json_extract(record_json, '$.completeness') = 'incomplete' THEN 1 ELSE 0 END) AS canonicalIncompleteMatches,
          SUM(CASE WHEN json_extract(record_json, '$.statisticalScope') = 'eligible' THEN 1 ELSE 0 END) AS eligibleMatches,
          SUM(CASE WHEN json_extract(record_json, '$.statisticalScope') = 'unknown' THEN 1 ELSE 0 END) AS unknownScopeMatches
        FROM match_canonical_records
      `).first();
    }
    const quarantined = await env.DB.prepare(`
      SELECT COUNT(*) AS quarantinedMatches
      FROM match_import_receipts AS original_quarantine
      WHERE original_quarantine.disposition = 'quarantined'
        AND NOT EXISTS (
          SELECT 1
          FROM match_import_receipts AS recovery_receipt
          JOIN match_source_associations AS recovery_association
            ON recovery_association.source_id = recovery_receipt.source_id
            AND recovery_association.source_record_id = recovery_receipt.source_record_id
            AND recovery_association.source_record_version = recovery_receipt.source_record_version
            AND recovery_association.payload_digest = recovery_receipt.payload_digest
          JOIN match_canonical_records AS current_canonical
            ON current_canonical.match_id = recovery_association.match_id
            AND current_canonical.revision = recovery_receipt.payload_digest
          WHERE recovery_receipt.source_id = original_quarantine.source_id
            AND recovery_receipt.source_record_id = original_quarantine.source_record_id
            AND recovery_receipt.disposition IN ('accepted', 'incomplete')
            AND recovery_receipt.source_record_version LIKE 'recovery-v1:sha256:%'
        )
    `).first<{ quarantinedMatches: number | null }>();
    const canonicalMatches = Number(canonical?.canonicalMatches ?? 0);
    const canonicalIncompleteMatches = Number(canonical?.canonicalIncompleteMatches ?? 0);
    const eligibleMatches = Number(canonical?.eligibleMatches ?? 0);
    const unknownScopeMatches = Number(canonical?.unknownScopeMatches ?? 0);
    const quarantinedMatches = Number(quarantined?.quarantinedMatches ?? 0);
    return privateJson({
      canonicalMatches,
      canonicalIncompleteMatches,
      quarantinedMatches,
      eligibleMatches,
      unknownScopeMatches,
      coverage: canonicalIncompleteMatches > 0 || unknownScopeMatches > 0 || quarantinedMatches > 0
        ? 'incomplete'
        : canonicalMatches > 0 ? 'complete' : 'unknown',
    }, 200);
  } catch {
    return privateJson({ error: 'unavailable' }, 503);
  }
}

// Resolve only public profile images, never return account identifiers or upstream pages.
function steamAvatarUrl(raw: string): URL | null {
  try {
    const url = new URL(raw.replace(/^http:\/\//i, 'https://'));
    if (url.username || url.password || url.port || url.search || url.hash || url.protocol !== 'https:'
      || !['avatars.steamstatic.com', 'avatars.akamai.steamstatic.com', 'avatars.cloudflare.steamstatic.com', 'avatars.fastly.steamstatic.com', 'steamcdn-a.akamaihd.net', 'cdn.akamai.steamstatic.com'].includes(url.hostname)
      || !/^\/(?:steamcommunity\/public\/images\/avatars\/[0-9a-f]{2}\/)?[0-9a-f]{40}(?:_full|_medium)?\.jpg$/i.test(url.pathname)) return null;
    return url;
  } catch { return null; }
}

export async function fetchSteamAvatar(steamId: string, fetcher: typeof fetch = fetch): Promise<Response | null> {
  if (!/^[0-9]{17}$/.test(steamId)) return null;
  const base = 'https://steamcommunity.com/profiles/' + steamId;
  for (const xml of [true, false]) {
    try {
      const profile = await fetcher(base + (xml ? '?xml=1' : ''), {
        redirect: 'error', signal: AbortSignal.timeout(4500), headers: { 'user-agent': 'MAD Community Core/1.0', accept: xml ? 'application/xml,text/xml,*/*' : 'text/html' },
      });
      if (!profile.ok) continue;
      const body = await profile.text();
      if (body.length > 1_500_000) continue;
      let candidate: string | undefined;
      if (xml) {
        const identity = body.match(/<steamID64>\s*(?:<!\[CDATA\[)?\s*([0-9]{17})\s*(?:\]\]>)?\s*<\/steamID64>/i)?.[1];
        if (identity !== steamId) continue;
        candidate = body.match(/<avatarFull>\s*(?:<!\[CDATA\[)?(https?:\/\/[^\s<\]]+)(?:\]\]>)?\s*<\/avatarFull>/i)?.[1];
      } else {
        // Steam's current public HTML profile includes the profile owner's numeric ID and social preview image.
        const identity = body.match(/g_rgProfileData\s*=\s*\{[^;]*?"steamid"\s*:\s*"([0-9]{17})"/i)?.[1];
        if (identity !== steamId) continue;
        for (const tag of body.match(/<meta\b[^>]*>/gi) ?? []) {
          if (/\bproperty\s*=\s*["']og:image["']/i.test(tag)) {
            candidate = tag.match(/\bcontent\s*=\s*["']([^"']+)["']/i)?.[1];
            if (candidate) break;
          }
        }
      }
      const url = candidate && steamAvatarUrl(candidate);
      if (!url) continue;
      const response = await fetcher(url.href, { redirect: 'error', signal: AbortSignal.timeout(4500), headers: { accept: 'image/jpeg' } });
      if (!response.ok || !/^image\/jpeg\b/i.test(response.headers.get('content-type') ?? '')) continue;
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength < 4 || bytes.byteLength > 256_000 || new Uint8Array(bytes)[0] !== 255 || new Uint8Array(bytes)[1] !== 216) continue;
      return new Response(bytes, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=21600' } });
    } catch { /* Try the alternate public representation, then fall back to MAD. */ }
  }
  return null;
}

const legacyAvatarEndpoint = 'https://mad-community-core-dev.mad-community.workers.dev/api/avatars';
type AvatarLinks = Record<string, string>;

// Reuse the working MAD 2.2 collector. Only cache links for today's eligible D1 roster.
async function legacyAvatarLinks(cache: Cache | null, request: Request, eligibleIds: ReadonlySet<string>): Promise<AvatarLinks> {
  const key = new Request(new URL('/__avatar-cache-v3/legacy-links', request.url));
  const cached = await cache?.match(key).catch(() => undefined);
  if (cached) {
    try { return await cached.json<AvatarLinks>(); } catch { /* refresh */ }
  }
  try {
      const response = await fetch(legacyAvatarEndpoint, {
        redirect: 'error', signal: AbortSignal.timeout(12000), headers: { accept: 'application/json' },
      });
      if (!response.ok) return {};
      const body = await response.text();
      if (body.length > 128000) return {};
      const data: unknown = JSON.parse(body);
      if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
      const links: AvatarLinks = {};
      for (const [steamId, raw] of Object.entries(data)) {
        if (!eligibleIds.has(steamId) || typeof raw !== 'string') continue;
        const url = steamAvatarUrl(raw);
        if (url) links[steamId] = url.href;
      }
      if (Object.keys(links).length) {
        await cache?.put(key, new Response(JSON.stringify(links), { headers: {
          'content-type': 'application/json', 'cache-control': 'public, max-age=21600',
        } })).catch(() => undefined);
      }
      return links;
  } catch { return {}; }
}

async function publicAvatarApi(request: Request, env: PreviewEnvironment, profileRef: string): Promise<Response> {
  try {
    // Check current publication eligibility and Steam binding before even reading cached bytes.
    const members = await readPublicRoster(env, true);
    const member = members.find(row => row.profileRef === profileRef);
    if (!member?.steamId || !/^[0-9]{17}$/.test(member.steamId)) return privateJson({ error: 'not_found' }, 404);
    const hash = await sha256Hex(profileRef + ':' + member.steamId);
    const key = new Request(new URL('/__avatar-cache-v3/' + hash, request.url));
    const cache = await caches.open('mad-preview-avatars-v3').catch(() => null);
    const cached = await cache?.match(key).catch(() => undefined);
    if (cached) return cached;
    const eligible = new Set(members.flatMap(row => row.steamId && /^[0-9]{17}$/.test(row.steamId) ? [row.steamId] : []));
    const legacy = await legacyAvatarLinks(cache, request, eligible);
    const legacyUrl = legacy[member.steamId] && steamAvatarUrl(legacy[member.steamId]!);
    // Redirect to the public Steam image only; no Steam ID or raw roster data in the response.
    if (legacyUrl) {
      return new Response(null, { status: 302, headers: { location: legacyUrl.href } });
    }
    const avatar = await fetchSteamAvatar(member.steamId);
    const result = avatar ?? new Response(null, { status: 404, headers: { 'cache-control': 'public, max-age=600' } });
    await cache?.put(key, result.clone()).catch(() => undefined);
    return result;
  } catch { return privateJson({ error: 'unavailable' }, 503); }
}

async function fetchApi(request: Request, env: PreviewEnvironment): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const avatarRef = /^\/api\/roster\/avatars\/(preview-[0-9a-f]{64})$/.exec(path)?.[1];
  if (request.method === 'GET' && avatarRef) return publicAvatarApi(request, env, avatarRef);
  if (request.method === 'GET' && (path === '/api/roster' || /^\/api\/roster\/profiles\/preview-[0-9a-f]{64}$/.test(path))) {
    return publicRosterApi(request, path, env);
  }
  if (request.method === 'GET' && path === '/api/matches') return publicMatchesListApi(request, env);
  if (request.method === 'GET' && path === '/api/matches/coverage') return publicMatchesCoverageApi(env);
  if (request.method === 'GET' && path === '/api/matches/summary') return publicMatchesSummaryApi(request, env);
  const matchProfileRef = /^\/api\/matches\/profiles\/(preview-[0-9a-f]{64})$/.exec(path)?.[1];
  if (request.method === 'GET' && matchProfileRef) {
    try {
      const range = parsePeriodQuery(url);
      if (!range) return privateJson({ error: 'invalid_query' }, 400);
      return await buildProfileResponse(env, matchProfileRef, range);
    } catch {
      return privateJson({ error: 'unavailable' }, 503);
    }
  }
  const matchCardRef = /^\/api\/matches\/(preview-match-[0-9a-f]{64})$/.exec(path)?.[1];
  if (request.method === 'GET' && matchCardRef) return publicMatchCardApi(matchCardRef, env);
  if (path === '/api/preview/status' && request.method === 'GET') {
    try {
      if (!env.DB) throw new Error('unavailable');
      await env.DB.prepare('SELECT 1').first();
      return privateJson({ status: 'ready', preview: 'mad-30-preview' }, 200);
    } catch {
      return privateJson({ status: 'unavailable', preview: 'mad-30-preview' }, 503);
    }
  }
  return privateJson({ error: 'unavailable' }, 503);
}

function withPreviewHeaders(response: Response, env?: PreviewEnvironment): Response {
  const headers = new Headers(response.headers);
  headers.set('x-robots-tag', crawlerPolicy);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'no-referrer');
  headers.set('cache-control', 'private, no-store, no-cache, max-age=0, must-revalidate');
  const buildSha = env?.MAD_PREVIEW_BUILD_SHA;
  if (/^[0-9a-f]{40}$/.test(buildSha ?? '')) headers.set('x-mad-preview-build-sha', buildSha!);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export async function fetchPublicPreview(request: Request, env: PreviewEnvironment): Promise<Response> {
  if (!env) return withPreviewHeaders(privateJson({ error: 'unavailable' }, 503));
  const url = new URL(request.url);
  const steamAuthPath = url.pathname === '/auth/steam/start'
    || url.pathname === '/auth/steam/callback' || url.pathname === STEAM_LOGOUT_PATH;
  const isolatedAuthConfigured = env.MAD_ISOLATED_WEB_ENABLED === 'true'
    && env.MAD_PUBLIC_ORIGIN === url.origin
    && env.MAD_STEAM_START_PATH === '/auth/steam/start'
    && env.MAD_STEAM_CALLBACK_PATH === '/auth/steam/callback'
    && env.MAD_STEAM_SUCCESS_PATH === '/'
    && env.MAD_SESSION_COOKIE_NAME === '__Host-mad_session'
    && Boolean(env.DB);
  if (steamAuthPath && !isolatedAuthConfigured) {
    return withPreviewHeaders(privateJson({ error: 'unavailable' }, 503), env);
  }
  const safeReadMethod = request.method === 'GET' || request.method === 'HEAD';
  const isolatedShellPath = safeReadMethod && (url.pathname === '/' || url.pathname === '/index.html' || url.pathname.endsWith('.html'));
  const isolatedProtectedReadPath = safeReadMethod && (
    url.pathname === '/api/matches' || url.pathname.startsWith('/api/matches/')
    || url.pathname === '/api/roster' || url.pathname.startsWith('/api/roster/')
  );
  const isolatedPrivateApplicationPath = url.pathname === '/api/community-life' || url.pathname.startsWith('/api/community-life/')
    || url.pathname === '/api/admin' || url.pathname.startsWith('/api/admin/');
  const isolatedApplicationPath = isolatedShellPath || isolatedProtectedReadPath || isolatedPrivateApplicationPath || !safeReadMethod;
  if (isolatedAuthConfigured && (steamAuthPath || isolatedApplicationPath)) {
    return withPreviewHeaders(await apiWorker.fetch(request, env), env);
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') return withPreviewHeaders(privateJson({ error: 'method_not_allowed' }, 405), env);
  if (url.pathname === '/robots.txt') return withPreviewHeaders(new Response(request.method === 'HEAD' ? null : robots, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }), env);
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return withPreviewHeaders(await fetchApi(request, env), env);

  if (url.pathname === '/') url.pathname = '/public-preview.html';
  return withPreviewHeaders(await env.ASSETS.fetch(new Request(url, request)), env);
}

export default {
  fetch(request: Request, env: PreviewEnvironment): Promise<Response> {
    return fetchPublicPreview(request, env);
  },
} satisfies ExportedHandler<PreviewEnvironment>;
