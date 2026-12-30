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

test('personal Wrapped requires result grant and counts deduplicated authorized outcome facts', async () => {
  const matchDate = { status: 'confirmed', precision: 'date-time', instant: '2026-12-02T18:00:00Z', evidenceRef: 'private-match-date' };
  const membershipPeriods = [{ startsAt: { status: 'confirmed', precision: 'day', day: '2020-01-01', evidenceRef: 'private-membership' }, endsAt: null }];
  const makeWrapped = (matchId, outcome, statisticalScope = 'eligible', statistics = 'unknown') => {
    const value = record(matchId, 'canonical-current', outcome);
    value.matchDate = matchDate;
    value.statisticalScope = statisticalScope;
    value.statistics = statistics;
    value.participants = value.participants.map((participant, index) => ({
      ...participant,
      membershipPeriods: index === 0 ? membershipPeriods : undefined,
      statistics: index === 0 && statistics === 'eligible' ? { kills: 10, deaths: 5, assists: 2, damage: 1000, roundsPlayed: 20, headshotKills: 4 } : undefined,
    }));
    return value;
  };
  const repository = new InMemoryMatchReadRepository([
    makeWrapped('wrapped-win', 'win', 'eligible', 'eligible'),
    makeWrapped('wrapped-draw', 'draw'),
    makeWrapped('wrapped-unknown', 'unknown'),
    makeWrapped('wrapped-excluded', 'loss', 'excluded'),
    makeWrapped('wrapped-conflicted', 'conflicted', 'conflicted'),
    makeWrapped('wrapped-win', 'win', 'eligible', 'eligible'),
  ]);
  const fields = ['memberProfile', 'profileStatistics', 'matchDate'];
  const accessWith = grants => ({
    async authorizeList() { return { allowed: true, accessRevision: 'access-wrapped', fields: [...fields, ...grants] }; },
    async authorizeCard(_context, matchId) { return { allowed: matchId !== 'wrapped-excluded', accessRevision: 'access-wrapped', fields: [...fields, ...grants] }; },
  });
  const reference = await repository.profileReferenceFor('private-person-a');
  const statsOnly = await new MatchReadApplication(accessWith([]), repository).profile(allowedContext, reference, { period: 'all' });
  assert.equal(statsOnly.status, 'found');
  if (statsOnly.status !== 'found') return;
  assert.equal(statsOnly.fields.statistics.wrapped, undefined, 'profileStatistics alone cannot expose outcomes');
  const granted = await new MatchReadApplication(accessWith(['result']), repository).profile(allowedContext, reference, { period: 'all' });
  assert.equal(granted.status, 'found');
  if (granted.status !== 'found') return;
  assert.deepEqual(granted.fields.statistics.wrapped, {
    eligibleMatches: 3, knownOutcomeMatches: 2, unknownOutcomeMatches: 1,
    confirmedOutcomes: { wins: 1, draws: 1, losses: 0 }, winPercent: 50, coverage: 'unknown',
  });
  const unknownRepo = new InMemoryMatchReadRepository([makeWrapped('wrapped-only-unknown', 'unknown')]);
  const unknownRef = await unknownRepo.profileReferenceFor('private-person-a');
  const unknown = await new MatchReadApplication(accessWith(['result']), unknownRepo).profile(allowedContext, unknownRef, { period: 'all' });
  assert.equal(unknown.status, 'found');
  if (unknown.status === 'found') assert.equal(unknown.fields.statistics.wrapped.winPercent, null, 'WIN% is null without confirmed outcomes');
  let checks = 0;
  const revokingAccess = {
    async authorizeList() { return { allowed: true, accessRevision: 'access-wrapped', fields: [...fields, 'result'] }; },
    async authorizeCard() { checks++; return checks === 1 ? { allowed: true, accessRevision: 'access-wrapped', fields: [...fields, 'result'] } : { allowed: false, accessRevision: 'revoked' }; },
  };
  assert.deepEqual(await new MatchReadApplication(revokingAccess, unknownRepo).profile(allowedContext, unknownRef, { period: 'all' }), { status: 'not-found' });
});

test('profile final Access rechecks are bounded without omitting a candidate match', async () => {
  const records = Array.from({ length: 40 }, (_, index) => record(`profile-access-${String(index).padStart(2, '0')}`));
  const repository = new InMemoryMatchReadRepository(records);
  let checks = 0;
  let inFlight = 0;
  let maximumInFlight = 0;
  const fields = ['memberProfile'];
  const access = {
    async authorizeList() { return { allowed: true, accessRevision: 'access-r1', fields }; },
    async authorizeCard() {
      checks++;
      inFlight++;
      maximumInFlight = Math.max(maximumInFlight, inFlight);
      try {
        await new Promise(resolve => setTimeout(resolve, 1));
        return { allowed: true, accessRevision: 'access-r1', fields };
      } finally { inFlight--; }
    },
  };
  const app = new MatchReadApplication(access, repository);
  const reference = await repository.profileReferenceFor('private-person-a');
  const result = await app.profile(allowedContext, reference, { period: 'all' });
  assert.equal(result.status, 'found');
  assert.equal(checks, records.length * 2, 'every candidate receives both initial and final independent Access checks');
  assert.equal(maximumInFlight, 16, 'the final D1-backed Access pass runs in bounded batches');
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

test('canonical recency uses confirmed match time across pages and profile, with Kyiv-safe coarse-date periods', async () => {
  const makeDated = (id, date, outcome = 'win') => {
    const value = record(id, 'canonical-current', outcome);
    value.matchDate = date;
    value.statisticalScope = 'eligible';
    value.statistics = 'eligible';
    value.participants = value.participants.map(participant => ({
      ...participant,
      membershipPeriods: [{ startsAt: { status: 'confirmed', precision: 'date-time', instant: '2026-01-01T00:00:00Z', evidenceRef: 'synthetic-membership-start' }, endsAt: null }],
      statistics: { kills: 9, deaths: 4, assists: 3, damage: 800, roundsPlayed: 20, headshotKills: 2 },
      currentMadNickname: { status: 'confirmed', value: 'Synthetic Player', evidenceRef: 'synthetic-current-name' },
    }));
    return value;
  };
  const rows = [
    makeDated('match-z-exact', { status: 'confirmed', precision: 'date-time', instant: '2026-03-29T00:30:00Z', evidenceRef: 'synthetic-exact-date' }, 'unknown'),
    makeDated('match-a-coarse', { status: 'confirmed', precision: 'month', month: '2026-03', evidenceRef: 'synthetic-coarse-date' }, 'draw'),
    makeDated('match-newest', { status: 'confirmed', precision: 'date-time', instant: '2026-04-01T00:00:00Z', evidenceRef: 'synthetic-newest-date' }, 'win'),
    makeDated('match-unknown', { status: 'unknown' }, 'unknown'),
  ];
  const fields = ['result', 'completeness', 'playerStatistics', 'currentMadNickname', 'matchDate', 'memberProfile', 'matchHistory', 'profileStatistics'];
  const access = { async authorizeList() { return { allowed: true, accessRevision: 'access-synthetic-current', fields }; }, async authorizeCard() { return { allowed: true, accessRevision: 'access-synthetic-current', fields }; } };
  const repository = new InMemoryMatchReadRepository(rows, 'view-synthetic-current');
  const app = new MatchReadApplication(access, repository);
  const first = await app.list(allowedContext, { limit: 2 });
  assert.equal(first.status, 'ok');
  if (first.status !== 'ok') return;
  assert.deepEqual(first.items.map(item => item.revision), ['canonical-current', 'canonical-current']);
  assert.deepEqual(first.items.map(item => item.fields.matchDate?.status === 'confirmed' ? item.fields.matchDate.precision : 'unknown'), ['date-time', 'date-time']);
  assert.ok(first.nextCursor);
  const second = await app.list(allowedContext, { limit: 2, cursor: first.nextCursor });
  assert.equal(second.status, 'ok');
  if (second.status !== 'ok') return;
  assert.deepEqual(second.items.map(item => item.fields.matchDate?.status === 'confirmed' ? item.fields.matchDate.precision : 'unknown'), ['month', 'unknown']);
  assert.equal(second.items[1]?.fields.matchDate?.status, 'unknown');

  const profileRef = await repository.profileReferenceFor('private-person-a');
  const profile = await app.profile(allowedContext, profileRef, { period: 'all' });
  assert.equal(profile.status, 'found');
  if (profile.status !== 'found') return;
  assert.deepEqual(profile.fields.history?.map(item => item.date?.status === 'confirmed' ? item.date.precision : 'unknown'), ['date-time', 'date-time', 'month']);
  assert.equal(profile.fields.statistics?.matches, 3, 'unknown match date is excluded while unknown outcome preserves its eligible statistic row');

  const march = await app.archiveSummary(allowedContext, { period: 'current-month', now: '2026-03-29T00:30:00Z' });
  assert.equal(march.status, 'ok');
  if (march.status !== 'ok') return;
  assert.deepEqual({ eligible: march.value.eligibleMatches, uncertain: march.value.dateUncertainMatches, unknown: march.value.unknownOutcomeMatches }, { eligible: 2, uncertain: 1, unknown: 1 });
  const custom = await app.archiveSummary(allowedContext, { period: 'custom', from: '2026-03-01', to: '2026-04-01' });
  assert.equal(custom.status, 'ok');
  if (custom.status !== 'ok') return;
  assert.deepEqual({ eligible: custom.value.eligibleMatches, uncertain: custom.value.dateUncertainMatches, unknown: custom.value.unknownOutcomeMatches }, { eligible: 2, uncertain: 1, unknown: 1 });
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

test('F21 returns an empty chemistry list only for an authorized empty snapshot and preserves card-level name withholding', async () => {
  const baseFields = ['result', 'completeness', 'playerStatistics'];
  const fieldsWithNames = [...baseFields, 'currentMadNickname'];
  const allowList = fields => ({
    async authorizeList() { return { allowed: true, accessRevision: 'access-chemistry', fields }; },
    async authorizeCard() { return { allowed: true, accessRevision: 'access-chemistry', fields }; },
  });

  const emptyRepository = new InMemoryMatchReadRepository([]);
  const empty = await new MatchReadApplication(allowList(fieldsWithNames), emptyRepository).archiveSummary(allowedContext);
  assert.equal(empty.status, 'ok');
  if (empty.status !== 'ok') return;
  assert.deepEqual(empty.value.chemistry, [], 'the allowed, empty canonical snapshot is a proven empty result');

  const emptyWithoutNameGrant = await new MatchReadApplication(allowList(baseFields), emptyRepository).archiveSummary(allowedContext);
  assert.equal(emptyWithoutNameGrant.status, 'ok');
  if (emptyWithoutNameGrant.status !== 'ok') return;
  assert.equal(Object.hasOwn(emptyWithoutNameGrant.value, 'chemistry'), false, 'names are not inferred from a missing field grant');

  const row = record('chemistry-card-name-withheld', 'current-r1', 'win');
  row.participants = row.participants.map((participant, index) => ({
    ...participant,
    currentMadNickname: { status: 'confirmed', value: index === 0 ? 'Private One' : 'Private Two', evidenceRef: 'private-name-proof' },
  }));
  const cardWithheld = {
    async authorizeList() { return { allowed: true, accessRevision: 'access-chemistry', fields: fieldsWithNames }; },
    async authorizeCard() { return { allowed: true, accessRevision: 'access-chemistry', fields: baseFields }; },
  };
  const withheld = await new MatchReadApplication(cardWithheld, new InMemoryMatchReadRepository([row])).archiveSummary(allowedContext);
  assert.equal(withheld.status, 'ok');
  if (withheld.status !== 'ok') return;
  assert.equal(Object.hasOwn(withheld.value, 'chemistry'), false, 'a list grant cannot override the row-level name denial');
  assert.equal(JSON.stringify(withheld).includes('Private One'), false);
  assert.equal(JSON.stringify(withheld).includes('Private Two'), false);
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


test('explicit historical/archive scopes do not erase admitted historical outcomes or promote them to strict Chemistry', async () => {
  const fields = ['result', 'completeness', 'playerStatistics', 'currentMadNickname'];
  const strict = record('strict', 'r1', 'win');
  const historical = { ...record('historical', 'r1', 'loss'), statisticalScope: 'unknown', historicalEligibility: 'eligible' };
  const unclassified = { ...record('unknown', 'r1', 'win'), statisticalScope: 'unknown', historicalEligibility: 'unknown', opposingResults: true };
  const repository = new InMemoryMatchReadRepository([strict, historical, unclassified]);
  const decision = { allowed: true, accessRevision: 'r1', fields };
  let batches = 0;
  let revoked = false;
  const access = {
    async authorizeList() { return decision; },
    async authorizeCard() { throw new Error('uniform port must use its checked batch'); },
    async authorizeCards(_context, ids) {
      batches++;
      return ids.map(() => revoked && batches % 2 === 0 ? { allowed: false, accessRevision: 'revoked' } : decision);
    },
  };
  const app = new MatchReadApplication(access, repository);
  const strictResult = await app.archiveSummary(allowedContext, { period: 'all', scope: 'strict' });
  assert.equal(strictResult.status, 'ok');
  assert.equal(strictResult.value.eligibleMatches, 1);
  const historicResult = await app.archiveSummary(allowedContext, { period: 'all', scope: 'historical' });
  assert.equal(historicResult.status, 'ok');
  assert.deepEqual(historicResult.value.confirmedOutcomes, { wins: 0, draws: 0, losses: 1 });
  assert.deepEqual(historicResult.value.chemistry, []);
  const allResult = await app.archiveSummary(allowedContext, { period: 'all', scope: 'all' });
  assert.equal(allResult.status, 'ok');
  assert.equal(allResult.value.eligibleMatches, 3);
  assert.equal(allResult.value.unknownOutcomeMatches, 1);
  assert.equal(allResult.value.winPercent, 50);
  assert.deepEqual(allResult.value.chemistry, []);
  assert.equal(batches, 6, 'two fresh ordered batch checks per summary');
  revoked = true;
  assert.deepEqual(await app.archiveSummary(allowedContext, { period: 'all', scope: 'historical' }), { status: 'restricted' });
});


test('protected roster archive profile reads admitted historical observations without asserting strict membership', async () => {
  const personId = 'private-person-a';
  const date = { status: 'confirmed', precision: 'day', day: '2026-11-24', evidenceRef: 'known-date' };
  const historic = (id, result, extra = {}) => ({
    ...record(id, 'r1', 'win'), matchDate: date, statisticalScope: 'unknown', statistics: 'unknown',
    historicalEligibility: 'eligible', opposingResults: true,
    participants: [{ personId, identityStatus: 'confirmed', membershipAtMatch: 'unknown', teamAssignment: 'unknown', teamId: null, result, statistics: { kills: 12, deaths: 10, assists: 6 } }], ...extra,
  });
  const historicWin = historic('h-win', 'win'), historicLoss = historic('h-loss', 'loss');
  const unknown = historic('h-unknown', 'unknown', { historicalEligibility: 'unknown' });
  const repo = new InMemoryMatchReadRepository([historicWin, historicLoss, unknown]);
  const ref = await repo.profileReferenceFor(personId);
  repo.existingMatchReferencesForPerson = async () => new Map([['h-win', 'opaque-existing-win']]);
  const fields = ['memberProfile', 'profileStatistics', 'matchHistory', 'matchDate', 'result', 'map'];
  let revoked = false;
  const decision = { allowed: true, accessRevision: 'r1', fields };
  const access = {
    async authorizeList() { return decision; },
    async authorizeCard() { throw new Error('must batch'); },
    async authorizeCards(_ctx, ids) { return ids.map(() => revoked ? { allowed: false, accessRevision: 'revoked' } : decision); },
  };
  const app = new MatchReadApplication(access, repo);
  const ordinary = await app.profile(allowedContext, ref, { period: 'all', scope: 'historical' });
  assert.equal(ordinary.status, 'not-found', 'opaque ref alone cannot enable archived participation reads');
  const strict = await app.profile(allowedContext, ref, { period: 'all', scope: 'strict', admittedRosterArchive: true });
  assert.equal(strict.status, 'not-found', 'archived identity never establishes strict membership');
  const historical = await app.profile(allowedContext, ref, { period: 'all', scope: 'historical', admittedRosterArchive: true });
  assert.equal(historical.status, 'found');
  assert.equal(historical.fields.statistics.matches, 2);
  assert.equal(historical.fields.statistics.wins, 1);
  assert.equal(historical.fields.statistics.losses, 1);
  assert.equal(historical.fields.statistics.kills, 24);
  assert.equal(historical.fields.statistics.deaths, 20);
  assert.deepEqual(historical.fields.history.map(row => [row.result, row.cardRef]).sort(), [['loss', undefined], ['win', 'opaque-existing-win']]);
  const all = await app.profile(allowedContext, ref, { period: 'all', scope: 'all', admittedRosterArchive: true });
  assert.equal(all.status, 'found');
  assert.equal(all.fields.statistics.matches, 3);
  assert.equal(all.fields.statistics.wrapped.unknownOutcomeMatches, 1);
  assert.equal(all.fields.statistics.wrapped.winPercent, 50);
  revoked = true;
  assert.deepEqual(await app.profile(allowedContext, ref, { period: 'all', scope: 'historical', admittedRosterArchive: true }), { status: 'not-found' });
});

test('isolated Worker instances share an opaque projection fence, preserve unoriented score and admit only checked historical roster facts', async () => {
  const historical = record('archive-control', 'canonical-current', 'win');
  historical.teams = { status: 'unknown' };
  historical.score = { status: 'confirmed', sides: [{ teamId: 'unverified-side-a', score: 13 }, { teamId: 'unverified-side-b', score: 4 }], evidenceRef: 'private-score' };
  historical.participants = historical.participants.map((row, index) => ({ ...row, teamId: null, teamAssignment: 'unknown', membershipAtMatch: 'unknown', statistics: { kills: index === 0 ? 14 : 12, deaths: 8, assists: 6, adr: 92.7 } }));
  const repo = new InMemoryMatchReadRepository([historical]);
  const state = { allowed: true, revision: 'archive-access', fields: ['result', 'score', 'playerStatistics', 'currentMadNickname', 'memberProfile', 'profileStatistics', 'profileNickname'] };
  const first = new MatchReadApplication(accessFor(state), repo);
  // A different module instance has independent isolate-local module state.
  const { MatchReadApplication: IsolatedApplication } = await import('../modules/matches/src/application.ts?separate-worker-isolate');
  const ref = await repo.profileReferenceFor('private-person-a');
  let admitted = true;
  const lookup = async () => admitted ? new Map([['private-person-a', { nickname: 'Synthetic A', role: null, profileRef: ref }]]) : new Map();
  const second = new IsolatedApplication(accessFor(state), repo, lookup);
  const list = await first.list(allowedContext, { limit: 1 });
  const card = await second.card(allowedContext, list.items[0].cardRef);
  assert.equal(card.status, 'found');
  assert.equal(card.projectionContext, list.projectionContext);
  assert.match(card.projectionContext, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(list.items[0].fields.score, { status: 'confirmed', sides: [{ score: 13 }, { score: 4 }] });
  assert.equal(card.fields.participants[0].kind, 'unknown');
  assert.equal(card.fields.participants[0].side, null);
  assert.equal(card.fields.participants[0].statistics.kills, 14);
  assert.equal(card.fields.participants[0].statistics.adr, 92.7);
  assert.equal(card.fields.participants[0].profileRef, ref);
  assert.equal(card.fields.participants[1].statistics, undefined);
  assert.equal(card.fields.participants[1].profileRef, undefined);
  const profile = await second.profile(allowedContext, ref, { period: 'all', scope: 'all' });
  assert.equal(profile.status, 'found');
  assert.equal(profile.projectionContext, card.projectionContext);
  assert.equal(profile.fields.statistics.matches, 1);
  assert.equal(profile.fields.statistics.kills, 14);
  const strict = await second.profile(allowedContext, ref, { period: 'all', scope: 'strict' });
  assert.equal(strict.status, 'not-found');
  state.revision = 'changed-access';
  const changed = (await second.list(allowedContext, { limit: 1 })).projectionContext;
  assert.notEqual(changed, list.projectionContext);
  assert.notEqual((await first.list({ ...allowedContext, sessionId: 'session-other' }, { limit: 1 })).projectionContext, changed);
  admitted = false;
  const restrictedCard = await second.card(allowedContext, list.items[0].cardRef);
  assert.equal(restrictedCard.fields.participants[0].statistics, undefined);
  assert.equal(restrictedCard.fields.participants[0].profileRef, undefined);
  assert.equal((await second.profile(allowedContext, ref, { period: 'all', scope: 'all' })).status, 'not-found');
});

test('available historical records show only verified current member maximum, without claiming strict eligibility', async () => {
  const entry = record('record-historical-eligible', 'current', 'win');
  entry.statisticalScope = 'unknown';
  entry.statistics = 'unknown';
  entry.historicalEligibility = 'eligible';
  entry.participants = entry.participants.map((row, index) => ({ ...row, membershipAtMatch: 'unknown', teamAssignment: 'unknown', teamId: null, result: 'win', statistics: { kills: index === 0 ? 39 : 100 } }));
  const repo = new InMemoryMatchReadRepository([entry]);
  const access = accessFor({ allowed: true, revision: 'access-records', fields: ['result', 'completeness', 'playerStatistics', 'currentMadNickname'] });
  const app = new MatchReadApplication(access, repo, async () => new Map([['private-person-a', { nickname: 'Synthetic A', role: null }]]));
  for (const scope of ['all', 'historical']) {
    const result = await app.archiveSummary(allowedContext, { period: 'all', scope });
    assert.equal(result.status, 'ok');
    assert.deepEqual(result.value.maximumKills, { status: 'confirmed', kills: 39, holders: ['Synthetic A'], coverage: 'unknown' });
    assert.deepEqual(result.value.chemistry, []);
  }
  const strict = await app.archiveSummary(allowedContext, { period: 'all', scope: 'strict' });
  assert.equal(strict.status, 'ok');
  assert.equal(strict.value.eligibleMatches, 0);
  assert.deepEqual(strict.value.maximumKills, { status: 'unknown' });
});
