import { createCommunityLifeCalendarCommandAdapter } from '../apps/api/src/community-life-calendar-command-adapter.ts';
import { composeCommunityLifeCalendarCommandApplication } from '../modules/community/src/community-life-calendar-command.ts';
import { RosterReadApplication } from '../modules/community/src/roster-application.ts';
import { openSyntheticCalendarStore } from '../modules/community/src/testing/synthetic-calendar-store.mjs';
import { openSyntheticIdentityState } from './identity-admin/local-state-store.mjs';
import { createStubIdentityTransport, createSyntheticSignIn } from './identity-admin/local-sign-in.mjs';
import { createUnifiedApplicationComposition } from '../apps/api/src/application-composition.ts';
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
import { runCollector } from '../modules/integrations/src/collector.ts';
import { deliverDiscordEffect, readDiscordOnline } from '../modules/integrations/src/discord.ts';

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

const privatePaths = Object.values(paths);
await publish();
const application = createUnifiedApplicationComposition({
  reads: {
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
  },
  routeMounts: [{
    basePath: '/api',
    application: createCommunityLifeCalendarCommandAdapter({
      application: composeCommunityLifeCalendarCommandApplication({
        access: { authorizeEventOrganization: async (context, event) => authorizeCalendar(context, event) },
        commands: calendar,
      }),
      resolveContext: resolvePrincipal,
    }),
  }],
  privateRoutes: { paths: privatePaths, fetch: request => identityHttp.fetch(request) },
});
const demo = await startConnectedMatchesDemo({
  port: 0,
  privatePaths,
  fixture: { fetch: request => application.fetch(request), close() {} },
});

// Package G ports are wired only into this already-synthetic, process-private
// application composition. No provider request, HTTP route, or caller-built effect exists.
const presidentPrincipalId = identity.asServerPrincipal('president').context.principalId;
const collectorCursors = new Map();
const discordEffects = new Map();
let discordDeliveryAttempts = 0;
const syntheticVoicePort = {
  async current() {
    return { status: 'current', channels: [
      { channel: 'synthetic-open', active: 2 },
      { channel: 'synthetic-private', active: 7 },
    ] };
  },
};
const syntheticDiscordEffectPort = {
  async reconcile(effect) { return discordEffects.has(effect.id) ? 'confirmed' : 'absent'; },
  async deliver(effect) {
    if (!discordEffects.has(effect.id)) discordDeliveryAttempts++;
    discordEffects.set(effect.id, structuredClone(effect));
  },
};

const principalForCookie = cookie => resolvePrincipal(new Request(demo.url, { headers: { cookie: cookie ?? '' } }));

async function runSyntheticCollector(cookie) {
  let disposition;
  const source = {
    id: 'synthetic-match-fixture-v1',
    async readAfter(cursor) {
      return cursor === null ? [{ cursor: 'fixture-cursor-1', input: unifiedInput() }] : [];
    },
  };
  const allowed = async sourceId => sourceId === source.id
    && (await principalForCookie(cookie))?.principalId === presidentPrincipalId;
  const statuses = await runCollector([source], {
    allowed,
    async checkpoint(sourceId) { return collectorCursors.get(sourceId) ?? null; },
    async submit(sourceId, previous, next, input) {
      if (!await allowed(sourceId) || previous !== (collectorCursors.get(sourceId) ?? null)) return 'unknown';
      const result = await imports.ingest(input);
      if (result.status !== 'accepted' && result.status !== 'replay') return 'unknown';
      await publish();
      collectorCursors.set(sourceId, next);
      disposition = result.status;
      return 'recorded';
    },
  });
  if (statuses.some(result => result.status === 'blocked')) return { status: 'forbidden' };
  if (statuses.some(result => result.status !== 'complete')) return { status: 'pending' };
  // An already checkpointed explicit fixture run is a replay, with no new receipt.
  return { status: disposition ?? 'replay' };
}

async function runSyntheticDiscord(cookie) {
  const allowedChannels = async () => {
    const context = await principalForCookie(cookie);
    if (!context) return new Set();
    const access = await authorize(context);
    return access.allowed ? new Set(['synthetic-open']) : new Set();
  };
  const online = await readDiscordOnline(syntheticVoicePort, allowedChannels);
  const context = await principalForCookie(cookie);
  const effect = Object.freeze({
    id: 'synthetic-authorized-effect-v1', flow: 'IF-04', target: 'synthetic-test-channel', revision: identity.revisions().accessRevision,
  });
  const delivery = await deliverDiscordEffect(effect, syntheticDiscordEffectPort, async candidate => {
    const current = await principalForCookie(cookie);
    return candidate.id === effect.id && candidate.target === effect.target
      && current?.principalId === presidentPrincipalId;
  });
  return { online, delivery, deliveryAttempts: discordDeliveryAttempts };
}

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
  if (message.kind === 'integrations') return runSyntheticDiscord(message.cookie);
  if (message.kind === 'import') {
    // Explicit fixture-only import grant. Organizational roles alone confer no import grant.
    return runSyntheticCollector(message.cookie);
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
