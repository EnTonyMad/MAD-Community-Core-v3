export type MediaCategoryDto = 'photo' | 'video' | 'meme' | 'highlight';
export type MediaSourceKindDto = 'discord' | 'telegram' | 'member-submission';
export type MediaModerationActionDto = 'approve' | 'reject' | 'remove';

export type MediaItemDto = Readonly<{
  mediaId: string;
  category: MediaCategoryDto;
  title: string;
  description: string;
  sourceKind: MediaSourceKindDto;
  sourceUrl: string | null;
  submittedAt: string;
  revision: number;
  moderationStatus: 'approved' | 'pending';
}>;

export type CommunityMediaPermissionsDto = Readonly<{
  canSubmit: boolean;
  canModerate: boolean;
}>;

export type CommunityMediaListResponseDto = Readonly<{
  status: 'ready' | 'empty';
  items: readonly MediaItemDto[];
  moderationQueue?: readonly MediaItemDto[];
  permissions: CommunityMediaPermissionsDto;
}>;

export type CommunityMediaSubmitRequestDto = Readonly<{
  category: MediaCategoryDto;
  title: string;
  description: string;
  sourceUrl?: string | null;
}>;

export type CommunityMediaSubmitResponseDto = Readonly<{
  status: 'submitted' | 'replayed';
  item: MediaItemDto;
}>;

export type CommunityMediaModerationRequestDto = Readonly<{
  action: MediaModerationActionDto;
  expectedRevision: number;
  reason?: string;
}>;

export type CommunityMediaModerationResponseDto = Readonly<{
  status: 'moderated';
  mediaId: string;
  action: MediaModerationActionDto;
  revision: number;
}>;

export type CommunityMediaErrorDto = Readonly<{
  error:
    | 'unauthenticated'
    | 'restricted'
    | 'invalid_query'
    | 'invalid_request'
    | 'conflict'
    | 'not_found'
    | 'method_not_allowed'
    | 'unavailable';
}>;
