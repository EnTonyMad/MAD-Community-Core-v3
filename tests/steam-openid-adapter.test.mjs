import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSteamOpenIdAdapter,
  OPENID_2_NAMESPACE,
  STEAM_OPENID_ENDPOINT,
  STEAM_LOGOUT_PATH,
  resolveSteamSessionPrincipal,
} from '../apps/api/src/steam-openid-adapter.ts';

const ORIGIN = 'https://mad.example';
const START = '/auth/steam/start';
const CALLBACK = '/auth/steam/callback';
const SESSION_COOKIE = '__Host-mad_session';
const STEAM_ID = '76561198000000000';
const NOW = Date.parse('2026-12-16T16:00:00.000Z');

function fixture({
  linkStatus = 'confirmed', membershipStatus = 'active', providerValid = true, accessStatus = 'issued',
  linkRevisionChangeOnRecheck = false, membershipChangeOnRecheck = false, revokeFailure = false,
} = {}) {
  let currentTime = NOW;
  let revoked = false;
  const states = new Map();
  const calls = { link: [], membership: [], issue: [], verify: [] };
  const statePort = {
    async createIfAbsent(key, value) {
      if (states.has(key)) return false;
      states.set(key, value);
      return true;
    },
    async consume(key, now) {
      const state = states.get(key);
      states.delete(key);
      return state && state.expiresAt > now ? state : null;
    },
  };
  const accountLinks = {
    async resolveConfirmed(input) {
      calls.link.push(input);
      if (linkStatus !== 'confirmed') return { status: linkStatus };
      return {
        status: 'confirmed', personRef: 'person:canonical-1', evidenceRef: 'evidence:admin-confirmed-link',
        identityRevision: linkRevisionChangeOnRecheck && calls.link.length > 1 ? 'identity-r5' : 'identity-r4',
      };
    },
  };
  const memberships = {
    async currentMembership(personRef) {
      calls.membership.push(personRef);
      if (membershipChangeOnRecheck && calls.membership.length > 1) return { status: 'inactive' };
      return membershipStatus === 'active'
        ? { status: 'active', communityRevision: 'community-r9' }
        : { status: membershipStatus };
    },
  };
  const access = {
    async issueSession(input) {
      calls.issue.push(input);
      return accessStatus === 'issued'
        ? { status: 'issued', token: 's'.repeat(43), expiresAt: input.notAfter }
        : { status: accessStatus };
    },
    async resolveCurrentSession(token, now) {
      if (revoked || token !== 's'.repeat(43) || now >= NOW + 90 * 24 * 60 * 60 * 1000) return null;
      return { principalId: 'principal:canonical-1', sessionId: 'session:durable-1', accessRevision: 'access-r9' };
    },
    async revokeCurrentSession(token, now) {
      if (!await this.resolveCurrentSession(token, now)) return false;
      if (revokeFailure) throw new Error('synthetic D1 failure');
      revoked = true;
      return true;
    },
  };
  const fetchProvider = async (url, init) => {
    calls.verify.push({ url, init });
    assert.equal(url, STEAM_OPENID_ENDPOINT);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'manual');
    assert.equal(new URLSearchParams(init.body).get('openid.mode'), 'check_authentication');
    if (providerValid === 'transport') throw new TypeError('synthetic private transport details');
    if (providerValid === 'redirect') return new Response(`ns:${OPENID_2_NAMESPACE}\nis_valid:true\n`, { status: 302, headers: { location: 'https://attacker.example/' } });
    if (providerValid === 'forbidden') return new Response('synthetic private provider body', { status: 403 });
    if (providerValid === 'ratelimit') return new Response('limited', { status: 429 });
    if (providerValid === 'bad-format') return new Response('is_valid:true\n', { status: 200 });
    return new Response(providerValid === 'oversized'
      ? 'x'.repeat(4097)
      : providerValid
        ? `ns:${OPENID_2_NAMESPACE}\nis_valid:true\n`
        : `ns:${OPENID_2_NAMESPACE}\nis_valid:false\n`,
    { status: 200, headers: { 'content-type': 'text/plain' } });
  };
  const app = createSteamOpenIdAdapter({
    publicOrigin: ORIGIN,
    startPath: START,
    callbackPath: CALLBACK,
    sessionCookieName: SESSION_COOKIE,
    states: statePort,
    accountLinks,
    memberships,
    access,
    now: () => currentTime,
    fetchProvider,
  });
  return { app, access, calls, states, setNow(value) { currentTime = value; }, revoke() { revoked = true; } };
}

async function begin(app) {
  const response = await app.request(`${ORIGIN}${START}`);
  assert.equal(response.status, 303);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  const redirect = new URL(response.headers.get('location'));
  assert.equal(redirect.origin, 'https://steamcommunity.com');
  assert.equal(redirect.pathname, '/openid/login');
  assert.equal(redirect.searchParams.get('openid.ns'), OPENID_2_NAMESPACE);
  assert.equal(redirect.searchParams.get('openid.mode'), 'checkid_setup');
  const returnTo = redirect.searchParams.get('openid.return_to');
  const state = new URL(returnTo).searchParams.get('state');
  const setCookie = response.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /__Host-mad_steam_state=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=300/);
  const stateCookie = setCookie.split(';', 1)[0];
  return { returnTo, state, stateCookie };
}

function callbackUrl(returnTo, now = NOW, extras = {}) {
  const url = new URL(returnTo);
  const values = {
    'openid.ns': OPENID_2_NAMESPACE,
    'openid.mode': 'id_res',
    'openid.op_endpoint': STEAM_OPENID_ENDPOINT,
    'openid.claimed_id': `https://steamcommunity.com/openid/id/${STEAM_ID}`,
    'openid.identity': `https://steamcommunity.com/openid/id/${STEAM_ID}`,
    'openid.return_to': returnTo,
    'openid.response_nonce': `${new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z')}nonce-1`,
    'openid.assoc_handle': 'steam-association-1',
    'openid.signed': 'op_endpoint,claimed_id,identity,return_to,response_nonce',
    'openid.sig': 'synthetic-provider-signature',
    ...extras,
  };
  for (const [key, value] of Object.entries(values)) url.searchParams.set(key, value);
  return url.toString();
}

test('Steam OpenID callback verifies provider assertion, confirmed account link, active membership, then asks Access for a bounded session', async () => {
  const f = fixture();
  const challenge = await begin(f.app);
  const response = await f.app.request(callbackUrl(challenge.returnTo), { headers: { cookie: challenge.stateCookie } });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), `${ORIGIN}/`);
  assert.equal(await response.text(), '');
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  const cookie = response.headers.get('set-cookie') ?? '';
  assert.match(cookie, new RegExp(`${SESSION_COOKIE}=s{43}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${90 * 24 * 60 * 60}`));
  assert.match(cookie, /__Host-mad_steam_state=; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=0/);
  assert.deepEqual(f.calls.link, [
    { provider: 'steam', subject: STEAM_ID, at: NOW },
    { provider: 'steam', subject: STEAM_ID, at: NOW },
  ]);
  assert.deepEqual(f.calls.membership, ['person:canonical-1', 'person:canonical-1']);
  assert.equal(f.calls.issue.length, 1);
  assert.deepEqual(f.calls.issue[0], {
    personRef: 'person:canonical-1', provider: 'steam', subject: STEAM_ID,
    authenticationMethod: 'steam-openid-2.0', identityRevision: 'identity-r4',
    expectedCommunityRevision: 'community-r9', notAfter: NOW + 90 * 24 * 60 * 60 * 1000,
  });

  const sessionRequest = new Request(`${ORIGIN}/protected`, { headers: { cookie: `${SESSION_COOKIE}=${'s'.repeat(43)}` } });
  assert.deepEqual(await resolveSteamSessionPrincipal(sessionRequest, f.access, SESSION_COOKIE, NOW), {
    principalId: 'principal:canonical-1', sessionId: 'session:durable-1', accessRevision: 'access-r9',
  });
  f.revoke();
  assert.equal(await resolveSteamSessionPrincipal(sessionRequest, f.access, SESSION_COOKIE, NOW), null);
});

test('Valve documented HTTP claimed ID is accepted only with exact identity and HTTPS provider verification', async () => {
  const claimed = `http://steamcommunity.com/openid/id/${STEAM_ID}`;
  const f = fixture();
  const challenge = await begin(f.app);
  const response = await f.app.request(callbackUrl(challenge.returnTo, NOW, {
    'openid.claimed_id': claimed, 'openid.identity': claimed,
  }), { headers: { cookie: challenge.stateCookie } });
  assert.equal(response.status, 303);
  assert.equal(f.calls.verify.length, 1);
  assert.equal(f.calls.verify[0].url, STEAM_OPENID_ENDPOINT);
  const checked = new URLSearchParams(f.calls.verify[0].init.body);
  assert.equal(checked.get('openid.claimed_id'), claimed);
  assert.equal(checked.get('openid.identity'), claimed);
  assert.equal(f.calls.issue[0].subject, STEAM_ID);

  for (const [claimedId, identity] of [
    [claimed, claimed.replace('http:', 'https:')],
    [claimed.replace('steamcommunity.com', 'steamcommunity.com.attacker.example'), claimed.replace('steamcommunity.com', 'steamcommunity.com.attacker.example')],
    [claimed.replace('steamcommunity.com', 'steamcommunity.com@attacker.example'), claimed.replace('steamcommunity.com', 'steamcommunity.com@attacker.example')],
    [claimed + '/extra', claimed + '/extra'],
  ]) {
    const rejected = fixture();
    const pending = await begin(rejected.app);
    const result = await rejected.app.request(callbackUrl(pending.returnTo, NOW, {
      'openid.claimed_id': claimedId, 'openid.identity': identity,
    }), { headers: { cookie: pending.stateCookie } });
    assert.equal(result.status, 401);
    assert.equal(result.headers.get('x-mad-steam-auth-stage'), 'callback.assertion.identity');
    assert.equal(rejected.calls.verify.length, 0);
    assert.equal(rejected.calls.issue.length, 0);
  }

  const unverified = fixture({ providerValid: false });
  const pending = await begin(unverified.app);
  const result = await unverified.app.request(callbackUrl(pending.returnTo, NOW, {
    'openid.claimed_id': claimed, 'openid.identity': claimed,
  }), { headers: { cookie: pending.stateCookie } });
  assert.equal(result.status, 401);
  assert.equal(result.headers.get('x-mad-steam-auth-stage'), 'callback.provider.signature-rejected');
  assert.equal(unverified.calls.issue.length, 0);
});

test('Steam Base64 nonce is preserved for HTTPS verification; invalid nonce and replay fail closed', async () => {
  const timestamp = new Date(NOW).toISOString().replace('.000Z', 'Z');
  const nonce = timestamp + 'abc+def/ghi=';
  const f = fixture();
  const challenge = await begin(f.app);
  const url = callbackUrl(challenge.returnTo, NOW, { 'openid.response_nonce': nonce });
  assert.match(url, /%2Bdef%2Fghi%3D/);
  const response = await f.app.request(url, { headers: { cookie: challenge.stateCookie } });
  assert.equal(response.status, 303);
  assert.equal(new URLSearchParams(f.calls.verify[0].init.body).get('openid.response_nonce'), nonce);
  const replay = await f.app.request(url, { headers: { cookie: challenge.stateCookie } });
  assert.equal(replay.status, 401);
  assert.equal(f.calls.verify.length, 1);
  assert.equal(f.calls.issue.length, 1);

  const maxNonce = timestamp + '!'.repeat(235);
  const max = fixture();
  const maxState = await begin(max.app);
  assert.equal((await max.app.request(callbackUrl(maxState.returnTo, NOW, { 'openid.response_nonce': maxNonce }), { headers: { cookie: maxState.stateCookie } })).status, 303);

  for (const [invalid, stage] of [
    [timestamp + 'abc def', 'callback.assertion.nonce-format'],
    [timestamp + 'abc\n', 'callback.assertion.nonce-format'],
    [timestamp + 'abc\u007f', 'callback.assertion.nonce-format'],
    [timestamp + 'x'.repeat(236), 'callback.assertion.nonce-format'],
    ['2026-11-31T16:00:00Zabc', 'callback.assertion.nonce-format'],
    [new Date(NOW - 6 * 60_000).toISOString().replace('.000Z', 'Z') + 'abc+/', 'callback.assertion.nonce-time'],
    [new Date(NOW + 61_000).toISOString().replace('.000Z', 'Z') + 'abc+/', 'callback.assertion.nonce-time'],
  ]) {
    const bad = fixture();
    const pending = await begin(bad.app);
    const failure = await bad.app.request(callbackUrl(pending.returnTo, NOW, { 'openid.response_nonce': invalid }), { headers: { cookie: pending.stateCookie } });
    assert.equal(failure.status, 401);
    assert.equal(failure.headers.get('x-mad-steam-auth-stage'), stage);
    const html = await failure.text();
    assert.ok(html.includes(stage));
    assert.ok(!html.includes(pending.state));
    assert.equal(bad.calls.verify.length, 0);
    assert.equal(bad.calls.issue.length, 0);
  }

  const rejected = fixture({ providerValid: false });
  const pending = await begin(rejected.app);
  const failure = await rejected.app.request(callbackUrl(pending.returnTo, NOW, { 'openid.response_nonce': nonce }), { headers: { cookie: pending.stateCookie } });
  assert.equal(failure.status, 401);
  assert.equal(failure.headers.get('x-mad-steam-auth-stage'), 'callback.provider.signature-rejected');
  assert.equal(rejected.calls.issue.length, 0);
});

test('Steam provider verification on legacy Workers uses manual redirect without following and reports only safe stages', async () => {
  for (const [providerValid, stage] of [
    ['redirect', 'callback.provider.redirect'],
    ['transport', 'callback.provider.transport'],
    ['forbidden', 'callback.provider.http-403'],
    ['ratelimit', 'callback.provider.http-429'],
    ['bad-format', 'callback.provider.response-format'],
    ['oversized', 'callback.provider.response-format'],
    [false, 'callback.provider.signature-rejected'],
  ]) {
    const f = fixture({ providerValid });
    const pending = await begin(f.app);
    const result = await f.app.request(callbackUrl(pending.returnTo), { headers: { cookie: pending.stateCookie } });
    assert.equal(result.status, 401);
    assert.equal(result.headers.get('x-mad-steam-auth-stage'), stage);
    assert.equal(f.calls.verify.length, 1);
    assert.equal(f.calls.verify[0].init.redirect, 'manual');
    assert.equal(f.calls.link.length, 0);
    assert.equal(f.calls.issue.length, 0);
    const html = await result.text();
    assert.ok(html.includes(stage));
    assert.doesNotMatch(html, /synthetic private|attacker\.example|openid\.sig/);
  }
});
 
test('Steam OpenID state is one-time and blocks callback replay before identity or Access calls repeat', async () => {
  const f = fixture();
  const challenge = await begin(f.app);
  const pending = [...f.states.values()][0];
  assert.equal(pending.callbackUri, `${ORIGIN}${CALLBACK}`);
  assert.equal(Object.hasOwn(pending, 'returnTo'), false);
  const url = callbackUrl(challenge.returnTo);
  const first = await f.app.request(url, { headers: { cookie: challenge.stateCookie } });
  assert.equal(first.status, 303);
  const replay = await f.app.request(url, { headers: { cookie: challenge.stateCookie } });
  assert.equal(replay.status, 401);
  assert.deepEqual(f.calls.issue.length, 1);
  assert.deepEqual(f.calls.link.length, 2);
  assert.equal(f.calls.verify.length, 1);
});

test('Steam sign out requires the exact same origin and confirms only a durable current-session revoke', async () => {
  const f = fixture();
  const cookie = `${SESSION_COOKIE}=${'s'.repeat(43)}`;
  const crossOrigin = await f.app.request(`${ORIGIN}${STEAM_LOGOUT_PATH}`, {
    method: 'POST', headers: { origin: 'https://attacker.example', cookie },
  });
  assert.equal(crossOrigin.status, 403);
  assert.equal(crossOrigin.headers.get('set-cookie'), null);
  assert.ok(await f.access.resolveCurrentSession('s'.repeat(43), NOW), 'rejected cross-origin request leaves the session active');

  const missingOrigin = await f.app.request(`${ORIGIN}${STEAM_LOGOUT_PATH}`, { method: 'POST', headers: { cookie } });
  assert.equal(missingOrigin.status, 403);
  assert.equal(missingOrigin.headers.get('set-cookie'), null);

  const logout = await f.app.request(`${ORIGIN}${STEAM_LOGOUT_PATH}`, {
    method: 'POST', headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin', cookie },
  });
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get('cache-control') ?? '', /no-store/);
  assert.match(logout.headers.get('set-cookie') ?? '', new RegExp(`${SESSION_COOKIE}=; Path=\\/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`));
  assert.equal(await f.access.resolveCurrentSession('s'.repeat(43), NOW), null, 'old credential stops resolving after confirmed revoke');
  const repeated = await f.app.request(`${ORIGIN}${STEAM_LOGOUT_PATH}`, {
    method: 'POST', headers: { origin: ORIGIN, cookie },
  });
  assert.equal(repeated.status, 403);
  assert.equal(repeated.headers.get('set-cookie'), null);

  const unavailable = fixture({ revokeFailure: true });
  const failed = await unavailable.app.request(`${ORIGIN}${STEAM_LOGOUT_PATH}`, {
    method: 'POST', headers: { origin: ORIGIN, cookie },
  });
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get('set-cookie'), null, 'an unconfirmed revoke does not expire the client cookie or claim success');
});

test('concurrent callbacks can consume one server-owned state only once', async () => {
  const f = fixture();
  const challenge = await begin(f.app);
  const url = callbackUrl(challenge.returnTo);
  const replies = await Promise.all([
    f.app.request(url, { headers: { cookie: challenge.stateCookie } }),
    f.app.request(url, { headers: { cookie: challenge.stateCookie } }),
  ]);
  assert.deepEqual(replies.map(reply => reply.status).sort(), [303, 401]);
  assert.equal(f.calls.issue.length, 1);
});

test('Steam OpenID rejects origin, cookie-state, endpoint, nonce, and signature mismatches fail-closed', async () => {
  const wrongOrigin = fixture();
  const challenge = await begin(wrongOrigin.app);
  const evilOrigin = callbackUrl(challenge.returnTo).replace(ORIGIN, 'https://attacker.example');
  assert.equal((await wrongOrigin.app.request(evilOrigin, { headers: { cookie: challenge.stateCookie } })).status, 400);
  assert.equal(wrongOrigin.calls.verify.length, 0);

  const wrongCookie = fixture();
  const second = await begin(wrongCookie.app);
  const stateFailure = await wrongCookie.app.request(callbackUrl(second.returnTo), { headers: { cookie: '__Host-mad_steam_state=synthetic-invalid-cookie' } });
  assert.equal(stateFailure.status, 401);
  assert.equal(stateFailure.headers.get('x-mad-steam-auth-stage'), 'callback.state');
  assert.match(stateFailure.headers.get('content-type') ?? '', /^text\/html/);
  const stateFailureHtml = await stateFailure.text();
  assert.match(stateFailureHtml, /Return to MAD and try again/);
  assert.match(stateFailureHtml, /callback\.state/);
  assert.doesNotMatch(stateFailureHtml, /synthetic-invalid-cookie|authentication_failed/);
  assert.equal(wrongCookie.calls.verify.length, 0);

  const badEndpoint = fixture();
  const third = await begin(badEndpoint.app);
  assert.equal((await badEndpoint.app.request(callbackUrl(third.returnTo, NOW, { 'openid.op_endpoint': 'https://attacker.example/openid' }), { headers: { cookie: third.stateCookie } })).status, 401);
  assert.equal(badEndpoint.calls.verify.length, 0);

  const badNonce = fixture();
  const fourth = await begin(badNonce.app);
  assert.equal((await badNonce.app.request(callbackUrl(fourth.returnTo, NOW - 6 * 60 * 1000), { headers: { cookie: fourth.stateCookie } })).status, 401);
  assert.equal(badNonce.calls.verify.length, 0);

  const badSignature = fixture({ providerValid: false });
  const fifth = await begin(badSignature.app);
  const providerFailure = await badSignature.app.request(callbackUrl(fifth.returnTo), { headers: { cookie: fifth.stateCookie } });
  assert.equal(providerFailure.status, 401);
  assert.equal(providerFailure.headers.get('x-mad-steam-auth-stage'), 'callback.provider.signature-rejected');
  assert.match(providerFailure.headers.get('cache-control') ?? '', /no-store/);
  assert.match(await providerFailure.text(), /Return to MAD and try again/);
  assert.equal(badSignature.calls.link.length, 0);
  assert.equal(badSignature.calls.issue.length, 0);

  const oversized = fixture({ providerValid: 'oversized' });
  const sixth = await begin(oversized.app);
  assert.equal((await oversized.app.request(callbackUrl(sixth.returnTo), { headers: { cookie: sixth.stateCookie } })).status, 401);
  assert.equal(oversized.calls.link.length, 0);
});

test('unconfirmed identity links, non-member accounts, expired state, and Access revision conflict cannot create sessions', async () => {
  const unlinked = fixture({ linkStatus: 'unknown' });
  const a = await begin(unlinked.app);
  assert.equal((await unlinked.app.request(callbackUrl(a.returnTo), { headers: { cookie: a.stateCookie } })).status, 401);
  assert.equal(unlinked.calls.issue.length, 0);

  const former = fixture({ membershipStatus: 'inactive' });
  const b = await begin(former.app);
  assert.equal((await former.app.request(callbackUrl(b.returnTo), { headers: { cookie: b.stateCookie } })).status, 401);
  assert.equal(former.calls.issue.length, 0);

  const expired = fixture();
  const c = await begin(expired.app);
  expired.setNow(NOW + 6 * 60 * 1000);
  assert.equal((await expired.app.request(callbackUrl(c.returnTo, NOW + 6 * 60 * 1000), { headers: { cookie: c.stateCookie } })).status, 401);
  assert.equal(expired.calls.issue.length, 0);

  const staleAccess = fixture({ accessStatus: 'conflict' });
  const d = await begin(staleAccess.app);
  const rejected = await staleAccess.app.request(callbackUrl(d.returnTo), { headers: { cookie: d.stateCookie } });
  assert.equal(rejected.status, 401);
  assert.equal(staleAccess.calls.issue.length, 1);
  assert.equal(rejected.headers.get('set-cookie')?.includes(`${SESSION_COOKIE}=`) ?? false, false);
});

test('identity-link and membership changes during login fail closed before Access creates a session', async () => {
  const changedLink = fixture({ linkRevisionChangeOnRecheck: true });
  const a = await begin(changedLink.app);
  assert.equal((await changedLink.app.request(callbackUrl(a.returnTo), { headers: { cookie: a.stateCookie } })).status, 401);
  assert.equal(changedLink.calls.issue.length, 0);

  const changedMembership = fixture({ membershipChangeOnRecheck: true });
  const b = await begin(changedMembership.app);
  assert.equal((await changedMembership.app.request(callbackUrl(b.returnTo), { headers: { cookie: b.stateCookie } })).status, 401);
  assert.equal(changedMembership.calls.issue.length, 0);
});

test('adapter requires trusted HTTPS configuration and durable server ports; it provides no in-memory production fallback', () => {
  assert.throws(() => createSteamOpenIdAdapter({
    publicOrigin: 'http://mad.example', startPath: START, callbackPath: CALLBACK,
    sessionCookieName: SESSION_COOKIE, states: {}, accountLinks: {}, memberships: {}, access: {},
  }), /HTTPS origin/);
  assert.throws(() => createSteamOpenIdAdapter({
    publicOrigin: ORIGIN, startPath: START, callbackPath: CALLBACK,
    sessionCookieName: SESSION_COOKIE, states: {}, accountLinks: {}, memberships: {}, access: {},
  }), /existing Identity, Community and Access ports/);
});
