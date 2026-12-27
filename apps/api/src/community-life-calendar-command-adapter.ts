import { Hono } from 'hono';
import type {
  CommunityLifeCalendarCommandApplication,
  CommunityLifeCommandContext,
} from '../../../modules/community/src/community-life-calendar-command.ts';

/** Feature-owned HTTP adapter; the shared API entrypoint intentionally does not mount it. */
export function createCommunityLifeCalendarCommandAdapter(dependencies: {
  application: CommunityLifeCalendarCommandApplication;
  /** Must resolve a trusted server session, never a client-supplied principal/grant. */
  resolveContext(request: Request): Promise<CommunityLifeCommandContext | null>;
}): Hono {
  const app = new Hono();
  app.get('/community-life/calendar/events', async context => {
    const headers = { 'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate', 'Vary': 'authorization, cookie', 'X-Content-Type-Options': 'nosniff', 'Content-Type': 'application/json; charset=utf-8' };
    let principal: CommunityLifeCommandContext | null;
    try { principal = await dependencies.resolveContext(context.req.raw); }
    catch { principal = null; }
    if (!principal) return context.req.header('Cookie')
      ? context.json({ allowed: false, audiences: [] }, 200, headers)
      : context.json({ status: 'unauthenticated' }, 401, headers);

    const capability = await dependencies.application.listCreatableAudiences(principal);
    return context.json({ allowed: capability.allowed, audiences: capability.audiences }, 200, headers);
  });
  app.post('/community-life/calendar/events', async context => {
    const headers = { 'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate', 'Vary': 'authorization, cookie', 'X-Content-Type-Options': 'nosniff', 'Content-Type': 'application/json; charset=utf-8' };
    let principal: CommunityLifeCommandContext | null;
    try { principal = await dependencies.resolveContext(context.req.raw); }
    catch { principal = null; }
    if (!principal) return context.json({ status: context.req.header('Cookie') ? 'denied' : 'unauthenticated' }, context.req.header('Cookie') ? 403 : 401, headers);

    let body: unknown;
    try { body = await context.req.json(); }
    catch { return context.json({ status: 'invalid' }, 400, headers); }
    const key = context.req.header('Idempotency-Key');
    const result = await dependencies.application.createEvent(principal, key ?? '', body);
    switch (result.status) {
      case 'created': return context.json({ status: result.status, event: result.event }, 201, headers);
      case 'replayed': return context.json({ status: result.status, event: result.event }, 200, headers);
      case 'denied': return context.json({ status: result.status }, 403, headers);
      case 'invalid': return context.json({ status: result.status }, 400, headers);
      case 'conflict': return context.json({ status: result.status }, 409, headers);
      case 'unavailable': return context.json({ status: result.status }, 503, headers);
    }
  });
  app.patch('/community-life/calendar/events/:eventId', async context => {
    const headers = { 'Cache-Control': 'private, no-store, no-cache, max-age=0, must-revalidate', 'Vary': 'authorization, cookie', 'X-Content-Type-Options': 'nosniff', 'Content-Type': 'application/json; charset=utf-8' };
    let principal: CommunityLifeCommandContext | null;
    try { principal = await dependencies.resolveContext(context.req.raw); }
    catch { principal = null; }
    if (!principal) return context.json({ status: context.req.header('Cookie') ? 'denied' : 'unauthenticated' }, context.req.header('Cookie') ? 403 : 401, headers);

    let body: unknown;
    try { body = await context.req.json(); }
    catch { return context.json({ status: 'invalid' }, 400, headers); }
    const key = context.req.header('Idempotency-Key');
    const result = await dependencies.application.updateEvent(principal, key ?? '', context.req.param('eventId'), body);
    switch (result.status) {
      case 'updated': return context.json({ status: result.status, event: result.event }, 200, headers);
      case 'replayed': return context.json({ status: result.status, event: result.event }, 200, headers);
      case 'denied': return context.json({ status: result.status }, 403, headers);
      case 'invalid': return context.json({ status: result.status }, 400, headers);
      case 'conflict': return context.json({ status: result.status }, 409, headers);
      case 'unavailable': return context.json({ status: result.status }, 503, headers);
    }
  });
  return app;
}
