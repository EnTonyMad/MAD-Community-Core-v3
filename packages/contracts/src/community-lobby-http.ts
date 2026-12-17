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
