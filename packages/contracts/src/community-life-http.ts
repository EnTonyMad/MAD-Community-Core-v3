export type CommunityLifeLocaleTextDto = Readonly<{ ru: string; uk: string; en: string }>;
export type CommunityLifeHttpAreaStatus = 'ready' | 'empty' | 'restricted' | 'error';
export type CommunityLifeHttpAreaDto<T> = Readonly<{
  status: CommunityLifeHttpAreaStatus;
  items?: readonly T[];
}>;
export type CommunityLifeChronicleItemDto = Readonly<{
  key: string;
  date: string;
  event: CommunityLifeLocaleTextDto;
  description: CommunityLifeLocaleTextDto;
}>;
export type CommunityLifeCalendarItemDto = Readonly<{
  key: string;
  date: string;
  title: CommunityLifeLocaleTextDto;
  description: CommunityLifeLocaleTextDto;
  /** Optional opaque optimistic concurrency token for events managed by this source. */
  revision?: string;
  time: { status: 'confirmed'; value: string } | { status: 'unknown' };
}>;
export type CommunityLifeAssemblyItemDto = Readonly<{
  key: string;
  title: CommunityLifeLocaleTextDto;
  summary: CommunityLifeLocaleTextDto;
  discussion: readonly CommunityLifeLocaleTextDto[];
}>;
/** Read-only wire projection. No Lobby write capability or source identifiers are represented. */
export type CommunityLifeHomeResponseDto = Readonly<{
  chronicle: CommunityLifeHttpAreaDto<CommunityLifeChronicleItemDto>;
  calendar: CommunityLifeHttpAreaDto<CommunityLifeCalendarItemDto>;
  assembly: CommunityLifeHttpAreaDto<CommunityLifeAssemblyItemDto>;
  lobby: Readonly<{ status: 'unavailable' | 'restricted' | 'error' }>;
}>;
export type CommunityLifeHttpErrorDto = Readonly<{ error: 'restricted' | 'invalid_query' | 'method_not_allowed' | 'not_found' | 'internal_error' }>;
