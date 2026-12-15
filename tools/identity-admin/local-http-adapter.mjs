import { createHash, randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import {
  SYNTHETIC_IDENTITY_FIXTURES,
  SYNTHETIC_IDENTITY_HTTP_FIELDS,
  SYNTHETIC_IDENTITY_HTTP_PATHS,
  SYNTHETIC_IDENTITY_OPERATIONS,
} from './local-http-contract.mjs';

const sessionKey = token => createHash('sha256').update(token).digest('hex');
const COOKIE_NAME = 'mad_synthetic_identity_session';
const FIXTURE_IDS = new Set(SYNTHETIC_IDENTITY_FIXTURES);
const OPERATIONS = new Set(SYNTHETIC_IDENTITY_OPERATIONS);
const TARGET_FOR_OPERATION = Object.freeze({
  memberAdmit: 'target:admit',
  memberRemove: 'target:remove',
  candidateAppoint: 'target:candidate',
  siteAdminAppoint: 'target:site-admin',
});
const NO_STORE = Object.freeze({
  'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
  pragma: 'no-cache',
  expires: '0',
  'x-content-type-options': 'nosniff',
});

const isPublicRuntime = () => typeof process !== 'undefined'
  && (process.env.NODE_ENV === 'production' || process.env.CF_PAGES === '1' || process.env.MAD_PUBLIC_PREVIEW === '1');

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...NO_STORE, 'content-type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

function cookieToken(request) {
  const raw = request.headers.get('cookie');
  if (!raw) return null;
  const matches = raw.split(';').map(part => part.trim()).filter(part => part.startsWith(`${COOKIE_NAME}=`));
  if (matches.length !== 1) return null;
  const token = matches[0].slice(COOKIE_NAME.length + 1);
  return /^synthetic-session-[0-9a-f-]{36}$/.test(token) ? token : null;
}

async function strictJson(request, ...shapes) {
  if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return null;
  let body;
  try {
    const text = await request.text();
    if (text.length === 0 || text.length > 2048) return null;
    body = JSON.parse(text);
  } catch { return null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (!shapes.some(shape => keys.length === shape.length && keys.every(key => shape.includes(key)))) return null;
  return body;
}

function clearCookie() {
  return { 'set-cookie': `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` };
}

/**
 * Opt-in, local-only adapter for synthetic identity/admin acceptance tests.
 * Do not import this adapter from apps/api/src/index.ts or a web/Preview entry point.
 */
export function createSyntheticIdentityAdminLocalHttpAdapter(composition, { enabled = false, now = () => Date.now(), signIn } = {}) {
  if (enabled !== true) throw new Error('synthetic identity HTTP adapter requires explicit opt-in');
  if (isPublicRuntime()) throw new Error('synthetic identity HTTP adapter is unavailable in public/production runtimes');
  if (!composition?.asServerPrincipal || !composition?.prepare || !composition?.rosterReads || !composition?.memberRemovalReadiness) {
    throw new TypeError('synthetic identity composition is required');
  }

  const sessions = new Map();
  const app = new Hono();
  app.onError(() => json({ error: 'internal_error' }, 500));
  app.notFound(() => json({ error: 'not_found' }, 404));

  async function currentSession(request) {
    const token = cookieToken(request);
    const key = token ? sessionKey(token) : null;
    const session = key ? sessions.get(key) : null;
    if (!session) return null;
    if (session.expiresAt <= now()) {
      sessions.delete(key);
      return null;
    }
    try {
      const check = await composition.rosterReads.list(session.principal.context);
      if (check.status !== 'ok') {
        sessions.delete(key);
        return null;
      }
      return session;
    } catch {
      sessions.delete(key);
      return null;
    }
  }

  app.post(SYNTHETIC_IDENTITY_HTTP_PATHS.session, async context => {
    const body = await strictJson(context.req.raw, SYNTHETIC_IDENTITY_HTTP_FIELDS.signInRequest, SYNTHETIC_IDENTITY_HTTP_FIELDS.providerSignInRequest);
    if (!body) return json({ error: 'invalid_request' }, 400);
    let fixtureId;
    let principal;
    try {
      fixtureId = Object.hasOwn(body, 'fixtureId') ? body.fixtureId : await signIn?.resolve(body);
      if (!FIXTURE_IDS.has(fixtureId)) {
        return Object.hasOwn(body, 'fixtureId')
          ? json({ error: 'invalid_request' }, 400)
          : json({ error: 'restricted' }, 403);
      }
      principal = composition.asServerPrincipal(fixtureId);
    } catch { return json({ error: 'restricted' }, 403); }
    const current = await composition.rosterReads.list(principal.context);
    if (current.status !== 'ok') return json({ error: 'restricted' }, 403);
    const token = `synthetic-session-${randomUUID()}`;
    sessions.set(sessionKey(token), { fixtureId, principal, expiresAt: now() + 10 * 60 * 1000 });
    return json({ status: 'signed-in', fixtureId }, 200, {
      'set-cookie': `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=600`,
    });
  });

  app.get(SYNTHETIC_IDENTITY_HTTP_PATHS.session, async context => {
    const session = await currentSession(context.req.raw);
    if (!session) return json({ error: 'unauthorized' }, 401, clearCookie());
    return json({ status: 'active' });
  });

  app.get(SYNTHETIC_IDENTITY_HTTP_PATHS.roster, async context => {
    const session = await currentSession(context.req.raw);
    if (!session) return json({ error: 'unauthorized' }, 401, clearCookie());
    const result = await composition.rosterReads.list(session.principal.context);
    if (result.status !== 'ok') return json({ error: 'restricted' }, 403, clearCookie());
    return json({ status: 'ok', projectionContext: result.value.projectionContext, items: result.value.items });
  });

  app.get(`${SYNTHETIC_IDENTITY_HTTP_PATHS.rosterProfiles}/:profileRef`, async context => {
    const session = await currentSession(context.req.raw);
    if (!session) return json({ error: 'not_found' }, 404, clearCookie());
    const url = new URL(context.req.url);
    const allowed = new Set(['period', 'from', 'to']);
    for (const key of url.searchParams.keys()) if (!allowed.has(key)) return json({ error: 'invalid_query' }, 400);
    const periods = url.searchParams.getAll('period'); const froms = url.searchParams.getAll('from'); const tos = url.searchParams.getAll('to');
    if (periods.length > 1 || froms.length > 1 || tos.length > 1) return json({ error: 'invalid_query' }, 400);
    const period = periods[0] ?? 'all';
    if (!['all', 'current-month', 'current-year', 'custom'].includes(period)) return json({ error: 'invalid_query' }, 400);
    const from = froms[0]; const to = tos[0];
    if ((from !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(from)) || (to !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(to)) || (period !== 'custom' && (from !== undefined || to !== undefined))) return json({ error: 'invalid_query' }, 400);
    const reference = context.req.param('profileRef');
    if (!reference || reference.length > 128) return json({ error: 'not_found' }, 404);
    const result = await composition.rosterReads.profile(session.principal.context, reference, {
      period,
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    });
    if (result.status === 'found') return json(result.value);
    if (result.status === 'not-found') return json({ error: 'not_found' }, 404);
    if (result.status === 'invalid-period') return json({ error: 'invalid_query' }, 400);
    return json({ error: 'internal_error' }, 500);
  });

  app.get(SYNTHETIC_IDENTITY_HTTP_PATHS.memberRemoveReadiness, async context => {
    const session = await currentSession(context.req.raw);
    if (!session) return json({ error: 'restricted' }, 403, clearCookie());
    let readiness;
    try { readiness = await composition.memberRemovalReadiness(session.principal.context); }
    catch { return json({ error: 'restricted' }, 403); }
    // Operation-specific denial does not revoke an otherwise valid principal session.
    // Only currentSession's failed revalidation clears the cookie.
    if (!readiness?.applicable || !readiness?.procedureConfirmed) return json({ error: 'restricted' }, 403);
    return json({ operation: 'memberRemove', applicable: true, procedureConfirmed: true });
  });

  app.post(SYNTHETIC_IDENTITY_HTTP_PATHS.operations, async context => {
    const session = await currentSession(context.req.raw);
    if (!session) return json({ error: 'unauthorized' }, 401, clearCookie());
    const body = await strictJson(context.req.raw, SYNTHETIC_IDENTITY_HTTP_FIELDS.operationRequest);
    if (!body || typeof body.operation !== 'string' || !OPERATIONS.has(body.operation)) return json({ error: 'invalid_request' }, 400);
    const targetRef = TARGET_FOR_OPERATION[body.operation];
    const target = await composition.readTarget(targetRef);
    if (!target) return json({ error: 'forbidden' }, 403);
    const revisionMatch = /^person-r([1-9][0-9]*)$/.exec(target.revision);
    if (!revisionMatch) return json({ error: 'forbidden' }, 403);
    const appliedMemberAdmit = body.operation === 'memberAdmit'
      && target.role?.status === 'confirmed'
      && target.role.value === 'Member'
      && target.membershipStatus === 'active';
    const appliedCandidateAppoint = body.operation === 'candidateAppoint'
      && target.role?.status === 'confirmed'
      && target.role.value === 'Candidate'
      && target.membershipStatus === 'former';
    const appliedSiteAdminAppoint = body.operation === 'siteAdminAppoint'
      && target.siteAdminEligible === true
      && target.siteAdministrator === true;
    const targetRevision = (target.membershipStatus === 'former' && body.operation === 'memberRemove') || appliedMemberAdmit || appliedCandidateAppoint || appliedSiteAdminAppoint
      ? Math.max(1, Number(revisionMatch[1]) - 1)
      : Number(revisionMatch[1]);
    const commandId = `synthetic-command:${session.fixtureId}:${body.operation}:${target.personId}:person-r${targetRevision}`;
    let prepared;
    try {
      prepared = await composition.prepare(session.fixtureId, body.operation, targetRef, commandId);
    } catch {
      return json({ error: 'forbidden' }, 403);
    }
    const result = await session.principal.execute(prepared.command);
    if (result.status === 'committed') return json({ status: 'committed', operation: body.operation });
    if (result.status === 'conflict') return json({ error: 'conflict' }, 409);
    return json({ error: 'forbidden' }, 403);
  });

  app.all(SYNTHETIC_IDENTITY_HTTP_PATHS.roster, () => json({ error: 'method_not_allowed' }, 405, { allow: 'GET' }));
  app.all(`${SYNTHETIC_IDENTITY_HTTP_PATHS.rosterProfiles}/:profileRef`, () => json({ error: 'method_not_allowed' }, 405, { allow: 'GET' }));
  app.all(SYNTHETIC_IDENTITY_HTTP_PATHS.memberRemoveReadiness, () => json({ error: 'method_not_allowed' }, 405, { allow: 'GET' }));
  app.all(SYNTHETIC_IDENTITY_HTTP_PATHS.operations, () => json({ error: 'method_not_allowed' }, 405, { allow: 'POST' }));
  app.all(SYNTHETIC_IDENTITY_HTTP_PATHS.session, () => json({ error: 'method_not_allowed' }, 405, { allow: 'GET, POST' }));
  return Object.assign(app, {
    async resolvePrincipal(request) {
      return (await currentSession(request))?.principal.context ?? null;
    },
  });
}
