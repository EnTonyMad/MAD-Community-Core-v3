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

/** All data fields are optional and absent when not granted by the trusted Access policy. */
export type MatchProjectionDto = {
  result?: MatchResultDto;
  completeness?: MatchCompletenessDto;
  map?: MatchMapDto;
  composition?: MatchCompositionDto;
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

export type MatchReadErrorDto =
  | { error: "invalid_query" }
  | { error: "invalid_cursor" }
  | { error: "stale_cursor" }
  | { error: "restricted" }
  | { error: "not_found" }
  | { error: "method_not_allowed" }
  | { error: "internal_error" };
