import test from 'node:test';
import assert from 'node:assert/strict';
import { MatchReadApplication } from '../modules/matches/src/application.ts';
import { InMemoryMatchReadRepository } from '../modules/matches/src/testing/in-memory-match-read-repository.ts';

const record = (matchId, revision = 'match-r3', outcome = 'unknown') => ({
  matchId, revision,
  playedAt: { status: 'unknown' }, format: { status: 'confirmed', value: 'CS2', evidenceRef: 'private-format-evidence' },
  map: { status: 'confirmed', value: 'Synthetic Map A', evidenceRef: 'private-map-evidence' },
  outcome, completeness: 'incomplete', statisticalScope: 'eligible', statistics: 'unknown',
  teams: { status: 'confirmed', value: [{ teamId: 'private-mad-team', rosterSize: 5 }, { teamId: 'private-opponent-team', rosterSize: 5 }], evidenceRef: 'private-team-evidence' },
  participants: [
    { personId: 'private-person-a', identityStatus: 'confirmed', teamId: 'private-mad-team', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed' },
    { personId: 'private-person-b', identityStatus: 'confirmed', teamId: 'private-mad-team', teamAssignment: 'confirmed', membershipAtMatch: 'confirmed' },
  ],
  sourceAssociations: [{ sourceId: 'private-source', sourceRecordId: 'private-record', sourceRecordVersion: 'source-v7', payloadDigest: 'sha256:private-digest' }],
  evidenceRef: 'private-evidence', internalDiagnostic: 'must-not-leak',
});
const allowedContext = { principalId: 'principal-synthetic-member', sessionId: 'session-synthetic-member' };
const accessFor = (state, fields = ['result', 'completeness']) => ({
  async authorizeList() { return { allowed: state.allowed, accessRevision: state.revision, fields: state.fields ?? fields }; },
  async authorizeCard() { return { allowed: state.allowed, accessRevision: state.revision, fields: state.fields ?? fields }; },
});
const appFor = (repo, state, fields) => new MatchReadApplication(accessFor(state, fields), repo);
const withoutProjectionContext = value => {
  const { projectionContext, ...publicResult } = value;
  assert.match(projectionContext, /^[0-9a-f-]{36}$/);
  assert.equal(projectionContext.includes('access-r'), false);
  return publicResult;
};

test('list returns only explicit projection fields and card preserves unknown and source-independent canonical revision', async () => {
  const repository = new InMemoryMatchReadRepository([record('match-private-001')]);
  const app = appFor(repository, { allowed: true, revision: 'access-r8' });
  const list = await app.list(allowedContext, { limit: 1 });
  assert.deepEqual(withoutProjectionContext(list), {
    status: 'ok',
    items: [{ cardRef: 'match-ref-1', revision: 'match-r3', fields: { result: 'unknown', completeness: 'incomplete' } }],
    nextCursor: null,
  });
  const card = await app.card(allowedContext, await repository.referenceFor('match-private-001'));
  assert.deepEqual(withoutProjectionContext(card), {
    status: 'found', revision: 'match-r3', fields: { result: 'unknown', completeness: 'incomplete' },
  });
  assert.equal(list.projectionContext, card.projectionContext);
  assert.equal(repository.calls.list, 1);
  assert.equal(repository.calls.getById, 1);
});

test('profile periods require date containment in exactly one confirmed membership interval', async () => {
  const bounds = [{
    startsAt: { status: 'confirmed', precision: 'date-time', instant: '2026-12-01T21:00:00Z', evidenceRef: 'membership-start' },
    endsAt: { status: 'confirmed', precision: 'date-time', instant: '2026-12-03T22:00:00Z', evidenceRef: 'membership-end' },
  }];
  const make = (matchId, matchDate, periods = bounds) => {
    const value = record(matchId, 'canonical-current', 'win');
    value.statistics = 'eligible';
    value.matchDate = matchDate;
    value.participants = value.participants.map((participant, index) => ({
      ...participant,
      membershipPeriods: index === 0 ? periods : undefined,
      statistics: { kills: 10, deaths: 5, assists: 2, damage: 1000, roundsPlayed: 20, headshotKills: 4 },
    }));
    return value;
  };
  const day = (value) => ({ status: 'confirmed', precision: 'day', day: value, evidenceRef: 'match-day' });
  const timestamp = (value) => ({ status: 'confirmed', precision: 'date-time', instant: value, evidenceRef: 'match-time' });
  const uncertainPeriod = [{ startsAt: day('2026-12-02'), endsAt: null }];
  const repository = new InMemoryMatchReadRepository([
    make('match-at-member-start', timestamp('2026-12-01T21:00:00Z')),
    make('match-before-member-start', timestamp('2026-12-01T20:59:59.999Z')),
    make('match-before-exclusive-member-end', timestamp('2026-12-03T21:59:59.999Z')),
    make('match-at-exclusive-member-end', timestamp('2026-12-03T22:00:00Z')),
    make('match-coarse-day-contained', day('2026-12-02')),
    make('match-day-uncertain-membership-start', day('2026-12-02'), uncertainPeriod),
    make('match-unknown-date', { status: 'unknown' }),
    make('match-gap', timestamp('2026-12-04T00:00:00Z')),
  ]);
  const fields = ['memberProfile', 'profileStatistics', 'profileNickname', 'matchHistory', 'matchDate', 'result', 'map'];
  const access = {
    async authorizeList() { return { allowed: true, accessRevision: 'access-current', fields }; },
    async authorizeCard() { return { allowed: true, accessRevision: 'access-current', fields }; },
  };
  const app = new MatchReadApplication(access, repository);
  const profileRef = await repository.profileReferenceFor('private-person-a');
  const profile = await app.profile(allowedContext, profileRef, { period: 'custom', from: '2026-12-01', to: '2026-12-04' });
  assert.equal(profile.status, 'found');
  if (profile.status !== 'found') return;
  assert.equal(profile.fields.statistics.matches, 3);
  assert.equal(profile.fields.statistics.wins, 3);
  const all = await app.profile(allowedContext, profileRef, { period: 'all' });
  assert.equal(all.status, 'found');
  if (all.status === 'found') assert.equal(all.fields.statistics.matches, 3);
  const empty = await app.profile(allowedContext, profileRef, { period: 'custom', from: '2030-01-01', to: '2030-02-01' });
  assert.equal(empty.status, 'found');
  if (empty.status === 'found') {
    assert.deepEqual(empty.fields.history, []);
    assert.equal(Object.hasOwn(empty.fields, 'statistics'), false);
    assert.equal(empty.fields.nickname, null);
  }
});

test('personal Wrapped counts known and unknown outcomes directly from authorized eligible matches', async () => {
  const matchDay = { status: 'confirmed', precision: 'date-time', instant: '2026-12-02T18:00:00Z', evidenceRef: 'private-match-date' };
  const membershipPeriods = [{ startsAt: { status: 'confirmed', precision: 'day', day: '2020-01-01', evidenceRef: 'private-membership' }, endsAt: null }];
  const make = (matchId, outcome, statistics, statisticalScope = 'eligible') => {
    const value = record(matchId, 'canonical-current', outcome);
    value.matchDate = matchDay;
    value.statistics = statistics;
    value.statisticalScope = statisticalScope;
    value.participants = value.participants.map((participant, index) => ({
      ...participant,
      membershipPeriods: index === 0 ? membershipPeriods : undefined,
      statistics: statistics === 'eligible' ? { kills: 10, deaths: 5, assists: 2, damage: 1000, roundsPlayed: 20, headshotKills: 4 } : undefined,
    }));
    return value;
  };
  const repository = new InMemoryMatchReadRepository([
    make('wrapped-win-with-stats', 'win', 'eligible'),
    make('wrapped-draw-without-game-stats', 'draw', 'unknown'),
    make('wrapped-unknown-outcome', 'unknown', 'unknown'),
    make('wrapped-excluded-match', 'loss', 'excluded', 'excluded'),
    make('wrapped-conflicted-outcome', 'conflicted', 'conflicted'),
  ]);
  const fields = ['memberProfile', 'profileStatistics', 'matchDate'];
  const accessWith = grants => ({
    async authorizeList() { return { allowed: true, accessRevision: 'access-wrapped', fields: [...fields, ...grants] }; },
    async authorizeCard(_context, matchId) {
      return matchId === 'wrapped-excluded-match'
        ? { allowed: false, accessRevision: 'access-wrapped' }
        : { allowed: true, accessRevision: 'access-wrapped', fields: [...fields, ...grants] };
    },
  });
  const app = new MatchReadApplication(accessWith([]), repository);
  const reference = await repository.profileReferenceFor('private-person-a');
  const result = await app.profile(allowedContext, reference, { period: 'all' });
  assert.equal(result.status, 'found');
  if (result.status !== 'found') return;
  assert.equal(result.fields.statistics.matches, 1, 'game-statistics aggregation has a narrower sample');
  assert.equal(result.fields.statistics.wrapped, undefined, 'profileStatistics alone does not grant a new outcome-derived Wrapped projection');
  const resultGranted = await new MatchReadApplication(accessWith(['result']), repository).profile(allowedContext, reference, { period: 'all' });
  assert.equal(resultGranted.status, 'found');
  if (resultGranted.status !== 'found') return;
  assert.deepEqual(resultGranted.fields.statistics.wrapped, {
    eligibleMatches: 3,
    knownOutcomeMatches: 2,
    unknownOutcomeMatches: 1,
    confirmedOutcomes: { wins: 1, draws: 1, losses: 0 },
    winPercent: 50,
    coverage: 'unknown',
  });

  const replayedCanonical = new InMemoryMatchReadRepository([
    make('wrapped-replayed-canonical', 'win', 'eligible'),
    make('wrapped-replayed-canonical', 'win', 'eligible'),
  ]);
  const replayedRef = await replayedCanonical.profileReferenceFor('private-person-a');
  const replayed = await new MatchReadApplication(accessWith(['result']), replayedCanonical).profile(allowedContext, replayedRef, { period: 'all' });
  assert.equal(replayed.status, 'found');
  if (replayed.status === 'found') assert.deepEqual(replayed.fields.statistics.wrapped, {
    eligibleMatches: 1, knownOutcomeMatches: 1, unknownOutcomeMatches: 0,
    confirmedOutcomes: { wins: 1, draws: 0, losses: 0 }, winPercent: 100, coverage: 'unknown',
  }, 'replayed rows for one canonical match contribute once to Wrapped');

  const unknownOnly = new InMemoryMatchReadRepository([make('wrapped-unknown-only', 'unknown', 'unknown')]);
  const unknownRef = await unknownOnly.profileReferenceFor('private-person-a');
  const zeroDenominator = await new MatchReadApplication(accessWith(['result']), unknownOnly).profile(allowedContext, unknownRef, { period: 'all' });
  assert.equal(zeroDenominator.status, 'found');
  if (zeroDenominator.status === 'found') assert.deepEqual(zeroDenominator.fields.statistics.wrapped, {
    eligibleMatches: 1, knownOutcomeMatches: 0, unknownOutcomeMatches: 1,
    confirmedOutcomes: { wins: 0, draws: 0, losses: 0 }, winPercent: null, coverage: 'unknown',
  });

  let authorizationChecks = 0;
  const revokingAccess = {
    async authorizeList() { return { allowed: true, accessRevision: 'access-wrapped', fields: [...fields, 'result'] }; },
    async authorizeCard() {
      authorizationChecks += 1;
      return authorizationChecks === 1
        ? { allowed: true, accessRevision: 'access-wrapped', fields: [...fields, 'result'] }
        : { allowed: false, accessRevision: 'access-revoked' };
    },
  };
  const revoked = await new MatchReadApplication(revokingAccess, unknownOnly).profile(allowedContext, unknownRef, { period: 'all' });
  assert.deepEqual(revoked, { status: 'not-found' }, 'a revoke before final Access check returns no profile or wrapped values');
});

test('correct continuation uses opaque cursor and deterministic order in the same view', async () => {
  const repository = new InMemoryMatchReadRepository([
    record('match-private-b', 'match-r2', 'loss'),
    record('match-private-a', 'match-r1', 'win'),
    record('match-private-c', 'match-r3', 'draw'),
  ]);
  const app = appFor(repository, { allowed: true, revision: 'access-r8' }, ['result']);
  const first = await app.list(allowedContext, { limit: 1 });
  assert.equal(first.status, 'ok');
  if (first.status !== 'ok') return;
  assert.match(first.projectionContext, /^[0-9a-f-]{36}$/);
  assert.deepEqual(first.items, [{ cardRef: 'match-ref-1', revision: 'match-r1', fields: { result: 'win' } }]);
  assert.equal(typeof first.nextCursor, 'string');
  const second = await app.list(allowedContext, { limit: 1, cursor: first.nextCursor });
  assert.equal(second.status, 'ok');
  if (second.status !== 'ok') return;
  assert.equal(second.projectionContext, first.projectionContext);
  assert.deepEqual(second.items, [{ cardRef: 'match-ref-2', revision: 'match-r2', fields: { result: 'loss' } }]);
  assert.notEqual(second.nextCursor, first.nextCursor);
});

test('archive summary requires a stable repository snapshot and never substitutes a cursor page', async () => {
  const canonical = new InMemoryMatchReadRepository([record('match-private-a', 'current-r1', 'win')]);
  let pagedReads = 0;
  const withoutSnapshot = {
    async list(input) { pagedReads++; return canonical.list(input); },
    getById: (...args) => canonical.getById(...args),
    referenceFor: (...args) => canonical.referenceFor(...args),
    resolveReference: (...args) => canonical.resolveReference(...args),
    profileReferenceFor: (...args) => canonical.profileReferenceFor(...args),
    resolveProfileReference: (...args) => canonical.resolveProfileReference(...args),
    recordsForPerson: (...args) => canonical.recordsForPerson(...args),
  };
  const fields = ['result', 'completeness', 'playerStatistics'];
  const access = { async authorizeList() { return { allowed: true, accessRevision: 'access-r1', fields }; }, async authorizeCard() { return { allowed: true, accessRevision: 'access-r1', fields }; } };
  const absent = new MatchReadApplication(access, withoutSnapshot);
  assert.deepEqual(await absent.archiveSummary(allowedContext), { status: 'internal-error' });
  assert.equal(pagedReads, 0);

  let snapshots = 0;
  const readSnapshot = canonical.readCanonicalSnapshot.bind(canonical);
  canonical.readCanonicalSnapshot = async () => {
    const snapshot = await readSnapshot();
    snapshots++;
    return snapshots === 1 ? snapshot : { ...snapshot, viewRevision: 'changed-view' };
  };
  const inconsistent = new MatchReadApplication(access, canonical);
  assert.deepEqual(await inconsistent.archiveSummary(allowedContext), { status: 'restricted' });
});

test('archive periods reuse Kyiv boundaries and require full date-precision containment', async () => {
  const dateTime = instant => ({ status: 'confirmed', precision: 'date-time', instant, evidenceRef: 'private-date-proof' });
  const rows = [
    { ...record('march-start', 'r1', 'win'), matchDate: dateTime('2026-03-29T00:30:00Z') },
    { ...record('april-boundary', 'r1', 'loss'), matchDate: dateTime('2026-03-31T21:00:00Z') },
    { ...record('march-coarse', 'r1', 'draw'), matchDate: { status: 'confirmed', precision: 'month', month: '2026-03', evidenceRef: 'private-month-proof' } },
    { ...record('date-unknown', 'r1', 'unknown'), matchDate: { status: 'unknown' } },
  ];
  const repo = new InMemoryMatchReadRepository(rows);
  const fields = ['result', 'completeness', 'playerStatistics', 'matchDate'];
  const access = { async authorizeList() { return { allowed: true, accessRevision: 'access-r1', fields }; }, async authorizeCard() { return { allowed: true, accessRevision: 'access-r1', fields }; } };
  const app = new MatchReadApplication(access, repo);
  const march = await app.archiveSummary(allowedContext, { period: 'current-month', now: '2026-03-29T00:30:00Z' });
  assert.equal(march.status, 'ok');
  assert.deepEqual(march.value, { period: 'current-month', dateUncertainMatches: 1, eligibleMatches: 2, knownOutcomeMatches: 2, unknownOutcomeMatches: 0, confirmedOutcomes: { wins: 1, draws: 1, losses: 0 }, winPercent: 50, metrics: { kd: 'unknown', adr: 'unknown', headshotPercent: 'unknown', rating: 'unknown' }, coverage: 'unknown', maximumKills: { status: 'unknown' } });
  const year = await app.archiveSummary(allowedContext, { period: 'current-year', now: '2026-03-29T00:30:00Z' });
  assert.equal(year.status, 'ok');
  assert.equal(year.value.eligibleMatches, 3);
  assert.equal(year.value.dateUncertainMatches, 1);
  const custom = await app.archiveSummary(allowedContext, { period: 'custom', from: '2026-03-29', to: '2026-03-30' });
  assert.equal(custom.status, 'ok');
  assert.equal(custom.value.eligibleMatches, 1);
  assert.equal(custom.value.dateUncertainMatches, 2);
  const unknownOnly = new MatchReadApplication(access, new InMemoryMatchReadRepository([rows[3]]));
  const zeroKnown = await unknownOnly.archiveSummary(allowedContext, { period: 'all' });
  assert.equal(zeroKnown.status, 'ok');
  assert.equal(zeroKnown.value.eligibleMatches, 1);
  assert.equal(zeroKnown.value.dateUncertainMatches, 1);
  assert.equal(zeroKnown.value.knownOutcomeMatches, 0);
  assert.equal(zeroKnown.value.winPercent, null);
});

test('malformed, unknown, and stale-revision cursors fail explicitly instead of restarting at page one', async () => {
  const repository = new InMemoryMatchReadRepository([record('match-private-a'), record('match-private-b')]);
  const app = appFor(repository, { allowed: true, revision: 'access-r8' });
  assert.deepEqual(await app.list(allowedContext, { limit: 1, cursor: 'malformed-or-unknown' }), { status: 'invalid-cursor' });

  const first = await app.list(allowedContext, { limit: 1 });
  assert.equal(first.status, 'ok');
  if (first.status !== 'ok' || first.nextCursor === null) return;
  repository.replaceSnapshot([record('match-private-a', 'match-r4'), record('match-private-b', 'match-r5')], 'synthetic-view-r4');
  assert.deepEqual(await app.list(allowedContext, { limit: 1, cursor: first.nextCursor }), { status: 'stale-cursor' });
});

test('access is rechecked after async list and card reads; changed grant or field revision returns no data or metadata', async () => {
  const state = { allowed: true, revision: 'access-r8', fields: ['result', 'completeness'] };
  const base = new InMemoryMatchReadRepository([record('match-private-existing')]);
  const revokingRepository = {
    async list(input) { const result = await base.list(input); state.allowed = false; state.revision = 'access-r9'; return result; },
    async getById(id) { const result = await base.getById(id); state.allowed = false; state.revision = 'access-r9'; return result; },
    referenceFor: id => base.referenceFor(id),
    resolveReference: ref => base.resolveReference(ref),
  };
  const app = appFor(revokingRepository, state);
  assert.deepEqual(await app.list(allowedContext, { limit: 10 }), { status: 'restricted' });
  state.allowed = true;
  state.revision = 'access-r8';
  const hiddenRef = await base.referenceFor('match-private-existing');
  assert.deepEqual(await app.card(allowedContext, hiddenRef), { status: 'not-found' });
  state.allowed = true;
  state.revision = 'access-r8';
  assert.deepEqual(await app.card(allowedContext, 'invalid-match-reference'), { status: 'not-found' });
  assert.equal(base.calls.list, 1);
  assert.equal(base.calls.getById, 1);
});

test('incompatible field policy revision fails closed even when access remains allowed', async () => {
  const state = { allowed: true, revision: 'access-r8', fields: ['result', 'completeness'] };
  const base = new InMemoryMatchReadRepository([record('match-private-a')]);
  const repo = {
    async list(input) { const result = await base.list(input); state.fields = ['result']; return result; },
    getById: id => base.getById(id),
    referenceFor: id => base.referenceFor(id),
    resolveReference: ref => base.resolveReference(ref),
  };
  const app = appFor(repo, state);
  assert.deepEqual(await app.list(allowedContext, { limit: 1 }), { status: 'restricted' });
});

test('card read fails closed when the authorization revision changes after retrieval', async () => {
  const state = { allowed: true, revision: 'access-r8', fields: ['result'] };
  const base = new InMemoryMatchReadRepository([record('match-private-a')]);
  const repo = {
    list: input => base.list(input),
    async getById(id) { const value = await base.getById(id); state.revision = 'access-r9'; return value; },
    referenceFor: id => base.referenceFor(id),
    resolveReference: ref => base.resolveReference(ref),
  };
  const app = appFor(repo, state);
  assert.deepEqual(await app.card(allowedContext, await base.referenceFor('match-private-a')), { status: 'not-found' });
});

test('card read fails closed when only one field grant is revoked during the async read', async () => {
  const state = { allowed: true, revision: 'access-r8', fields: ['map', 'composition'] };
  const base = new InMemoryMatchReadRepository([record('match-private-a')]);
  const repo = {
    list: input => base.list(input),
    async getById(id) { const value = await base.getById(id); state.fields = ['map']; return value; },
    referenceFor: id => base.referenceFor(id),
    resolveReference: ref => base.resolveReference(ref),
  };
  const app = appFor(repo, state, ['map', 'composition']);
  assert.deepEqual(await app.card(allowedContext, await base.referenceFor('match-private-a')), { status: 'not-found' });
});

test('repository read failures stay distinguishable from authorization denial', async () => {
  const repository = new InMemoryMatchReadRepository([record('match-private-a')]);
  repository.list = async () => { throw new Error('synthetic read failure'); };
  const app = appFor(repository, { allowed: true, revision: 'access-r8' });
  assert.deepEqual(await app.list(allowedContext, { limit: 1 }), { status: 'internal-error' });
});

test('projection omits fields not authorized and strips all IDs, evidence, provenance, and repository extensions', async () => {
  const repository = new InMemoryMatchReadRepository([record('match-private-a', 'match-r1', 'win')]);
  const onlyResult = appFor(repository, { allowed: true, revision: 'access-r8' }, ['result']);
  const onlyResultCard = await onlyResult.card(allowedContext, await repository.referenceFor('match-private-a'));
  assert.deepEqual(withoutProjectionContext(onlyResultCard), {
    status: 'found', revision: 'match-r1', fields: { result: 'win' },
  });
  const denied = appFor(repository, { allowed: false, revision: 'access-r8' });
  assert.deepEqual(await denied.card(allowedContext, await repository.referenceFor('match-private-a')), { status: 'not-found' });
  assert.deepEqual(await denied.list(allowedContext, { limit: 1 }), { status: 'restricted' });
});

test('map and roster-size composition project only when each field is granted and preserve explicit unknown', async () => {
  const unknown = { ...record('match-private-unknown-map'), map: { status: 'unknown' }, teams: { status: 'unknown' } };
  const repository = new InMemoryMatchReadRepository([record('match-private-safe'), unknown]);
  const mapOnly = appFor(repository, { allowed: true, revision: 'access-r8' }, ['map']);
  const mapList = await mapOnly.list(allowedContext, { limit: 1 });
  assert.equal(mapList.status, 'ok');
  if (mapList.status !== 'ok') return;
  assert.deepEqual(mapList.items[0]?.fields, { map: { status: 'confirmed', name: 'Synthetic Map A' } });
  const compositionOnly = appFor(repository, { allowed: true, revision: 'access-r8' }, ['composition']);
  const card = await compositionOnly.card(allowedContext, await repository.referenceFor('match-private-safe'));
  assert.deepEqual(withoutProjectionContext(card), { status: 'found', revision: 'match-r3', fields: { composition: { status: 'confirmed', sides: [{ participantCount: 5 }, { participantCount: 5 }] } } });
  const unknownFields = appFor(repository, { allowed: true, revision: 'access-r8' }, ['map', 'composition']);
  const unknownCard = await unknownFields.card(allowedContext, await repository.referenceFor('match-private-unknown-map'));
  assert.deepEqual(withoutProjectionContext(unknownCard), { status: 'found', revision: 'match-r3', fields: { map: { status: 'unknown' }, composition: { status: 'unknown' } } });
});

test('review conflict is not exposed as a user field while unknown remains explicit', async () => {
  const repository = new InMemoryMatchReadRepository([
    record('match-conflicted', 'match-r9', 'conflicted'),
    record('match-unknown', 'match-r10', 'unknown'),
  ]);
  const app = appFor(repository, { allowed: true, revision: 'access-r8' }, ['result', 'completeness']);
  const result = await app.list(allowedContext, { limit: 2 });
  assert.deepEqual(withoutProjectionContext(result), {
    status: 'ok',
    items: [
      { cardRef: 'match-ref-1', revision: 'match-r9', fields: { completeness: 'incomplete' } },
      { cardRef: 'match-ref-2', revision: 'match-r10', fields: { result: 'unknown', completeness: 'incomplete' } },
    ],
    nextCursor: null,
  });
});
