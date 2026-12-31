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
    return { status: 'unknown', scope: 'historical', p02Matches: unknownMetric(), p03Wins: unknownMetric(), s07MaximumObservedKills: unknownMetric() };
  }
  const knownOutcomes = safeCount(statistics.wins + statistics.draws + statistics.losses);
  const wins = safeCount(statistics.wins);
  if (knownOutcomes === null || wins === null || wins > knownOutcomes || knownOutcomes > totalMatches) {
    return { status: 'available', scope: 'historical', p02Matches: { status: 'observed', value: totalMatches, knownMatches: totalMatches, totalMatches }, p03Wins: unknownMetric(), s07MaximumObservedKills: unknownMetric() };
  }
  const coverageKills = safeCount(statistics.sampleCoverage?.killsMatches);
  const history = profile?.history;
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
