import type { CommunityAchievementsCandidateReadPort, CommunityAchievementsContext } from '../../../modules/community/src/community-achievements.ts';
import type { CommunityAchievementsCandidateProgressDto, CommunityAchievementCandidateMetricDto } from '../../../packages/contracts/src/community-achievements-http.ts';
import type { MatchReadApplication, MatchProfileProjection, MatchProfileStatistics } from '../../../modules/matches/src/application.ts';
import type { OpaqueProfileReference } from '../../../modules/matches/src/application.ts';

export interface ExistingProfileReferenceReadPort {
  existingProfileReferenceFor(personId: string): Promise<OpaqueProfileReference | null>;
}

const unknownMetric = (): CommunityAchievementCandidateMetricDto => Object.freeze({
  status: 'unknown', value: null, knownMatches: null, totalMatches: null,
});

function safeCount(value: unknown): number | null {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
}

/** Projects only caller-owned, protected historical profile aggregates into non-grant candidate evidence. */
export function projectCommunityAchievementCandidateProgress(
  profile: MatchProfileProjection | null,
): CommunityAchievementsCandidateProgressDto {
  const statistics = profile?.statistics as MatchProfileStatistics | undefined;
  const totalMatches = safeCount(statistics?.matches);
  if (!statistics || totalMatches === null) {
    return { status: 'unknown', scope: 'historical', p02Matches: unknownMetric(), p03Wins: unknownMetric(), p08LongestWinStreak: unknownMetric(), s07MaximumObservedKills: unknownMetric() };
  }
  const wins = safeCount(statistics.wins);
  const draws = safeCount(statistics.draws);
  const losses = safeCount(statistics.losses);
  const knownOutcomes = wins === null || draws === null || losses === null ? null : safeCount(wins + draws + losses);
  const history = profile?.history;
  const p08Metric = (() => {
    if (knownOutcomes === null || wins === null || draws === null || losses === null || knownOutcomes > totalMatches
      || !Array.isArray(history) || history.length !== totalMatches) return unknownMetric();
    const dated = history.map(row => {
      const date = row.date;
      const result = row.result;
      const instantMatch = date?.status === 'confirmed' && date.precision === 'date-time' && typeof date.instant === 'string'
        ? /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?Z$/.exec(date.instant)
        : null;
      const instant = instantMatch ? Date.parse(date!.instant) : Number.NaN;
      const parsed = Number.isFinite(instant) ? new Date(instant) : null;
      if (!instantMatch || !parsed
        || parsed.getUTCFullYear() !== Number(instantMatch[1]) || parsed.getUTCMonth() + 1 !== Number(instantMatch[2])
        || parsed.getUTCDate() !== Number(instantMatch[3]) || parsed.getUTCHours() !== Number(instantMatch[4])
        || parsed.getUTCMinutes() !== Number(instantMatch[5]) || parsed.getUTCSeconds() !== Number(instantMatch[6])
        || !['win', 'draw', 'loss', 'unknown'].includes(String(result))) return null;
      return { instant, result };
    });
    if (dated.some(row => row === null)) return unknownMetric();
    const ordered = (dated as { instant: number; result: string }[]).sort((a, b) => a.instant - b.instant);
    if (ordered.some((row, index) => index > 0 && row.instant === ordered[index - 1]!.instant)) return unknownMetric();
    const observed = ordered.reduce((counts, row) => {
      counts[row.result as 'win' | 'draw' | 'loss' | 'unknown']++;
      return counts;
    }, { win: 0, draw: 0, loss: 0, unknown: 0 });
    if (observed.win !== wins || observed.draw !== draws || observed.loss !== losses
      || observed.unknown !== totalMatches - knownOutcomes) return unknownMetric();
    let current = 0;
    let maximum = 0;
    for (const row of ordered) {
      current = row.result === 'win' ? current + 1 : 0;
      maximum = Math.max(maximum, current);
    }
    return { status: 'observed' as const, value: maximum, knownMatches: knownOutcomes, totalMatches };
  })();
  if (knownOutcomes === null || wins === null || wins > knownOutcomes || knownOutcomes > totalMatches) {
    return { status: 'available', scope: 'historical', p02Matches: { status: 'observed', value: totalMatches, knownMatches: totalMatches, totalMatches }, p03Wins: unknownMetric(), p08LongestWinStreak: unknownMetric(), s07MaximumObservedKills: unknownMetric() };
  }
  const coverageKills = safeCount(statistics.sampleCoverage?.killsMatches);
  const killValues = Array.isArray(history)
    ? history.map(row => safeCount(row.kills)).filter((value): value is number => value !== null)
    : null;
  const s07Consistent = killValues !== null && coverageKills !== null && killValues.length === coverageKills;
  return {
    status: 'available',
    scope: 'historical',
    p02Matches: { status: 'observed', value: totalMatches, knownMatches: totalMatches, totalMatches },
    p03Wins: wins !== null && knownOutcomes !== null
      ? { status: 'observed', value: wins, knownMatches: knownOutcomes, totalMatches }
      : unknownMetric(),
    p08LongestWinStreak: p08Metric,
    s07MaximumObservedKills: s07Consistent && killValues.length > 0
      ? { status: 'observed', value: Math.max(...killValues), knownMatches: killValues.length, totalMatches }
      : unknownMetric(),
  };
}

export function createCommunityAchievementsCandidateReadPort(
  matches: Pick<MatchReadApplication, 'profile'>,
  references: ExistingProfileReferenceReadPort,
): CommunityAchievementsCandidateReadPort {
  return {
    async readOwnCandidateProgress(context: CommunityAchievementsContext) {
      try {
        // principalId is the trusted current person reference established by the session resolver.
        // Missing references are not created by this read-only path.
        const reference = await references.existingProfileReferenceFor(context.principalId);
        if (!reference) return projectCommunityAchievementCandidateProgress(null);
        const result = await matches.profile(context, reference, { period: 'all', scope: 'historical', referenceMode: 'existing-only' });
        if (result.status !== 'found') return projectCommunityAchievementCandidateProgress(null);
        return projectCommunityAchievementCandidateProgress(result.fields);
      } catch {
        return projectCommunityAchievementCandidateProgress(null);
      }
    },
  };
}
