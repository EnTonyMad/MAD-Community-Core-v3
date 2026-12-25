export type AssemblyThreadStatusDto = 'open' | 'archived';

export type AssemblyReplyDto = Readonly<{
  replyId: string;
  body: string;
  createdAt: string;
}>;

/** Discussion-only proposal thread. No voting, ballot counts, or Charter overrides exist here. */
export type AssemblyThreadDto = Readonly<{
  threadId: string;
  title: string;
  summary: string;
  status: AssemblyThreadStatusDto;
  createdAt: string;
  updatedAt: string;
  revision: number;
  replies: readonly AssemblyReplyDto[];
}>;

export type CommunityAssemblyPermissionsDto = Readonly<{
  canPropose: boolean;
  canReply: boolean;
  canArchive: boolean;
}>;

export type CommunityAssemblyListResponseDto = Readonly<{
  status: 'ready' | 'empty';
  threads: readonly AssemblyThreadDto[];
  permissions: CommunityAssemblyPermissionsDto;
}>;

export type CommunityAssemblyCreateThreadRequestDto = Readonly<{
  title: string;
  summary: string;
}>;

export type CommunityAssemblyCreateThreadResponseDto = Readonly<{
  status: 'created' | 'replayed';
  thread: AssemblyThreadDto;
}>;

export type CommunityAssemblyCreateReplyRequestDto = Readonly<{
  body: string;
}>;

export type CommunityAssemblyCreateReplyResponseDto = Readonly<{
  status: 'created' | 'replayed';
  threadId: string;
  reply: AssemblyReplyDto;
}>;

export type CommunityAssemblyStatusRequestDto = Readonly<{
  status: AssemblyThreadStatusDto;
  expectedRevision: number;
}>;

export type CommunityAssemblyStatusResponseDto = Readonly<{
  status: 'updated';
  threadId: string;
  threadStatus: AssemblyThreadStatusDto;
  revision: number;
}>;

export type CommunityAssemblyErrorDto = Readonly<{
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
