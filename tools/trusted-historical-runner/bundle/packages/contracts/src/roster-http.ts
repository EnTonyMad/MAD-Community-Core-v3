import type { MatchProfileResponseDto } from './matches-http.js';

/** Same-origin HTTP projection for the active member roster; person IDs never cross this boundary. */
export type RosterMemberDto = {
  profileRef?: string;
  nickname?: string | null;
  role?: string | null;
};

export type RosterListResponseDto = {
  projectionContext: string;
  items: readonly RosterMemberDto[];
};

/** The profile projection intentionally shares the authorized match profile wire shape. */
export type RosterProfileResponseDto = MatchProfileResponseDto;

export type RosterReadErrorDto =
  | { error: 'restricted' }
  | { error: 'not_found' }
  | { error: 'method_not_allowed' }
  | { error: 'invalid_query' }
  | { error: 'internal_error' };
