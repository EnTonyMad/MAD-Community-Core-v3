export type CalendarCreateInput = Readonly<{
  title: string;
  description: string;
  time: string;
  audience: string;
}>;

export type CalendarCreateResult =
  | Readonly<{ status: 'created' | 'replayed'; event: { id: string; title: string; description: string; time: string } }>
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
      if (typeof event.id === 'string' && typeof event.title === 'string'
        && typeof event.description === 'string' && typeof event.time === 'string') {
        return { status: body.status, event: { id: event.id, title: event.title, description: event.description, time: event.time } };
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
