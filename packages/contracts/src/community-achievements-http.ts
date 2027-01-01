export type AchievementCategoryDto = 'record' | 'milestone' | 'community_award';
export type AchievementDatePrecisionDto = 'day' | 'month' | 'year' | 'unknown';
export type AchievementStatusDto = 'verified' | 'archived';

export interface AchievementLocaleTextDto {
  readonly ru: string;
  readonly uk: string;
  readonly en: string;
}

export interface AchievementHolderOptionDto {
  readonly memberRef: string;
  readonly nickname: string;
  readonly role: string;
}

export interface CommunityAchievementDto {
  readonly id: string;
  readonly category: AchievementCategoryDto;
  readonly title: AchievementLocaleTextDto;
  readonly description: AchievementLocaleTextDto;
  readonly holderNickname: string | null;
  readonly metricValue: string | null;
  readonly evidenceNote: string;
  readonly achievedDate: string | null;
  readonly datePrecision: AchievementDatePrecisionDto;
  readonly status: AchievementStatusDto;
  readonly revision: number;
  readonly updatedAt: string;
}

export interface CommunityAchievementsPermissionsDto {
  readonly canManage: boolean;
}

export interface CommunityAchievementCandidateMetricDto {
  readonly status: 'observed' | 'unknown';
  readonly value: number | null;
  readonly knownMatches: number | null;
  readonly totalMatches: number | null;
}

/** Read-only evidence from the current protected historical profile; never an earned/granted award. */
export interface CommunityAchievementsCandidateProgressDto {
  readonly status: 'available' | 'unknown';
  readonly scope: 'historical';
  readonly p02Matches: CommunityAchievementCandidateMetricDto;
  readonly p03Wins: CommunityAchievementCandidateMetricDto;
  readonly p08LongestWinStreak: CommunityAchievementCandidateMetricDto;
  readonly s07MaximumObservedKills: CommunityAchievementCandidateMetricDto;
}

export interface CommunityAchievementsListResponseDto {
  readonly status: 'ready' | 'empty';
  readonly items: readonly CommunityAchievementDto[];
  readonly permissions: CommunityAchievementsPermissionsDto;
  readonly holders?: readonly AchievementHolderOptionDto[];
  readonly candidateProgress?: CommunityAchievementsCandidateProgressDto;
}

export interface CommunityAchievementCreateRequestDto {
  readonly category: AchievementCategoryDto;
  readonly title: AchievementLocaleTextDto;
  readonly description: AchievementLocaleTextDto;
  readonly holderMemberRef?: string | null;
  readonly metricValue?: string | null;
  readonly evidenceNote: string;
  readonly achievedDate?: string | null;
  readonly datePrecision: AchievementDatePrecisionDto;
}

export interface CommunityAchievementUpdateRequestDto {
  readonly expectedRevision: number;
  readonly status?: AchievementStatusDto;
  readonly metricValue?: string | null;
  readonly evidenceNote?: string;
  readonly reason?: string;
}

export interface CommunityAchievementMutationResponseDto {
  readonly status: 'created' | 'updated';
  readonly item: CommunityAchievementDto;
}

export interface CommunityAchievementsErrorDto {
  readonly status: 'restricted' | 'invalid' | 'not_found' | 'conflict' | 'unavailable';
  readonly error: string;
}
