import { Hono } from 'hono';
import {
  SYNTHETIC_IDENTITY_FIXTURES,
  SYNTHETIC_IDENTITY_HTTP_FIELDS,
  SYNTHETIC_IDENTITY_HTTP_PATHS,
  SYNTHETIC_IDENTITY_OPERATIONS,
} from './local-http-contract.mjs';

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
  return /^synthetic-session-[1-9][0-9]*$/.test(token) ? token : null;
}

async function strictJson(request, expectedKeys) {
  if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return null;
  let body;
  try {
    const text = await request.text();
    if (text.length === 0 || text.length > 2048) return null;
    body = JSON.parse(text);
  } catch { return null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (keys.length !== expectedKeys.length || keys.some(key => !expectedKeys.includes(key))) return null;
  return body;
}

function clearCookie() {
  return { 'set-cookie': `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` };
}

/**
 * Opt-in, local-only adapter for synthetic identity/admin acceptance tests.
 * Do not import this adapter from apps/api/src/index.ts or a web/Preview entry point.
 */
export function createSyntheticIdentityAdminLocalHttpAdapter(composition, { enabled = false, now = () => Date.now() } = {}) {
  if (enabled !== true) throw new Error('synthetic identity HTTP adapter requires explicit opt-in');
  if (isPublicRuntime()) throw new Error('synthetic identity HTTP adapter is unavailable in public/production runtimes');
  if (!composition?.asServerPrincipal || !composition?.prepare || !composition?.rosterReads) {
    throw new TypeError('synthetic identity composition is required');
  }

  const sessions = new Map();
  let sessionSequence = 0;
  const app = new Hono();
  app.onError(() => json({ error: 'internal_error' }, 500));
  app.notFound(() => json({ error: 'not_found' }, 404));

  async function currentSession(request) {
    const token = cookieToken(request);
    const session = token ? sessions.get(token) : null;
    if (!session) return null;
    if (session.expiresAt <= now()) {
      sessions.delete(token);
      return null;
    }
    try {
      const check = await composition.rosterReads.list(session.principal.context);
      if (check.status !== 'ok') {
        sessions.delete(token);
        return null;
      }
      return { ...session, token };
    } catch {
      sessions.delete(token);
      return null;
    }
  }

  app.post(SYNTHETIC_IDENTITY_HTTP_PATHS.session, async context => {
    const body = await strictJson(context.req.raw, SYNTHETIC_IDENTITY_HTTP_FIELDS.signInRequest);
    if (!body || typeof body.fixtureId !== 'string' || !FIXTURE_IDS.has(body.fixtureId)) return json({ error: 'invalid_request' }, 400);
    let principal;
    try { principal = composition.asServerPrincipal(body.fixtureId); } catch { return json({ error: 'restricted' }, 403); }
    // Sign-in selects a fixed server-owned fixture only; it cannot set a role or grant.
    const current = await composition.rosterReads.list(principal.context);
    if (current.status !== 'ok') return json({ error: 'restricted' }, 403);
    const token = `synthetic-session-${++sessionSequence}`;
    sessions.set(token, { fixtureId: body.fixtureId, principal, expiresAt: now() + 10 * 60 * 1000 });
    return json({ status: 'signed-in', fixtureId: body.fixtureId }, 200, {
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
    return json({ status: 'ok', items: result.value.items });
  });

  app.post(SYNTHETIC_IDENTITY_HTTP_PATHS.operations, async context => {
    const session = await currentSession(context.req.raw);
    if (!session) return json({ error: 'unauthorized' }, 401, clearCookie());
    const body = await strictJson(context.req.raw, SYNTHETIC_IDENTITY_HTTP_FIELDS.operationRequest);
    if (!body || typeof body.operation !== 'string' || !OPERATIONS.has(body.operation)) return json({ error: 'invalid_request' }, 400);
    const targetRef = TARGET_FOR_OPERATION[body.operation];
    let prepared;
    try {
      prepared = await composition.prepare(session.fixtureId, body.operation, targetRef);
    } catch {
      return json({ error: 'forbidden' }, 403);
    }
    const result = await session.principal.execute(prepared.command);
    if (result.status === 'committed') return json({ status: 'committed', operation: body.operation });
    if (result.status === 'conflict') return json({ error: 'conflict' }, 409);
    return json({ error: 'forbidden' }, 403);
  });

  app.all(SYNTHETIC_IDENTITY_HTTP_PATHS.roster, () => json({ error: 'method_not_allowed' }, 405, { allow: 'GET' }));
  app.all(SYNTHETIC_IDENTITY_HTTP_PATHS.operations, () => json({ error: 'method_not_allowed' }, 405, { allow: 'POST' }));
  app.all(SYNTHETIC_IDENTITY_HTTP_PATHS.session, () => json({ error: 'method_not_allowed' }, 405, { allow: 'GET, POST' }));
  return app;
}
