import http from 'node:http';
import { MatchReadApplication } from '../../modules/matches/src/application.ts';
import { InMemoryMatchReadRepository } from '../../modules/matches/src/testing/in-memory-match-read-repository.ts';
import { RosterReadApplication } from '../../modules/community/src/roster-application.ts';
import { createUnifiedApplicationComposition } from '../../apps/api/src/application-composition.ts';
import { composeCommunityLifeReadApplication } from '../../modules/community/src/community-life-application.ts';
import { createSyntheticCommunityLifeContent } from '../../modules/community/src/community-life-synthetic-content.ts';
import { CommunityLifeFreshnessFence } from '../../modules/community/src/community-life-freshness.ts';
import { createSyntheticIdentityAdmin } from '../../tools/identity-admin/synthetic.mjs';

const createRecord = (matchId, revision, outcome, { mapName = 'Synthetic Map A', completeness = 'incomplete', dateFact = { status: 'confirmed', precision: 'date-time', instant: '2026-12-01T18:30:00Z', evidenceRef: 'evidence-private-date' }, scoreValues = [13, 9], concession = false } = {}) => ({
  matchId, revision,
  playedAt: { status: 'confirmed', value: { instant: '2026-05-10T18:30:00Z', precision: 'minute' }, evidenceRef: 'evidence-private-date' },
  matchDate: dateFact,
  format: { status: 'confirmed', value: 'CS2', evidenceRef: 'evidence-private-format' },
  map: mapName === null ? { status: 'unknown' } : { status: 'confirmed', value: mapName, evidenceRef: 'evidence-private-map' },
  outcome, completeness,
  statisticalScope: concession ? 'excluded' : 'eligible',
  statistics: concession ? 'excluded' : outcome === 'unknown' ? 'unknown' : 'eligible',
  score: scoreValues === null ? { status: 'unknown' } : { status: 'confirmed', sides: [{ teamId: 'team-private-mad', score: scoreValues[0] }, { teamId: 'team-private-opponents', score: scoreValues[1] }], evidenceRef: 'evidence-private-score' },
  concession: concession ? { status: 'confirmed', teamId: 'team-private-opponents' } : { status: 'unknown' },
  teams: { status: 'confirmed', value: [{ teamId: 'team-private-mad', rosterSize: 5, displayName: { status: 'confirmed', value: 'Synthetic MAD', evidenceRef: 'evidence-private-team-name' } }, { teamId: 'team-private-opponents', rosterSize: 5, displayName: { status: 'confirmed', value: 'Synthetic Opponents', evidenceRef: 'evidence-private-team-name' } }], evidenceRef: 'evidence-private-teams' },
  participants: [
    { personId: 'person-private-a', identityStatus: 'confirmed', teamId: 'team-private-mad', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed', membershipPeriods: [
      { startsAt: { status: 'confirmed', precision: 'day', day: '2022-01-01', evidenceRef: 'membership-proof-private-a' }, endsAt: { status: 'confirmed', precision: 'day', day: '2023-03-15', evidenceRef: 'membership-proof-private-a' } },
      { startsAt: { status: 'confirmed', precision: 'day', day: '2025-06-10', evidenceRef: 'membership-proof-private-b' }, endsAt: null },
    ], matchNickname: { status: 'confirmed', value: 'HistoricalNickA', evidenceRef: 'evidence-private-nick' }, currentMadNickname: { status: 'confirmed', value: 'CurrentNickA', evidenceRef: 'evidence-private-current-nick' }, organizationRole: { status: 'confirmed', value: 'Member', evidenceRef: 'evidence-private-role' }, statistics: { kills: 10, deaths: 5, assists: 4, damage: 1000, roundsPlayed: 20, headshotKills: 4, kast: { numerator: 15, denominator: 20, method: 'synthetic-kast-v1' }, rating: { value: 1.2, method: 'synthetic-rating-v1' }, accuracy: { numerator: 30, denominator: 50, method: 'synthetic-sacc-v1' } } },
    { personId: 'person-private-b', identityStatus: 'confirmed', teamId: 'team-private-mad', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed', membershipPeriods: [
      { startsAt: { status: 'confirmed', precision: 'day', day: '2022-01-01', evidenceRef: 'membership-proof-private-b' }, endsAt: { status: 'confirmed', precision: 'day', day: '2023-03-15', evidenceRef: 'membership-proof-private-b' } },
      { startsAt: { status: 'confirmed', precision: 'day', day: '2025-06-10', evidenceRef: 'membership-proof-private-b' }, endsAt: null },
    ], matchNickname: { status: 'confirmed', value: 'HistoricalNickB', evidenceRef: 'evidence-private-nick' }, currentMadNickname: { status: 'confirmed', value: 'CurrentNickB', evidenceRef: 'evidence-private-current-nick' }, organizationRole: { status: 'confirmed', value: 'Member', evidenceRef: 'evidence-private-role' }, statistics: { kills: 6, deaths: 3, assists: 2, damage: 500, roundsPlayed: 20, headshotKills: 3 } },
    { personId: 'person-private-external', identityStatus: 'confirmed', teamId: 'team-private-opponents', teamAssignment: 'confirmed', membershipAtMatch: 'not_member', matchNickname: { status: 'confirmed', value: 'ExternalNick', evidenceRef: 'evidence-private-nick' }, currentMadNickname: { status: 'unknown' }, organizationRole: { status: 'unknown' }, statistics: { kills: 4, deaths: 8, assists: 1, damage: 350, roundsPlayed: 20, headshotKills: 2 } },
    ...Array.from({ length: 3 }, (_, index) => ({ personId: `person-private-mad-${index}`, identityStatus: 'confirmed', teamId: 'team-private-mad', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed', matchNickname: { status: 'confirmed', value: `SyntheticMAD${index + 3}`, evidenceRef: 'evidence-private-nick' }, currentMadNickname: { status: 'confirmed', value: `MAD-${index + 3}`, evidenceRef: 'evidence-private-current-nick' }, organizationRole: { status: 'confirmed', value: 'Member', evidenceRef: 'evidence-private-role' }, statistics: { kills: index * 2, deaths: index, assists: index, damage: index * 120, roundsPlayed: 20, headshotKills: index } })),
    ...Array.from({ length: 4 }, (_, index) => ({ personId: `person-private-opponent-${index}`, identityStatus: 'confirmed', teamId: 'team-private-opponents', teamAssignment: 'confirmed', membershipAtMatch: 'not_member', matchNickname: { status: 'confirmed', value: `Opponent${index + 2}`, evidenceRef: 'evidence-private-nick' }, statistics: { kills: index, deaths: index + 1, assists: index, damage: index * 90, roundsPlayed: 20, headshotKills: index } })),
  ],
  sourceAssociations: [{ sourceId: 'source-private', sourceRecordId: `record-${matchId}`, sourceRecordVersion: 'source-v9', payloadDigest: 'sha256:private-data' }],
  diagnostic: 'private-diagnostic',
});

export function createSyntheticMatchesHttpHarness({ scenario = 'access-tests', matchRepository, rosterMembers: suppliedRosterMembers, communityLifeContent } = {}) {
  const syntheticIdentityAdmin = scenario === 'identity-admin' ? createSyntheticIdentityAdmin() : null;
  const accessState = {
    principal: 'member', active: true, revision: 'access-r1', fields: scenario === 'archive' ? ['result', 'completeness', 'map', 'composition', 'matchDate', 'matchFormat', 'teamDisplayNames', 'score', 'concession', 'historicalPlayerNickname', 'currentMadNickname', 'organizationRole', 'playerStatistics', 'memberProfile', 'profileNickname', 'profileRole', 'membershipHistory', 'matchHistory', 'profileStatistics'] : ['result', 'completeness', 'map', 'composition'],
    revokeAfter: null, hiddenMatchIds: new Set(),
  };
  let records = matchRepository ? [] : scenario === 'archive'
    ? [
        createRecord('canonical-match-private-a', 'match-r1', 'win', { mapName: 'Synthetic Map A', completeness: 'complete' }),
        createRecord('canonical-match-private-b', 'match-r2', 'loss', { mapName: 'Synthetic Map B', dateFact: { status: 'confirmed', precision: 'day', day: '2026-12-02', evidenceRef: 'evidence-private-date' } }),
        createRecord('canonical-match-private-c', 'match-r3', 'draw', { mapName: null, completeness: 'complete', dateFact: { status: 'confirmed', precision: 'month', month: '2026-12', evidenceRef: 'evidence-private-date' } }),
        createRecord('canonical-match-private-d', 'match-r4', 'unknown', { mapName: 'Synthetic Map C', scoreValues: null, concession: true, dateFact: { status: 'unknown' } }),
        createRecord('canonical-match-private-e', 'match-r5', 'win', { mapName: null, dateFact: { status: 'confirmed', precision: 'year', year: 2026, evidenceRef: 'evidence-private-date' } }),
        createRecord('canonical-match-private-f', 'match-r6', 'unknown', { mapName: 'Synthetic Map D', completeness: 'complete' }),
      ]
    : [createRecord('canonical-match-private-a', 'match-r1', 'win'), createRecord('canonical-match-private-b', 'match-r2', 'unknown')];
  let viewRevision = 'synthetic-view-r1';
  const failNext = { list: false, card: false, profile: false };
  const communityLifeContext = { principalId: 'test-member', sessionId: 'test-session-member' };
  const communityLifeFreshness = new CommunityLifeFreshnessFence();
  const repository = matchRepository ?? new InMemoryMatchReadRepository(records, viewRevision);
  const matchReadMetrics = { listChecks: 0, cardChecks: 0, snapshotReads: 0, snapshotRecords: 0, snapshotBytes: 0 };
  const profileReadMetrics = { personReads: 0, personRows: 0, profileReferenceReads: 0 };
  const repositoryPort = {
    async list(input) {
      if (failNext.list) { failNext.list = false; throw new Error('synthetic repository unavailable'); }
      const result = await repository.list(input);
      if (accessState.revokeAfter === 'list') revoke();
      return result;
    },
    async getById(matchId) {
      if (failNext.card) { failNext.card = false; throw new Error('synthetic repository unavailable'); }
      const result = await repository.getById(matchId);
      if (accessState.revokeAfter === 'card') revoke();
      return result;
    },
    async recordsForPerson(personId) {
      if (failNext.profile) { failNext.profile = false; throw new Error('synthetic profile repository unavailable'); }
      profileReadMetrics.personReads++;
      const result = await repository.recordsForPerson(personId);
      profileReadMetrics.personRows += result.length;
      if (accessState.revokeAfter === 'profile') revoke();
      return result;
    },
    referenceFor: matchId => repository.referenceFor(matchId),
    resolveReference: reference => repository.resolveReference(reference),
    profileReferenceFor: personId => repository.profileReferenceFor(personId),
    resolveProfileReference: reference => {
      profileReadMetrics.profileReferenceReads++;
      return repository.resolveProfileReference(reference);
    },
    readCanonicalSnapshot: () => {
      if (typeof repository.readCanonicalSnapshot !== 'function') throw new Error('Canonical repository snapshot is unavailable');
      return Promise.resolve(repository.readCanonicalSnapshot()).then(snapshot => {
        matchReadMetrics.snapshotReads++;
        matchReadMetrics.snapshotRecords += snapshot.items.length;
        matchReadMetrics.snapshotBytes += new TextEncoder().encode(JSON.stringify(snapshot)).byteLength;
        if (accessState.revokeAfter === 'summary') revoke();
        return snapshot;
      });
    },
  };
  let rosterRevision = 'synthetic-roster-r1';
  const defaultRosterMembers = [
    { personId: 'person-private-a', revision: 'member-r1', identityStatus: 'confirmed', membershipStatus: 'active', nickname: { status: 'confirmed', value: 'CurrentNickA' }, role: { status: 'confirmed', value: 'Member' } },
    ...(scenario === 'archive' ? [{ personId: 'person-private-b', revision: 'member-r1', identityStatus: 'confirmed', membershipStatus: 'active', nickname: { status: 'confirmed', value: 'CurrentNickB' }, role: { status: 'confirmed', value: 'Member' } }] : []),
    { personId: 'person-private-no-match', revision: 'member-r1', identityStatus: 'confirmed', membershipStatus: 'active', nickname: { status: 'confirmed', value: 'NoMatchMember' }, role: { status: 'unknown' } },
    { personId: 'person-private-former', revision: 'member-r1', identityStatus: 'confirmed', membershipStatus: 'former', nickname: { status: 'confirmed', value: 'FormerMember' }, role: { status: 'unknown' } },
  ];
  const rosterMembers = suppliedRosterMembers ?? defaultRosterMembers;
  const rosterDirectory = {
    async listMembers() {
      const snapshot = { revision: rosterRevision, items: rosterMembers.map(member => ({ ...member })) };
      if (accessState.revokeAfter === 'roster') revoke();
      return snapshot;
    },
    async getMember(personId) {
      const member = rosterMembers.find(row => row.personId === personId) ?? null;
      if (accessState.revokeAfter === 'roster-profile') revoke();
      return member ? { ...member } : null;
    },
    profileReferenceFor: personId => repository.profileReferenceFor(personId),
    resolveProfileReference: reference => repository.resolveProfileReference(reference),
  };
  const revoke = () => {
    accessState.active = false;
    accessState.revision = `access-r${Number(accessState.revision.slice('access-r'.length)) + 1}`;
    accessState.revokeAfter = null;
    communityLifeFreshness.invalidate(communityLifeContext);
  };
  const accessPort = {
    async authorizeList(context) {
      matchReadMetrics.listChecks++;
      const allowed = accessState.active && context.principalId === 'test-member';
      return allowed
        ? { allowed: true, accessRevision: accessState.revision, fields: [...accessState.fields] }
        : { allowed: false, accessRevision: accessState.revision };
    },
    async authorizeCard(context, matchId) {
      matchReadMetrics.cardChecks++;
      const allowed = accessState.active && context.principalId === 'test-member' && !accessState.hiddenMatchIds.has(matchId);
      return allowed
        ? { allowed: true, accessRevision: accessState.revision, fields: [...accessState.fields] }
        : { allowed: false, accessRevision: accessState.revision };
    },
    async authorizeRoster(context) {
      const allowed = accessState.active && context.principalId === 'test-member';
      return allowed ? { allowed: true, accessRevision: accessState.revision, fields: [...accessState.fields] } : { allowed: false, accessRevision: accessState.revision };
    },
    async authorizeProfile(context) {
      const allowed = accessState.active && context.principalId === 'test-member';
      return allowed ? { allowed: true, accessRevision: accessState.revision, fields: [...accessState.fields] } : { allowed: false, accessRevision: accessState.revision };
    },
  };
  const reads = new MatchReadApplication(accessPort, repositoryPort);
  const rosterReads = syntheticIdentityAdmin?.rosterReads ?? new RosterReadApplication(accessPort, rosterDirectory, {
    async profile(context, reference, range) {
      const result = await reads.profile(context, reference, range);
      return result.status === 'found' ? { status: 'found', fields: result.fields } : { status: result.status };
    },
  });
  const communityLifeFields = {
    chronicle: ['date', 'event', 'description'],
    calendar: ['date', 'title', 'description', 'time'],
    assembly: ['title', 'summary', 'discussion'],
  };
  const communityLifeSource = communityLifeContent ?? createSyntheticCommunityLifeContent();
  const communityLifeReads = composeCommunityLifeReadApplication({
    access: {
      async authorize(context, area) {
        return accessState.active && context.principalId === 'test-member'
          ? { allowed: true, accessRevision: accessState.revision, fields: communityLifeFields[area] ?? [] }
          : { allowed: false, accessRevision: accessState.revision };
      },
    },
    content: {
      async readSnapshot(areas) {
        const source = await communityLifeSource.readSnapshot(areas);
        if (accessState.revokeAfter === 'community-life') revoke();
        return source;
      },
    },
    freshness: communityLifeFreshness,
  });

  // Test principal is fixed by composition state; it never reads headers, query params, or bodies.
  const testPrincipalResolver = async () => syntheticIdentityAdmin
    ? syntheticIdentityAdmin.asServerPrincipal('president').context
    : accessState.principal === 'member'
    ? { principalId: 'test-member', sessionId: 'test-session-member' }
    : accessState.principal === 'guest'
      ? { principalId: 'test-guest', sessionId: 'test-session-guest' }
      : null;
  const worker = createUnifiedApplicationComposition({
    reads: {
      matches: { application: reads, resolvePrincipal: testPrincipalResolver },
      roster: { application: rosterReads, resolvePrincipal: testPrincipalResolver },
      communityLife: { application: communityLifeReads, resolvePrincipal: testPrincipalResolver },
    },
  });

  const server = http.createServer(async (incoming, outgoing) => {
    try {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (Array.isArray(value)) for (const item of value) headers.append(name, item);
        else if (value !== undefined) headers.set(name, value);
      }
      const address = server.address();
      const request = new Request(`http://127.0.0.1:${address.port}${incoming.url}`, {
        method: incoming.method,
        headers,
        ...(body.length > 0 ? { body } : {}),
      });
      const response = await worker.fetch(request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500, {
        'content-type': 'application/json',
        'cache-control': 'private, no-store, no-cache, max-age=0, must-revalidate',
        pragma: 'no-cache', expires: '0',
      });
      outgoing.end('{"error":"internal_error"}');
    }
  });

  return {
    composition: worker,
    accessState,
    repository,
    rosterDirectory,
    async rosterProfileReference(personId) { return rosterDirectory.profileReferenceFor(personId); },
    async readProfileService(reference, range) {
      const principal = await testPrincipalResolver(new Request('http://127.0.0.1/'));
      return principal ? reads.profile(principal, reference, range) : { status: 'not-found' };
    },
    readProfileReadMetrics() { return { ...profileReadMetrics }; },
    async fetch(request) { return worker.fetch(request); },
    get records() { return records; },
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      return `http://127.0.0.1:${address.port}`;
    },
    async close() {
      if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
    setPrincipal(principal) { accessState.principal = principal; },
    setMatchVisible(matchId, visible) {
      if (visible) accessState.hiddenMatchIds.delete(matchId);
      else accessState.hiddenMatchIds.add(matchId);
    },
    async runSyntheticRosterAdmission() {
      if (!syntheticIdentityAdmin) throw new Error('Synthetic identity-admin scenario is not enabled');
      const command = await syntheticIdentityAdmin.prepare('president', 'memberAdmit', 'target:admit');
      return syntheticIdentityAdmin.asServerPrincipal('president').execute(command.command);
    },
    readSyntheticAudit() {
      if (!syntheticIdentityAdmin) throw new Error('Synthetic identity-admin scenario is not enabled');
      return syntheticIdentityAdmin.readAudit();
    },
    readMatchReadMetrics() { return { ...matchReadMetrics }; },
    setGrant({ active = accessState.active, fields = accessState.fields, revision = accessState.revision } = {}) {
      const changed = active !== accessState.active || revision !== accessState.revision || fields.length !== accessState.fields.length || fields.some((field, index) => field !== accessState.fields[index]);
      accessState.active = active;
      accessState.fields = [...fields];
      accessState.revision = revision;
      if (changed) communityLifeFreshness.invalidate(communityLifeContext);
    },
    revokeAfterRead(kind) { accessState.revokeAfter = kind; },
    failNextRead(kind) { failNext[kind] = true; },
    advanceView() {
      viewRevision = `synthetic-view-r${Number(viewRevision.slice('synthetic-view-r'.length)) + 1}`;
      records = records.map((record, index) => ({ ...record, revision: `match-r${Number(viewRevision.slice('synthetic-view-r'.length)) + index}` }));
      repository.replaceSnapshot(records, viewRevision);
    },
    acceptSyntheticCorrection({ matchId, expectedRevision, revision, personId, statistics }) {
      const current = records.find(record => record.matchId === matchId);
      if (!current || current.revision !== expectedRevision) return false;
      records = records.map(record => record.matchId !== matchId ? record : ({
        ...record, revision,
        participants: record.participants.map(participant => participant.personId === personId ? { ...participant, statistics } : participant),
      }));
      viewRevision = `synthetic-view-r${Number(viewRevision.slice('synthetic-view-r'.length)) + 1}`;
      repository.replaceSnapshot(records, viewRevision);
      return true;
    },
    redeliverSyntheticCanonicalRevision({ matchId, expectedRevision, revision }) {
      const current = records.find(record => record.matchId === matchId);
      if (!current || current.revision !== expectedRevision) return false;
      records = records.map(record => record.matchId === matchId ? { ...record, revision } : record);
      viewRevision = `synthetic-view-r${Number(viewRevision.slice('synthetic-view-r'.length)) + 1}`;
      repository.replaceSnapshot(records, viewRevision);
      return true;
    },
  };
}

export function requestHttp(baseUrl, path, { method = 'GET', headers = {}, body } = {}) {
  const url = new URL(path, baseUrl);
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method, headers }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(Buffer.from(chunk)));
      response.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch {}
        resolve({ status: response.statusCode, headers: response.headers, body: json, raw });
      });
    });
    request.once('error', reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}
