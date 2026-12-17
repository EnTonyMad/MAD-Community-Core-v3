import http from 'node:http';
import { access, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSyntheticMatchesHttpHarness } from '../tests/support/matches-http-harness.mjs';
import { createUnifiedImportHttpFixture } from '../tests/support/persistence/unified-import-http-fixture.mjs';
import { createIdentityAdminHttpFixture } from './identity-admin/local-http-fixture.mjs';
import { openSyntheticIdentityState } from './identity-admin/local-state-store.mjs';
import { SYNTHETIC_IDENTITY_HTTP_PATHS } from './identity-admin/local-http-contract.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = path.join(repoRoot, 'apps/web/dist');
const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.png', 'image/png'], ['.woff2', 'font/woff2'], ['.svg', 'image/svg+xml'], ['.txt', 'text/plain; charset=utf-8'],
]);

async function writeWebResponse(response, outgoing) {
  outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
  outgoing.end(Buffer.from(await response.arrayBuffer()));
}

async function readRequest(request, port) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) for (const part of value) headers.append(name, part);
    else if (value !== undefined) headers.set(name, value);
  }
  const method = request.method ?? 'GET';
  const chunks = [];
  if (method !== 'GET' && method !== 'HEAD') for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const body = Buffer.concat(chunks);
  return new Request(`http://127.0.0.1:${port}${request.url ?? '/'}`, {
    method, headers, ...(body.length ? { body, duplex: 'half' } : {}),
  });
}

async function createPersistentIdentityAdminDemoFixture(filename) {
  const stateStore = openSyntheticIdentityState(filename);
  let identity;
  let matches;
  try {
    identity = await createIdentityAdminHttpFixture({ optIn: true, host: '127.0.0.1', stateStore });
    matches = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
    const privatePaths = new Set(Object.values(SYNTHETIC_IDENTITY_HTTP_PATHS));
    async function forwardIdentity(request, pathname) {
      const url = new URL(request.url);
      const body = ['GET', 'HEAD'].includes(request.method) ? undefined : await request.arrayBuffer();
      return fetch(new URL(`${pathname}${url.search}`, identity.baseUrl), {
        method: request.method,
        headers: request.headers,
        ...(body ? { body } : {}),
      });
    }
    const fixture = {
      async fetch(request) {
        const url = new URL(request.url);
        if (privatePaths.has(url.pathname)) {
          return forwardIdentity(request, url.pathname);
        }
        if (request.method === 'GET' && url.pathname === '/api/roster') {
          const response = await forwardIdentity(request, SYNTHETIC_IDENTITY_HTTP_PATHS.roster);
          if (!response.ok) return response;
          const body = await response.json();
          if (body?.status !== 'ok' || typeof body.projectionContext !== 'string' || !Array.isArray(body.items)) {
            return new Response('{"error":"invalid_roster_projection"}', { status: 502, headers: { 'cache-control': 'private, no-store', 'content-type': 'application/json; charset=utf-8' } });
          }
          const headers = new Headers(response.headers);
          headers.delete('content-length');
          headers.set('content-type', 'application/json; charset=utf-8');
          return new Response(JSON.stringify({ projectionContext: body.projectionContext, items: body.items }), { status: 200, headers });
        }
        const profilePrefix = '/api/roster/profiles/';
        if (request.method === 'GET' && url.pathname.startsWith(profilePrefix)) {
          const profileRef = url.pathname.slice(profilePrefix.length);
          if (!profileRef || profileRef.includes('/')) return new Response('{"error":"not_found"}', { status: 404, headers: { 'cache-control': 'private, no-store', 'content-type': 'application/json; charset=utf-8' } });
          return forwardIdentity(request, `${SYNTHETIC_IDENTITY_HTTP_PATHS.rosterProfiles}/${profileRef}`);
        }
        return matches.fetch(request);
      },
      async close() {
        try { await identity.close(); }
        finally {
          try { await matches.close(); }
          finally { stateStore.close(); }
        }
      },
    };
    return { fixture, privatePaths: [...privatePaths] };
  } catch (error) {
    try { await identity?.close(); }
    finally {
      try { await matches?.close(); }
      finally { stateStore.close(); }
    }
    throw error;
  }
}

export async function startConnectedMatchesDemo({
  port = 4173,
  fixture,
  fixtureFactory,
  privatePaths = [],
  fixtureOptions = { scenario: 'archive' },
} = {}) {
  if (fixture !== undefined && fixtureFactory !== undefined) {
    throw new TypeError('Pass either fixture or fixtureFactory, not both');
  }
  const activeFixture = fixture ?? (fixtureFactory
    ? await fixtureFactory(fixtureOptions)
    : createSyntheticMatchesHttpHarness(fixtureOptions));
  if (!activeFixture || typeof activeFixture.fetch !== 'function' || typeof activeFixture.close !== 'function') {
    throw new TypeError('The demo fixture must provide fetch(request) and close()');
  }
  const server = http.createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url ?? '/', 'http://127.0.0.1');
      if (url.pathname === '/api' || url.pathname.startsWith('/api/') || privatePaths.includes(url.pathname)) {
        await writeWebResponse(await activeFixture.fetch(await readRequest(incoming, port)), outgoing);
        return;
      }
      const requested = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      let filePath = path.resolve(webRoot, `.${requested}`);
      if (!filePath.startsWith(`${webRoot}${path.sep}`)) { outgoing.writeHead(404); outgoing.end(); return; }
      try { if ((await stat(filePath)).isDirectory()) filePath = path.join(filePath, 'index.html'); await access(filePath); }
      catch { filePath = path.join(webRoot, 'index.html'); }
      let bytes = await readFile(filePath);
      // Only the existing, explicit unified synthetic browser opt-in may expose
      // the local preview's write form. Public/static Preview keeps its marker.
      if (requested === '/community-life-preview.html' && process.env.MAD_UNIFIED_ARTIFACTS) {
        const html = bytes.toString('utf8');
        const marker = '<p class="public-preview-banner" hidden></p>';
        if (!html.includes(marker)) throw new Error('Isolated calendar preview marker is missing.');
        bytes = Buffer.from(html.replace(marker, ''), 'utf8');
      }
      outgoing.writeHead(200, { 'content-type': contentTypes.get(path.extname(filePath)) ?? 'application/octet-stream', 'x-content-type-options': 'nosniff' });
      outgoing.end(bytes);
    } catch {
      outgoing.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate', pragma: 'no-cache', expires: '0' });
      outgoing.end('{"error":"internal_error"}');
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}`,
    fixture: activeFixture,
    async close() {
      await activeFixture.close();
      if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const rawPort = process.env.MAD_MATCH_DEMO_PORT ?? '4173';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('MAD_MATCH_DEMO_PORT must be a valid TCP port');
  const args = process.argv.slice(2);
  const caseIndex = args.indexOf('--import-case');
  const sqliteIndex = args.indexOf('--sqlite');
  const identityFlagIndex = args.indexOf('--synthetic-identity-admin');
  const identitySqliteIndex = args.indexOf('--identity-sqlite');
  if (args.some((argument, index) => argument.startsWith('--') && !(
    (argument === '--import-case' && index === caseIndex)
      || (argument === '--sqlite' && index === sqliteIndex)
      || (argument === '--synthetic-identity-admin' && index === identityFlagIndex)
      || (argument === '--identity-sqlite' && index === identitySqliteIndex)
  ))
    || (caseIndex >= 0 && (!args[caseIndex + 1] || args[caseIndex + 1].startsWith('--')))
    || (sqliteIndex >= 0 && (!args[sqliteIndex + 1] || args[sqliteIndex + 1].startsWith('--')))
    || (identitySqliteIndex >= 0 && (!args[identitySqliteIndex + 1] || args[identitySqliteIndex + 1].startsWith('--')))) {
    throw new Error('Usage: demo-connected-matches.mjs [--import-case replay|correction|conflict|unknown] [--sqlite /local/synthetic-demo.sqlite] [--synthetic-identity-admin --identity-sqlite /local/synthetic-identity.sqlite]');
  }
  const importCase = caseIndex < 0 ? null : args[caseIndex + 1];
  const sqlitePath = sqliteIndex < 0 ? undefined : path.resolve(args[sqliteIndex + 1]);
  const identityAdminEnabled = identityFlagIndex >= 0;
  const identitySqlitePath = identitySqliteIndex < 0 ? undefined : path.resolve(args[identitySqliteIndex + 1]);
  if (identityAdminEnabled !== Boolean(identitySqlitePath)) {
    throw new Error('--synthetic-identity-admin and --identity-sqlite must be supplied together as an explicit opt-in');
  }
  if (identityAdminEnabled && (importCase !== null || sqlitePath !== undefined)) {
    throw new Error('Persistent synthetic identity mode cannot be combined with --import-case or --sqlite');
  }
  if (sqlitePath && !importCase) throw new Error('--sqlite requires --import-case');
  if (importCase !== null && !['replay', 'correction', 'conflict', 'unknown'].includes(importCase)) {
    throw new Error('Import case must be replay, correction, conflict, or unknown');
  }
  let identityMode;
  let demo;
  try {
    if (identityAdminEnabled) {
      identityMode = await createPersistentIdentityAdminDemoFixture(identitySqlitePath);
      demo = await startConnectedMatchesDemo({ port, fixture: identityMode.fixture, privatePaths: identityMode.privatePaths });
    } else if (importCase) {
      demo = await startConnectedMatchesDemo({ port, fixtureFactory: createUnifiedImportHttpFixture, fixtureOptions: { importCase, sqlitePath } });
    } else {
      demo = await startConnectedMatchesDemo({ port });
    }
  } catch (error) {
    await identityMode?.fixture.close();
    throw error;
  }
  console.log(`Synthetic connected matches demo: ${demo.url}`);
  if (importCase) console.log(`Synthetic import executed (${importCase}): ${demo.fixture.importResultTrace.join(' → ')}`);
  if (sqlitePath) console.log(`SQLite test-support file: ${sqlitePath} (synthetic only; not a production provider)`);
  if (identityAdminEnabled) {
    console.log(`Opt-in synthetic identity admin enabled. State file: ${identitySqlitePath}. Sign-in remains explicit; no automatic session is created.`);
    console.log('Loopback only. Uses fixed synthetic fixtures; no production authentication or real data. Identity state is held only in the supplied SQLite test file.');
  } else {
    console.log(`Loopback only. Uses a fixed synthetic principal; no production authentication or real data. ${sqlitePath ? 'SQLite is the disposable persistence contract subject.' : 'Default fixture is in-memory.'}`);
  }
  const stop = async () => { await demo.close(); process.exit(0); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
