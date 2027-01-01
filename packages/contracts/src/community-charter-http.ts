export type CharterLocaleTextDto = Readonly<{ ru: string; uk: string; en: string }>;

export type CharterSectionDto = Readonly<{
  sectionId: string;
  number: string;
  heading: CharterLocaleTextDto;
  paragraphs: readonly CharterLocaleTextDto[];
}>;

export type CharterRevisionDto = Readonly<{
  revisionId: string;
  versionLabel: string;
  /** Unknown governing effective date is explicit; publishedAt remains the actual publication instant. */
  effectiveAt: string | null;
  publishedAt: string;
  sourceRef: string;
  title: CharterLocaleTextDto;
  summary: CharterLocaleTextDto;
  sections: readonly CharterSectionDto[];
}>;

/** Read-only official MAD Charter projection; display never alters Charter text or organizational permissions. */
export type CommunityCharterResponseDto =
  | Readonly<{ status: 'ready'; currentRevisionId: string; revisions: readonly CharterRevisionDto[]; canPublish?: boolean }>
  | Readonly<{ status: 'empty'; currentRevisionId: null; revisions: readonly []; canPublish?: boolean }>;

export type CommunityCharterErrorDto = Readonly<{
  error: 'unauthenticated' | 'restricted' | 'invalid_query' | 'invalid_request' | 'conflict' | 'method_not_allowed' | 'not_found' | 'unavailable';
}>;
