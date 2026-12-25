import type { RosterListResponseDto, RosterMemberDto, RosterProfileResponseDto } from '../../../packages/contracts/src/roster-http.js';

import { isMetricRatio, isOpaqueCardRef, isOpaqueProjectionContext, isProjection } from './match-projection.ts';

export const MAD_JUNIOR_ROLE = 'MAD Junior';

/** Selects confirmed MAD Junior members strictly by canonical server-confirmed role, never by nickname. */
export function isMadJuniorMember(member: RosterMemberDto): boolean {
  return member.role === MAD_JUNIOR_ROLE;
}

export function selectRosterMembersForView(
  members: readonly RosterMemberDto[],
  mode: 'all' | 'junior',
): readonly RosterMemberDto[] {
  return mode === 'junior' ? members.filter(isMadJuniorMember) : members;
}

// A presentation hint from the guest entry point. Only the API can grant access.
export function rosterUnavailable() {
  return document.getElementById('root')?.dataset.roster === 'unavailable';
}

export const rosterUnavailableText = {
  ru: 'Ростер не подключён в гостевом Preview.',
  uk: 'Ростер не підключено в гостьовому Preview.',
  en: 'The roster is not connected in the guest Preview.',
};

function isRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function isPersonalWrapped(value: unknown): value is NonNullable<RosterProfileResponseDto['statistics']>['wrapped'] {
  if (!isRecord(value) || Object.keys(value).some(key => !['eligibleMatches', 'knownOutcomeMatches', 'unknownOutcomeMatches', 'confirmedOutcomes', 'winPercent', 'coverage'].includes(key))) return false;
  if (!['eligibleMatches', 'knownOutcomeMatches', 'unknownOutcomeMatches'].every(key => Number.isSafeInteger(value[key]) && Number(value[key]) >= 0)) return false;
  const outcomes = value.confirmedOutcomes;
  if (!isRecord(outcomes) || Object.keys(outcomes).some(key => !['wins', 'draws', 'losses'].includes(key))
    || !['wins', 'draws', 'losses'].every(key => Number.isSafeInteger(outcomes[key]) && Number(outcomes[key]) >= 0)) return false;
  const known = Number(value.knownOutcomeMatches);
  return Number(value.eligibleMatches) === known + Number(value.unknownOutcomeMatches)
    && known === Number(outcomes.wins) + Number(outcomes.draws) + Number(outcomes.losses)
    && value.coverage === 'unknown'
    && (known === 0 ? value.winPercent === null : typeof value.winPercent === 'number'
      && Number.isFinite(value.winPercent) && value.winPercent >= 0 && value.winPercent <= 100);
}
export function isRosterList(value: unknown): value is RosterListResponseDto {
  return isRecord(value) && isOpaqueProjectionContext(value.projectionContext) && Array.isArray(value.items)
    && Object.keys(value).every(key => ['projectionContext', 'items'].includes(key))
    && value.items.every(row => isRecord(row) && Object.keys(row).every(key => ['profileRef', 'nickname', 'role'].includes(key))
      && (row.profileRef === undefined || (typeof row.profileRef === 'string' && row.profileRef.length > 0 && row.profileRef.length <= 128))
      && (row.nickname === undefined || row.nickname === null || typeof row.nickname === 'string')
      && (row.role === undefined || row.role === null || typeof row.role === 'string'));
}

export function rosterPeriodQuery(period: 'all' | 'current-month' | 'current-year' | 'custom', from: string, to: string): URLSearchParams | null {
  if (period !== 'custom') return new URLSearchParams({ period });
  const isDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && isProjection({ matchDate: { status: 'confirmed', precision: 'day', day } });
  return isDay(from) && isDay(to) && from < to ? new URLSearchParams({ period, from, to }) : null;
}

export function isRosterProfile(value: unknown): value is RosterProfileResponseDto {
  if (!isRecord(value) || !isOpaqueProjectionContext(value.projectionContext)) return false;
  if (Object.keys(value).some(key => !['projectionContext', 'nickname', 'role', 'history', 'membershipHistory', 'statistics'].includes(key))) return false;
  for (const field of ['nickname', 'role']) {
    if (value[field] !== undefined && value[field] !== null && typeof value[field] !== 'string') return false;
  }
  const validDate = (date: unknown) => date !== undefined && isProjection({ matchDate: date });
  if (value.history !== undefined && (!Array.isArray(value.history) || !value.history.every(row =>
    isRecord(row) && Object.keys(row).every(key => ['cardRef', 'date', 'result', 'map'].includes(key))
    && (row.cardRef === undefined || isOpaqueCardRef(row.cardRef))
    && isProjection({ matchDate: row.date, result: row.result ?? undefined, map: row.map })))) return false;
  if (value.membershipHistory !== undefined && value.membershipHistory !== 'unknown'
    && (!Array.isArray(value.membershipHistory) || !value.membershipHistory.every(period => isRecord(period)
      && Object.keys(period).length === 2 && validDate(period.from) && (period.to === null || validDate(period.to))))) return false;

  const stats = value.statistics;
  if (stats === undefined) return true;
  if (!isRecord(stats)) return false;
  const counts = ['matches', 'wins', 'draws', 'losses'];
  const totals = ['kills', 'deaths', 'assists', 'plusMinus'];
  const ratios = ['kd', 'adr', 'headshotPercent', 'winPercent', 'kast', 'accuracy'];
  const fields = [...counts, ...totals, ...ratios, 'rating', 'plusMinusCoverage', 'completeness'];
  if (Object.keys(stats).some(key => ![...fields, 'wrapped', 'sampleCoverage'].includes(key)) || !fields.every(key => Object.hasOwn(stats, key))) return false;
  if (!counts.every(key => Number.isSafeInteger(stats[key]) && Number(stats[key]) >= 0)
    || !totals.every(key => stats[key] === null || (Number.isSafeInteger(stats[key]) && (key === 'plusMinus' || Number(stats[key]) >= 0)))
    || !ratios.every(key => isMetricRatio(stats[key]))) return false;
  if (stats.wrapped !== undefined && !isPersonalWrapped(stats.wrapped)) return false;
  const sc = stats.sampleCoverage;
  if (sc !== undefined && (!isRecord(sc) || !['totalMatches', 'killsMatches', 'deathsMatches', 'assistsMatches', 'kdPairedMatches', 'kdPairedKills', 'kdPairedDeaths', 'knownOutcomeMatches', 'unknownOutcomeMatches', 'observedAdrMatches', 'observedHsMatches', 'observedKastMatches', 'observedRatingMatches', 'observedSAccMatches'].every(k => Number.isSafeInteger(sc[k]) && Number(sc[k]) >= 0))) return false;
  const rating = stats.rating;
  return ['complete', 'incomplete'].includes(String(stats.completeness))
    && ['complete', 'incomplete', 'unknown'].includes(String(stats.plusMinusCoverage))
    && isRecord(rating)
    && (rating.status === 'unknown' ? Object.keys(rating).length === 1 :
      rating.status === 'confirmed' && Object.keys(rating).length === 3 && Number.isFinite(rating.value)
        && ['complete', 'incomplete'].includes(String(rating.coverage)));
}
