import { randomUUID } from 'node:crypto';
import { createUnifiedApplicationRouter } from '../apps/api/src/index.ts';
import { composeCommunityLifeReadApplication } from '../modules/community/src/community-life-application.ts';
import { CommunityLifeFreshnessFence } from '../modules/community/src/community-life-freshness.ts';
import { createSyntheticCommunityLifeContent } from '../modules/community/src/community-life-synthetic-content.ts';
import { MatchReadApplication } from '../modules/matches/src/application.ts';
import { SqlitePersistenceTestAdapter } from '../tests/support/persistence/sqlite-reference-adapter.mjs';
import { UnifiedImportScenario, contributionsForCanonical } from '../tests/support/persistence/unified-import-scenario.mjs';
import { unifiedInput } from '../tests/support/persistence/unified-import-fixtures.mjs';
import { startConnectedMatchesDemo } from './demo-connected-matches.mjs';
import { createSyntheticIdentityAdmin } from './identity-admin/synthetic.mjs';
import { createSyntheticIdentityAdminLocalHttpAdapter } from './identity-admin/local-http-adapter.mjs';
import { SYNTHETIC_IDENTITY_HTTP_PATHS as paths } from './identity-admin/local-http-contract.mjs';

const [databasePath] = process.argv.slice(2);
if (!process.send || !databasePath) throw new Error('Run via the P0 synthetic restart test');

const identity = createSyntheticIdentityAdmin();
const identityHttp = createSyntheticIdentityAdminLocalHttpAdapter(identity, { enabled: true });
const sessions = new Map();
const cookieName = 'mad_p0_session';
const readFields = ['result', 'memberProfile', 'profileStatistics'];
const handler = 'synthetic-http-demo-statistics-v1';
const communityFields = new Map([
  ['chronicle', ['date', 'event', 'description']],
  ['calendar', ['date', 'title', 'description', 'time']],
  ['assembly', ['title', 'summary', 'discussion']],
]);

function sessionFor(headers) {
  const cookies = (headers.get('cookie') ?? '').split(';').map(value => value.trim());
  const matches = cookies.filter(value => value.startsWith(cookieName + '='));
  return matches.length === 1 ? sessions.get(matches[0].slice(cookieName.length + 1)) : undefined;
}

async function current(session) {
  if (!session) return false;
  const response = await identityHttp.request(paths.session, { headers: { cookie: session.internalCookie } });
  return response.status === 200;
}

async function resolvePrincipal(request) {
  const session = sessionFor(request.headers);
  return await current(session) ? session.context : null;
}

async function authorize(context) {
  const { accessRevision } = identity.revisions();
  // The existing owner validates membership and both server context identifiers.
  const roster = await identity.rosterReads.list(context);
  return roster.status === 'ok' && identity.revisions().accessRevision === accessRevision
    ? { allowed: true, accessRevision, fields: readFields }
    : { allowed: false, accessRevision };
}

async function serveIdentity(request) {
  const session = sessionFor(request.headers);
  const headers = new Headers(request.headers);
  headers.delete('cookie');
  if (session) headers.set('cookie', session.internalCookie);
  const response = await identityHttp.fetch(new Request(request, { headers }));
  const internalCookie = response.headers.get('set-cookie');
  if (!internalCookie) return response;

  const outgoing = new Headers(response.headers);
  if (response.status === 200) {
    const { fixtureId } = await response.clone().json();
    // A new opaque handle on every sign-in keeps the fixture's sequential tokens private.
    const token = randomUUID();
    sessions.set(token, {
      internalCookie: internalCookie.split(';', 1)[0],
      context: identity.asServerPrincipal(fixtureId).context,
      canImport: fixtureId === 'president',
    });
    outgoing.set('set-cookie', cookieName + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=600');
  } else {
    for (const [token, saved] of sessions) if (saved === session) sessions.delete(token);
    outgoing.set('set-cookie', cookieName + '=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
  }
  return new Response(response.body, { status: response.status, headers: outgoing });
}

const persistence = new SqlitePersistenceTestAdapter(databasePath);
let sequence = persistence.manifest().receipts;
const imports = new UnifiedImportScenario({
  allocateId: () => 'bridge-id-' + ++sequence,
  importTransactions: persistence,
  statisticsTransactions: persistence,
  autoProjectStatistics: false,
});

async function publish() {
  await persistence.drainOutbox(handler, contributionsForCanonical);
  await imports.reloadReadPort();
}

await publish();
const router = createUnifiedApplicationRouter({
  matches: { application: new MatchReadApplication({ authorizeList: authorize, authorizeCard: authorize }, imports.readRepository), resolvePrincipal },
  roster: { application: identity.rosterReads, resolvePrincipal },
  communityLife: {
    application: composeCommunityLifeReadApplication({
      access: {
        async authorize(context, area) {
          const { allowed, accessRevision } = await authorize(context);
          const fields = communityFields.get(area);
          return allowed && fields ? { allowed: true, accessRevision, fields } : { allowed: false, accessRevision };
        },
      },
      content: createSyntheticCommunityLifeContent(),
      freshness: new CommunityLifeFreshnessFence(),
    }),
    resolvePrincipal,
  },
});
const privatePaths = Object.values(paths);
const demo = await startConnectedMatchesDemo({
  port: 0,
  privatePaths,
  fixture: {
    fetch: request => privatePaths.includes(new URL(request.url).pathname) ? serveIdentity(request) : router.fetch(request),
    close() {},
  },
});

async function command(message) {
  if (message.kind === 'inspect') {
    const audit = identity.readAudit();
    const { canonical } = await persistence.snapshot();
    return {
      manifest: persistence.manifest(),
      outbox: persistence.outboxState(),
      contributions: [...canonical.keys()].flatMap(id => persistence.allContributions(id)),
      audit,
      auditFrozen: Object.isFrozen(audit) && audit.every(Object.isFrozen),
    };
  }
  if (message.kind === 'import') {
    const session = sessionFor(new Headers({ cookie: message.cookie ?? '' }));
    if (!session?.canImport || !await current(session)) return { status: 'forbidden' };
    const result = await imports.ingest(unifiedInput());
    await publish();
    return { status: result.status };
  }
  throw new Error('Unknown private fixture command');
}

let commands = Promise.resolve();
process.on('message', message => {
  commands = commands.then(async () => {
    try {
      process.send({ id: message.id, result: await command(message) });
    } catch (error) {
      process.send({ id: message.id, error: error.message });
    }
  });
});
process.once('disconnect', async () => {
  await commands;
  await demo.close();
  persistence.close();
});
process.send({ url: demo.url });
