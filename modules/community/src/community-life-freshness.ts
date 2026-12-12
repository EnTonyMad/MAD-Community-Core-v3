export type CommunityLifeFenceArea = 'chronicle' | 'calendar' | 'assembly' | 'lobby';
export type CommunityLifeFenceContext = Readonly<{ principalId: string; sessionId: string }>;

export type CommunityLifeFreshnessToken = Readonly<{
  area: CommunityLifeFenceArea;
  accessRevision: string;
  epoch: number;
}>;

/** Server-owned read fence. The API never accepts an epoch or grant from the browser. */
export interface CommunityLifeFreshnessPort {
  capture(context: CommunityLifeFenceContext, area: CommunityLifeFenceArea, accessRevision: string): CommunityLifeFreshnessToken;
  isCurrent(context: CommunityLifeFenceContext, token: CommunityLifeFreshnessToken): boolean;
  invalidate(context: CommunityLifeFenceContext, area?: CommunityLifeFenceArea): void;
}

type FenceState = { epoch: number; accessRevision: string | null; revokedRevisions: Set<string> };
function sessionKey(context: CommunityLifeFenceContext): string {
  return `${context.principalId.length}:${context.principalId}${context.sessionId.length}:${context.sessionId}`;
}

/**
 * In-process fence for the synthetic composition and tests. The production Access
 * composition must share its instance with server-side revocation handling.
 */
export class CommunityLifeFreshnessFence implements CommunityLifeFreshnessPort {
  private readonly sessions = new Map<string, Map<CommunityLifeFenceArea, FenceState>>();

  capture(context: CommunityLifeFenceContext, area: CommunityLifeFenceArea, accessRevision: string): CommunityLifeFreshnessToken {
    if (!context.principalId || !context.sessionId || !accessRevision) throw new Error('Trusted read context required');
    const key = sessionKey(context);
    let areas = this.sessions.get(key);
    if (!areas) { areas = new Map(); this.sessions.set(key, areas); }
    let state = areas.get(area);
    if (!state) { state = { epoch: 0, accessRevision, revokedRevisions: new Set() }; areas.set(area, state); }
    else if (state.accessRevision !== accessRevision) {
      state.epoch += 1;
      state.accessRevision = accessRevision;
    }
    return { area, accessRevision, epoch: state.epoch };
  }

  isCurrent(context: CommunityLifeFenceContext, token: CommunityLifeFreshnessToken): boolean {
    const state = this.sessions.get(sessionKey(context))?.get(token.area);
    return Boolean(state && state.epoch === token.epoch && state.accessRevision === token.accessRevision && !state.revokedRevisions.has(token.accessRevision));
  }

  /** Called by trusted server-side Access revocation/replacement handling. */
  invalidate(context: CommunityLifeFenceContext, area?: CommunityLifeFenceArea): void {
    const key = sessionKey(context);
    let areas = this.sessions.get(key);
    if (!areas) { areas = new Map(); this.sessions.set(key, areas); }
    const targets = area ? [area] : (['chronicle', 'calendar', 'assembly', 'lobby'] as const);
    for (const target of targets) {
      const state = areas.get(target) ?? { epoch: 0, accessRevision: null, revokedRevisions: new Set<string>() };
      if (state.accessRevision) state.revokedRevisions.add(state.accessRevision);
      state.epoch += 1;
      state.accessRevision = null;
      areas.set(target, state);
    }
  }
}
