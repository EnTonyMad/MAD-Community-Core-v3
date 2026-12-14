/**
 * The only Community Life write implemented here is the synthetic Calendar
 * create command allowed by F09 / IF-05. Lobby remains read-only until its
 * lifecycle is approved. No notification or external publication is implied.
 */
export type CommunityLifeCommandContext = Readonly<{ principalId: string; sessionId: string }>;
export type CommunityLifeCalendarEventInput = Readonly<{
  title: string;
  time: string;
  description: string;
  audience: string;
}>;
export type CommunityLifeCalendarEvent = Readonly<CommunityLifeCalendarEventInput & {
  id: string;
  revision: string;
  synthetic: true;
}>;
export type CommunityLifeCalendarCommandDecision =
  | Readonly<{ allowed: true; accessRevision: string }>
  | Readonly<{ allowed: false; accessRevision: string }>;

/**
 * Server-side Access adapter. It applies the approved F09 organizer-role list
 * and the current audience/category policy for this event; clients supply no grant.
 */
export interface CommunityLifeCalendarCommandAccessPort {
  authorizeEventOrganization(
    context: CommunityLifeCommandContext,
    event: CommunityLifeCalendarEventInput,
  ): Promise<CommunityLifeCalendarCommandDecision>;
}

export type CommunityLifeCalendarCommand = Readonly<{
  commandId: string;
  digest: string;
  actorId: string;
  sessionId: string;
  accessRevision: string;
  event: CommunityLifeCalendarEventInput;
}>;
export type CommunityLifeCalendarCommitResult =
  | Readonly<{ status: 'committed' | 'replayed'; event: CommunityLifeCalendarEvent }>
  | Readonly<{ status: 'conflict' }>
  | Readonly<{ status: 'denied' }>;

/**
 * One atomic persistence boundary: canonical event, audit fact and idempotent
 * command result must commit together. It must also compare the supplied access
 * revision with current server authorization as a commit precondition. No storage
 * technology is selected here.
 */
export interface CommunityLifeCalendarCommandPort {
  commit(command: CommunityLifeCalendarCommand): Promise<CommunityLifeCalendarCommitResult>;
}

export type CommunityLifeCalendarCommandResult =
  | Readonly<{ status: 'created' | 'replayed'; event: CommunityLifeCalendarEvent; cachePolicy: 'private-no-store' }>
  | Readonly<{ status: 'denied' | 'invalid' | 'conflict' | 'unavailable'; cachePolicy: 'private-no-store' }>;

const text = (value: unknown, limit: number): string | null => {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= limit ? normalized : null;
};

/** The synthetic command accepts a date and time with an explicit offset. */
function calendarTime(value: unknown): string | null {
  const time = text(value, 40);
  if (!time || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(time)) return null;
  const date = time.slice(0, 10);
  const midnight = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(Date.parse(time)) && Number.isFinite(midnight.getTime())
    && midnight.toISOString().slice(0, 10) === date ? time : null;
}

async function canonicalDigest(input: CommunityLifeCalendarEventInput): Promise<string> {
  const canonical = JSON.stringify([input.title, input.time, input.description, input.audience]);
  const bytes = new TextEncoder().encode(canonical);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export class CommunityLifeCalendarCommandApplication {
  private readonly access: CommunityLifeCalendarCommandAccessPort;
  private readonly commands: CommunityLifeCalendarCommandPort;

  constructor(
    access: CommunityLifeCalendarCommandAccessPort,
    commands: CommunityLifeCalendarCommandPort,
  ) {
    this.access = access;
    this.commands = commands;
  }

  async createEvent(
    context: CommunityLifeCommandContext,
    commandId: string,
    raw: unknown,
  ): Promise<CommunityLifeCalendarCommandResult> {
    const id = text(commandId, 120);
    if (!text(context?.principalId, 160) || !text(context?.sessionId, 160)
      || !id || !/^[A-Za-z0-9._:-]+$/.test(id) || !raw || typeof raw !== 'object') {
      return { status: 'invalid', cachePolicy: 'private-no-store' };
    }
    const value = raw as Record<string, unknown>;
    const title = text(value.title, 160);
    const time = calendarTime(value.time);
    const description = text(value.description, 1000);
    const audience = text(value.audience, 120);
    if (!title || !time || !description || !audience) return { status: 'invalid', cachePolicy: 'private-no-store' };
    const event = { title, time, description, audience };

    try {
      // Check rights before touching the persistence/idempotency boundary.
      const initial = await this.access.authorizeEventOrganization(context, event);
      if (!initial.allowed || !initial.accessRevision) return { status: 'denied', cachePolicy: 'private-no-store' };
      const digest = await canonicalDigest(event);
      // Revalidate immediately before commit so a revoked organizer cannot
      // complete an operation that waited on another asynchronous boundary.
      const current = await this.access.authorizeEventOrganization(context, event);
      if (!current.allowed || !current.accessRevision || current.accessRevision !== initial.accessRevision) {
        return { status: 'denied', cachePolicy: 'private-no-store' };
      }
      const committed = await this.commands.commit({
        commandId: id,
        digest,
        actorId: context.principalId,
        sessionId: context.sessionId,
        accessRevision: current.accessRevision,
        event,
      });
      if (committed.status === 'denied') return { status: 'denied', cachePolicy: 'private-no-store' };
      if (committed.status === 'conflict') return { status: 'conflict', cachePolicy: 'private-no-store' };
      return { status: committed.status === 'replayed' ? 'replayed' : 'created', event: committed.event, cachePolicy: 'private-no-store' };
    } catch {
      return { status: 'unavailable', cachePolicy: 'private-no-store' };
    }
  }
}

export function composeCommunityLifeCalendarCommandApplication(dependencies: {
  access: CommunityLifeCalendarCommandAccessPort;
  commands: CommunityLifeCalendarCommandPort;
}): CommunityLifeCalendarCommandApplication {
  return new CommunityLifeCalendarCommandApplication(dependencies.access, dependencies.commands);
}
