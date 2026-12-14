import { createCommunityLifeCalendarCommandAdapter } from '../apps/api/src/community-life-calendar-command-adapter.ts';
import { composeCommunityLifeCalendarCommandApplication } from '../modules/community/src/community-life-calendar-command.ts';
import { RosterReadApplication } from '../modules/community/src/roster-application.ts';
import { openSyntheticCalendarStore } from '../modules/community/src/testing/synthetic-calendar-store.mjs';
import { openSyntheticIdentityState } from './identity-admin/local-state-store.mjs';
import { createStubIdentityTransport, createSyntheticSignIn } from './identity-admin/local-sign-in.mjs';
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

const readFields = ['result', 'completeness', 'matchDate', 'map', 'memberProfile', 'matchHistory', 'profileStatistics'];
const handler = 'synthetic-http-demo-statistics-v1';
const communityFields = new Map([
  ['chronicle', ['date', 'event', 'description']],
  ['calendar', ['date', 'title', 'description', 'time']],
  ['assembly', ['title', 'summary', 'discussion']],
]);
const calendarAudience = 'synthetic-event-audience';
const organizers = new Set(['President', 'Vice-President', 'Main Warden', 'Warden', 'Game Warden']);

// Confirmed links between the two existing synthetic datasets only. Never join by nickname.
const fixtureMatchPeople = new Map([
  ['person:synthetic-president', 'person-a'],
  ['person:synthetic-warden', 'person-b'],
]);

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

const identityStore = openSyntheticIdentityState(databasePath);
const matchReads = new MatchReadApplication({ authorizeList: authorize, authorizeCard: authorize }, imports.readRepository);
const identity = createSyntheticIdentityAdmin({
  stateStore: identityStore,
  composeRosterReads: (access, directory) => new RosterReadApplication({
    ...access,
    async authorizeProfile(context, personId) {
      const decision = await access.authorizeProfile(context, personId);
      if (!decision.allowed) return decision;
      return { ...decision, fields: [...decision.fields, 'profileNickname', 'profileRole', 'matchHistory', 'profileStatistics'] };
    },
  }, directory, {
    async profile(context, rosterRef, period) {
      const personId = await directory.resolveProfileReference(rosterRef);
      const matchPersonId = fixtureMatchPeople.get(personId);
      if (!matchPersonId) return { status: 'not-found' };
      const matchRef = await imports.readRepository.profileReferenceFor(matchPersonId);
      return matchReads.profile(context, matchRef, period);
    },
  }),
});
const identityHttp = createSyntheticIdentityAdminLocalHttpAdapter(identity, {
  enabled: true, signIn: createSyntheticSignIn(createStubIdentityTransport()),
});
const resolvePrincipal = request => identityHttp.resolvePrincipal(request);

async function authorize(context) {
  const { accessRevision } = identity.revisions();
  const roster = await identity.rosterReads.list(context);
  return roster.status === 'ok' && identity.revisions().accessRevision === accessRevision
    ? { allowed: true, accessRevision, fields: readFields }
    : { allowed: false, accessRevision };
}

function authorizeCalendar(context, event) {
  const { accessRevision } = identity.revisions();
  const actor = identity.currentActor(context);
  return { allowed: organizers.has(actor?.organizationalRole) && event.audience === calendarAudience, accessRevision };
}

const calendar = openSyntheticCalendarStore(databasePath, {
  canCommit(command) {
    const decision = authorizeCalendar({ principalId: command.actorId, sessionId: command.sessionId }, command.event);
    return decision.allowed && decision.accessRevision === command.accessRevision;
  },
});

await publish();
const router = createUnifiedApplicationRouter({
  matches: { application: matchReads, resolvePrincipal },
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
      // This fixture category is visible to every currently authorized Community reader.
      content: calendar.contentFor(createSyntheticCommunityLifeContent(), audience => audience === calendarAudience),
      freshness: new CommunityLifeFreshnessFence(),
    }),
    resolvePrincipal,
  },
});
router.route('/api', createCommunityLifeCalendarCommandAdapter({
  application: composeCommunityLifeCalendarCommandApplication({
    access: { authorizeEventOrganization: async (context, event) => authorizeCalendar(context, event) },
    commands: calendar,
  }),
  resolveContext: resolvePrincipal,
}));
const privatePaths = Object.values(paths);
const demo = await startConnectedMatchesDemo({
  port: 0,
  privatePaths,
  fixture: {
    fetch: request => privatePaths.includes(new URL(request.url).pathname) ? identityHttp.fetch(request) : router.fetch(request),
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
      calendarAudit: calendar.readAuditForTest(),
      auditFrozen: Object.isFrozen(audit) && audit.every(Object.isFrozen),
    };
  }
  if (message.kind === 'import') {
    const context = await resolvePrincipal(new Request(demo.url, { headers: { cookie: message.cookie ?? '' } }));
    // Explicit fixture-only import grant. Organizational roles alone confer no import grant.
    if (context?.principalId !== identity.asServerPrincipal('president').context.principalId) return { status: 'forbidden' };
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
  calendar.close();
  identityStore.close();
  persistence.close();
});
process.send({ url: demo.url });
