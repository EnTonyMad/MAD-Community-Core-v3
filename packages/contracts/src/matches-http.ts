/** Same-origin HTTP DTOs for match reads. These are transport contracts, not domain records. */
export type MatchResultDto = "win" | "draw" | "loss" | "unknown";
export type MatchCompletenessDto = "complete" | "incomplete";

export type MatchMapDto =
  | { status: "confirmed"; name: string }
  | { status: "unknown" };

export type MatchSideCompositionDto = { participantCount: number };
export type MatchCompositionDto =
  | { status: "confirmed"; sides: readonly [MatchSideCompositionDto, MatchSideCompositionDto] }
  | { status: "unknown" };

export type MatchDateDto =
  | { status: "confirmed"; precision: "date-time"; instant: string }
  | { status: "confirmed"; precision: "day"; day: string }
  | { status: "confirmed"; precision: "month"; month: string }
  | { status: "confirmed"; precision: "year"; year: number }
  | { status: "unknown" };

export type MetricRatioDto =
  | { status: "confirmed"; numerator: number; denominator: number; coverage: "complete" | "incomplete" }
  | { status: "unknown" };

export type MetricProvenanceKindDto = "exact" | "source-reported-rounded" | "computed" | "unknown" | "excluded";
export type MetricProvenanceEntryDto = {
  source?: string | null;
  provider?: string | null;
  sourceRecordId?: string | null;
  evidenceRef?: string | null;
  rawValue?: number | string | null;
  kind: MetricProvenanceKindDto;
  sourceReported?: boolean;
  method?: string | null;
  version?: string | null;
  precision?: string | null;
  confidence?: "confirmed" | "ambiguous" | "unverified" | "unknown";
  competingObservations?: readonly Omit<MetricProvenanceEntryDto, "competingObservations">[];
};

export type PlayerStatisticsDto = {
  kills: number | null;
  deaths: number | null;
  assists: number | null;
  damage: number | null;
  roundsPlayed: number | null;
  headshotKills: number | null;
  plusMinus: number | null;
  kast: MetricRatioDto;
  rating: { status: "confirmed"; value: number; version?: string | null; coverage: "complete" | "incomplete" } | { status: "unknown" };
  accuracy: MetricRatioDto;
  /** Direct source-reported values preserved when exact numerators/denominators are absent. */
  adr?: number | null;
  hsPercent?: number | null;
  kastPercent?: number | null;
  shotsFired?: number | null;
  shotsHit?: number | null;
  sAccPercent?: number | null;
  metricProvenance?: Partial<Record<"kda" | "adr" | "hsPercent" | "kast" | "rating" | "accuracy" | "sAcc", MetricProvenanceEntryDto>>;
};

export type MatchParticipantDto = {
  side: 0 | 1 | null;
  kind: "member" | "external" | "unknown";
  matchNickname?: string | null;
  currentMadNickname?: string | null;
  organizationRole?: string | null;
  profileRef?: string;
  statistics?: PlayerStatisticsDto;
};

export type MatchTeamsDto = { status: "confirmed"; sides: readonly [{ name: string | null }, { name: string | null }] } | { status: "unknown" };
export type MatchScoreDto = { status: "confirmed"; sides: readonly [{ score: number }, { score: number }]; madSide?: 0 | 1 } | { status: "unknown" };

/** All data fields are optional and absent when not granted by the trusted Access policy. */
export type MatchProjectionDto = {
  result?: MatchResultDto;
  completeness?: MatchCompletenessDto;
  map?: MatchMapDto;
  composition?: MatchCompositionDto;
  matchDate?: MatchDateDto;
  matchFormat?: string;
  teams?: MatchTeamsDto;
  score?: MatchScoreDto;
  concession?: "confirmed";
  participants?: readonly MatchParticipantDto[];
};

export type MatchListItemDto = MatchProjectionDto & {
  cardRef: string;
  revision: string;
};

export type MatchListResponseDto = {
  projectionContext: string;
  items: readonly MatchListItemDto[];
  nextCursor: string | null;
};

export type MatchCardResponseDto = MatchProjectionDto & {
  projectionContext: string;
  revision: string;
};

export type MatchProfilePeriodDto = "all" | "current-month" | "current-year" | "custom";
export type PersonalWrappedProfileDto = {
  eligibleMatches: number;
  knownOutcomeMatches: number;
  unknownOutcomeMatches: number;
  confirmedOutcomes: { wins: number; draws: number; losses: number };
  winPercent: number | null;
  coverage: "unknown";
};
export type MatchStatisticsSampleCoverageDto = {
  totalMatches: number;
  killsMatches: number;
  deathsMatches: number;
  assistsMatches: number;
  kdPairedMatches: number;
  kdPairedKills: number;
  kdPairedDeaths: number;
  knownOutcomeMatches: number;
  unknownOutcomeMatches: number;
  observedAdrMatches: number;
  observedHsMatches: number;
  observedKastMatches: number;
  observedRatingMatches: number;
  observedSAccMatches: number;
};
export type MatchProfileStatisticsDto = {
  matches: number; wins: number; draws: number; losses: number;
  kills: number | null; deaths: number | null; assists: number | null; plusMinus: number | null;
  plusMinusCoverage: "complete" | "incomplete" | "unknown";
  kd: MetricRatioDto; adr: MetricRatioDto; headshotPercent: MetricRatioDto; winPercent: MetricRatioDto; kast: MetricRatioDto;
  rating: { status: "confirmed"; value: number; coverage: "complete" | "incomplete" } | { status: "unknown" };
  accuracy: MetricRatioDto; completeness: MatchCompletenessDto;
  wrapped?: PersonalWrappedProfileDto;
  sampleCoverage?: MatchStatisticsSampleCoverageDto;
};
export type MatchProfileProjectionDto = {
  nickname?: string | null;
  role?: string | null;
  avatar?: string | null;
  history?: readonly { cardRef?: string; date?: MatchDateDto; result?: MatchResultDto | null; map?: MatchMapDto }[];
  membershipHistory?: "unknown" | readonly { from: MatchDateDto; to: MatchDateDto | null }[];
  statistics?: MatchProfileStatisticsDto;
};
export type MatchProfileResponseDto = MatchProfileProjectionDto & { projectionContext: string };

/** Counts only unique, current, eligible archive records visible to the trusted principal. */
export type MatchArchiveSummaryDto = {
  period: MatchProfilePeriodDto;
  from?: string;
  to?: string;
  /** Accessible eligible records with unknown/ambiguous dates; never a hidden-record count. */
  dateUncertainMatches: number;
  eligibleMatches: number;
  knownOutcomeMatches: number;
  unknownOutcomeMatches: number;
  confirmedOutcomes: { wins: number; draws: number; losses: number };
  winPercent: number | null;
  metrics: { kd: 'unknown'; adr: 'unknown'; headshotPercent: 'unknown'; rating: 'unknown' };
  /** The current repository snapshot is not a claim that archive ingestion is complete. */
  coverage: "unknown";
  /** Known maximum over currently authorized per-match K contributions; total archive coverage is unknown. */
  maximumKills?: { status: 'unknown' } | { status: 'confirmed'; kills: number; holders: readonly string[]; coverage: 'unknown' };
  /** Available qualifying same-side pairs; omitted when current display-name fields are not granted. */
  chemistry?: readonly {
    members: readonly [string, string];
    eligibleMatches: number;
    confirmedOutcomes: { wins: number; draws: number; losses: number };
    unknownOutcomeMatches: number;
    winPercent: number | null;
    coverage: 'unknown';
  }[];
};

export type MatchReadErrorDto =
  | { error: "invalid_query" }
  | { error: "invalid_cursor" }
  | { error: "stale_cursor" }
  | { error: "restricted" }
  | { error: "not_found" }
  | { error: "method_not_allowed" }
  | { error: "internal_error" };
