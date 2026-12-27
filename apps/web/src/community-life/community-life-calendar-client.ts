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

export type CalendarCurrentEvent = Readonly<{
  key: string;
  date: string;
  title: Readonly<{ ru: string; uk: string; en: string }>;
  description: Readonly<{ ru: string; uk: string; en: string }>;
  revision: string;
  time: { status: 'confirmed'; value: string };
}>;
export type CalendarProjectionResult = Readonly<{ status: 'ready'; event: CalendarCurrentEvent }>
  | Readonly<{ status: 'restricted' | 'missing' | 'unavailable' }>;

function isLocaleText(value: unknown): value is CalendarCurrentEvent['title'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const text = value as Record<string, unknown>;
  return typeof text.ru === 'string' && typeof text.uk === 'string' && typeof text.en === 'string';
}

export type CalendarCreationCapabilityResult =
  | Readonly<{ status: 'ready'; audiences: readonly string[] }>
  | Readonly<{ status: 'disabled' | 'restricted' | 'unavailable' }>;

/** Read server-approved audiences for calendar creation; never trust client-side grants. */
export async function readCalendarCreationCapability(
  options: { fetcher?: typeof fetch } = {},
): Promise<CalendarCreationCapabilityResult> {
  const fetcher = options.fetcher ?? fetch;
  try {
    const response = await fetcher('/api/community-life/calendar/events', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json' },
    });
    if (response.status === 401 || response.status === 403) return { status: 'restricted' };
    if (response.status === 404 || response.status === 405) return { status: 'disabled' };
    if (!response.ok) return { status: 'unavailable' };
    const body = await response.json() as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { status: 'unavailable' };
    if (body.allowed !== true || !Array.isArray(body.audiences)) return { status: 'disabled' };
    const audiences = [...new Set(
      body.audiences
        .filter((item): item is string => typeof item === 'string')
        .map(item => item.trim())
        .filter(item => item.length > 0 && item.length <= 120),
    )];
    return audiences.length > 0 ? { status: 'ready', audiences } : { status: 'disabled' };
  } catch {
    return { status: 'unavailable' };
  }
}

/** Re-read the existing protected calendar projection after a stale edit; never trust a write response to resolve a conflict. */
export async function readCalendarProjection(
  eventId: string,
  options: { fetcher?: typeof fetch } = {},
): Promise<CalendarProjectionResult> {
  const fetcher = options.fetcher ?? fetch;
  try {
    const response = await fetcher('/api/community-life/home', {
      method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
    });
    if (response.status === 401 || response.status === 403) return { status: 'restricted' };
    if (!response.ok) return { status: 'unavailable' };
    const body = await response.json() as Record<string, unknown>;
    const calendar = body?.calendar;
    if (!calendar || typeof calendar !== 'object' || Array.isArray(calendar)) return { status: 'unavailable' };
    const area = calendar as Record<string, unknown>;
    if (area.status === 'restricted') return { status: 'restricted' };
    if ((area.status !== 'ready' && area.status !== 'empty') || !Array.isArray(area.items)) return { status: 'unavailable' };
    const item = area.items.find(candidate => !!candidate && typeof candidate === 'object'
      && (candidate as Record<string, unknown>).key === eventId) as Record<string, unknown> | undefined;
    if (!item) return { status: 'missing' };
    const time = item.time;
    if (typeof item.key !== 'string' || typeof item.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.date)
      || !isLocaleText(item.title) || !isLocaleText(item.description)
      || typeof item.revision !== 'string' || !/^(?:synthetic-)?r[1-9][0-9]*$/.test(item.revision)
      || !time || typeof time !== 'object' || (time as Record<string, unknown>).status !== 'confirmed'
      || typeof (time as Record<string, unknown>).value !== 'string'
      || !Number.isFinite(Date.parse((time as Record<string, unknown>).value as string))) return { status: 'unavailable' };
    return { status: 'ready', event: item as unknown as CalendarCurrentEvent };
  } catch {
    return { status: 'unavailable' };
  }
}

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
      if (typeof event.id === 'string' && /^(?:calendar|synthetic)-[a-z0-9-]{1,80}$/.test(event.id) && typeof event.revision === 'string' && /^(?:synthetic-)?r[1-9][0-9]*$/.test(event.revision)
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
      if (event.id === input.eventId && typeof event.revision === 'string' && /^(?:synthetic-)?r[1-9][0-9]*$/.test(event.revision)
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
