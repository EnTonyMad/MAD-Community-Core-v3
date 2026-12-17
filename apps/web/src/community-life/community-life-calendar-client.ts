export type CalendarCreateInput = Readonly<{
  title: string;
  description: string;
  time: string;
  audience: string;
}>;

export type CalendarCreateResult =
  | Readonly<{ status: 'created' | 'replayed'; event: { id: string; revision: string; title: string; description: string; time: string } }>
  | Readonly<{ status: 'denied' | 'conflict' | 'invalid' | 'unavailable' | 'unauthenticated' }>;

export type CalendarUpdateInput = Readonly<{
  eventId: string;
  expected: Readonly<{ revision: string; title: string; description: string; time: string }>;
  title: string;
  description: string;
  time: string;
}>;
export type CalendarUpdateResult =
  | Readonly<{ status: 'updated' | 'replayed'; event: { id: string; revision: string; title: string; description: string; time: string } }>
  | Readonly<{ status: 'denied' | 'conflict' | 'invalid' | 'unavailable' | 'unauthenticated' }>;

export async function createCalendarEvent(
  input: CalendarCreateInput,
  options: { fetcher?: typeof fetch; idempotencyKey?: string } = {},
): Promise<CalendarCreateResult> {
  const fetcher = options.fetcher ?? fetch;
  const idempotencyKey = options.idempotencyKey ?? crypto.randomUUID();
  try {
    const response = await fetcher('/api/community-life/calendar/events', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
      body: JSON.stringify(input),
    });
    const body = await response.json() as Record<string, unknown>;
    if ((response.status === 201 || response.status === 200)
      && (body.status === 'created' || body.status === 'replayed')
      && body.event && typeof body.event === 'object') {
      const event = body.event as Record<string, unknown>;
      if (typeof event.id === 'string' && typeof event.revision === 'string' && /^synthetic-r[1-9][0-9]*$/.test(event.revision)
        && typeof event.title === 'string'
        && typeof event.description === 'string' && typeof event.time === 'string') {
        return { status: body.status, event: { id: event.id, revision: event.revision, title: event.title, description: event.description, time: event.time } };
      }
    }
    if (response.status === 401) return { status: 'unauthenticated' };
    if (response.status === 403) return { status: 'denied' };
    if (response.status === 409) return { status: 'conflict' };
    if (response.status === 400) return { status: 'invalid' };
    return { status: 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  }
}

export async function updateCalendarEvent(
  input: CalendarUpdateInput,
  options: { fetcher?: typeof fetch; idempotencyKey?: string } = {},
): Promise<CalendarUpdateResult> {
  const fetcher = options.fetcher ?? fetch;
  const idempotencyKey = options.idempotencyKey ?? crypto.randomUUID();
  try {
    const response = await fetcher(`/api/community-life/calendar/events/${encodeURIComponent(input.eventId)}`, {
      method: 'PATCH',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
      body: JSON.stringify({
        expected: input.expected,
        title: input.title,
        description: input.description,
        time: input.time,
      }),
    });
    const body = await response.json() as Record<string, unknown>;
    if (response.status === 200 && (body.status === 'updated' || body.status === 'replayed')
      && body.event && typeof body.event === 'object') {
      const event = body.event as Record<string, unknown>;
      if (event.id === input.eventId && typeof event.revision === 'string' && /^synthetic-r[1-9][0-9]*$/.test(event.revision)
        && typeof event.title === 'string'
        && typeof event.description === 'string' && typeof event.time === 'string') {
        return { status: body.status, event: { id: input.eventId, revision: event.revision, title: event.title, description: event.description, time: event.time } };
      }
    }
    if (response.status === 401) return { status: 'unauthenticated' };
    if (response.status === 403) return { status: 'denied' };
    if (response.status === 409) return { status: 'conflict' };
    if (response.status === 400) return { status: 'invalid' };
    return { status: 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  }
}
