/** The Lobby endpoint reveals only the requesting member's own short-lived intent. */
export type CommunityLobbyIntentDto = Readonly<{
  status: 'none' | 'active' | 'expired' | 'withdrawn';
  expiresAt?: string;
}>;
export type CommunityLobbyResponseDto = Readonly<{
  status: 'ready';
  intent: CommunityLobbyIntentDto;
}>;
export type CommunityLobbyErrorDto = Readonly<{
  status: 'unauthenticated' | 'restricted' | 'invalid' | 'unavailable';
}>;

export type LobbyInvitationStatusDto = 'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired';

export type LobbyActiveMemberDto = Readonly<{
  memberRef: string;
  nickname: string;
  role: string;
  expiresAt: string;
  isSelf: boolean;
}>;

export type LobbyInvitationDto = Readonly<{
  id: string;
  direction: 'incoming' | 'outgoing';
  counterpartyNickname: string;
  counterpartyRole: string;
  status: LobbyInvitationStatusDto;
  note: string | null;
  revision: number;
  createdAt: string;
  expiresAt: string;
  respondedAt: string | null;
}>;

export type CommunityLobbyActiveResponseDto = Readonly<{
  status: 'ready';
  activeMembers: readonly LobbyActiveMemberDto[];
  invitations: readonly LobbyInvitationDto[];
}>;

export type CommunityLobbyCreateInvitationRequestDto = Readonly<{
  targetMemberRef: string;
  note?: string | null;
}>;

export type CommunityLobbyRespondInvitationRequestDto = Readonly<{
  expectedRevision: number;
  action: 'accept' | 'decline' | 'cancel';
}>;

export type CommunityLobbyInvitationMutationResponseDto = Readonly<{
  status: 'created' | 'updated';
  invitation: LobbyInvitationDto;
}>;

export type CommunityLobbyGroupErrorDto = Readonly<{
  status: 'restricted' | 'invalid' | 'not_found' | 'conflict' | 'unavailable';
  error: string;
}>;

