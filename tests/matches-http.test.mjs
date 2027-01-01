import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyntheticMatchesHttpHarness, requestHttp } from './support/matches-http-harness.mjs';
import { createUnifiedImportHttpFixture } from './support/persistence/unified-import-http-fixture.mjs';
import { syntheticMatch } from './support/persistence/match-read-repository-fixtures.mjs';
import { InMemoryMatchReadRepository } from '../modules/matches/src/testing/in-memory-match-read-repository.ts';
import { assertMatchesOpenApiResponse } from './support/openapi-response-assert.mjs';
import { RosterReadApplication } from '../modules/community/src/roster-application.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const assertNoStore = response => {
  assert.match(response.headers['cache-control'], /private/);
  assert.match(response.headers['cache-control'], /no-store/);
  assert.equal(response.headers.pragma, 'no-cache');
  assert.equal(response.headers.expires, '0');
  assert.equal(response.headers.vary, 'authorization, cookie');
  assert.match(response.headers['content-type'], /^application\/json/);
};

const archiveSummaryCore = ({ period, dateUncertainMatches, eligibleMatches, knownOutcomeMatches, unknownOutcomeMatches, confirmedOutcomes, winPercent, metrics, coverage }) => ({
  period, dateUncertainMatches, eligibleMatches, knownOutcomeMatches, unknownOutcomeMatches, confirmedOutcomes, winPercent, metrics, coverage,
});

test('localhost HTTP validates method, query multiplicity, limits, and rejects client-supplied privilege hints', async () => {
  const fixture = createSyntheticMatchesHttpHarness();
  const baseUrl = await fixture.start();
  try {
    for (const path of [
      '/api/matches',
      '/api/matches?limit=0',
      '/api/matches?limit=101',
      '/api/matches?limit=1.5',
      '/api/matches?limit=1&limit=2',
      '/api/matches?limit=1&map=Mirage&map=Inferno',
      '/api/matches?limit=1&outcome=conflicted',
      `/api/matches?limit=1&map=${'x'.repeat(81)}`,
      '/api/matches?limit=1&from=2026-01-01',
      '/api/matches?limit=1&from=2026-02-30&to=2026-03-01',
      '/api/matches?limit=1&from=2026-03-02&to=2026-03-01',
      '/api/matches?limit=1&role=admin',
    ]) {
      const response = await requestHttp(baseUrl, path, { headers: { 'x-role': 'President', 'x-principal-id': 'test-member' } });
      assert.equal(response.status, 400, path);
      assert.equal(response.body.error, 'invalid_query', path);
      assertMatchesOpenApiResponse('/api/matches', 'GET', response.status, response.body);
      assertNoStore(response);
    }

    fixture.setPrincipal('guest');
    const spoofed = await requestHttp(baseUrl, '/api/matches?limit=1', {
      headers: { 'x-role': 'Member', 'x-principal-id': 'test-member', authorization: 'Bearer fake-member-token' },
    });
    assert.equal(spoofed.status, 403);
    assert.deepEqual(spoofed.body, { error: 'restricted' });
    assertMatchesOpenApiResponse('/api/matches', 'GET', spoofed.status, spoofed.body);
    assertNoStore(spoofed);

    const bodyAttempt = await requestHttp(baseUrl, '/api/matches', { method: 'POST', body: '{"role":"President","principalId":"test-member"}' });
    assert.equal(bodyAttempt.status, 405);
    assert.equal(bodyAttempt.headers.allow, 'GET');
    assert.deepEqual(bodyAttempt.body, { error: 'method_not_allowed' });
    assertMatchesOpenApiResponse('/api/matches', 'GET', bodyAttempt.status, bodyAttempt.body);
    assertNoStore(bodyAttempt);

    const unsupportedMethod = await requestHttp(baseUrl, '/api/matches?limit=1', { method: 'DELETE' });
    assert.equal(unsupportedMethod.status, 405);
    assert.equal(unsupportedMethod.headers.allow, 'GET');
    assert.deepEqual(unsupportedMethod.body, { error: 'method_not_allowed' });
    assertMatchesOpenApiResponse('/api/matches', 'GET', unsupportedMethod.status, unsupportedMethod.body);
    assertNoStore(unsupportedMethod);
  } finally { await fixture.close(); }
});

test('match list filters the canonical set before paging and binds continuation to the filter', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const baseUrl = await fixture.start();
  try {
    let path = '/api/matches?limit=1&map=synthetic%20map&outcome=all';
    const seen = [];
    let continuation = null;
    do {
      const url = new URL(path, baseUrl);
      if (continuation) url.searchParams.set('cursor', continuation);
      const response = await requestHttp(baseUrl, url.pathname + url.search);
      assert.equal(response.status, 200);
      assertMatchesOpenApiResponse('/api/matches', 'GET', response.status, response.body);
      seen.push(...response.body.items);
      continuation = response.body.nextCursor;
      if (seen.length === 1) {
        const changedFilter = await requestHttp(baseUrl, `/api/matches?limit=1&map=synthetic%20map&outcome=loss&cursor=${encodeURIComponent(continuation)}`);
        assert.equal(changedFilter.status, 409, 'a cursor from another filter is stale independent of matching records');
        assert.deepEqual(changedFilter.body, { error: 'stale_cursor' });
      }
    } while (continuation);
    assert.equal(seen.length, 4, 'the first page contains only confirmed map-name matches from the entire canonical list');
    assert.equal(new Set(seen.map(item => item.cardRef)).size, 4, 'continuation has no duplicate matches');
    assert.ok(seen.every(item => item.map.status === 'confirmed' && item.map.name.toLowerCase().includes('synthetic map')));
    assert.ok(seen.some(item => item.result === 'unknown'), 'unknown outcome remains a distinct match value');
    for (const secret of ['canonical-match-private', 'person-private', 'source-private', 'evidence-private']) {
      assert.equal(JSON.stringify(seen).includes(secret), false, `filtered list leaked ${secret}`);
    }

    const beyondFirstPage = await requestHttp(baseUrl, '/api/matches?limit=1&map=synthetic%20map%20d&outcome=unknown');
    assert.equal(beyondFirstPage.status, 200);
    assert.equal(beyondFirstPage.body.items.length, 1);
    assert.equal(beyondFirstPage.body.items[0].map.name, 'Synthetic Map D');
    assert.equal(beyondFirstPage.body.items[0].result, 'unknown');

    fixture.setGrant({ fields: ['result', 'completeness'] });
    const hiddenMapFilter = await requestHttp(baseUrl, '/api/matches?limit=1&map=does-not-exist');
    assert.equal(hiddenMapFilter.status, 403, 'map filter is denied before matching data can affect the response');
    assert.deepEqual(hiddenMapFilter.body, { error: 'restricted' });
    fixture.setGrant({ fields: ['completeness', 'map'] });
    const hiddenOutcomeFilter = await requestHttp(baseUrl, '/api/matches?limit=1&outcome=unknown');
    assert.equal(hiddenOutcomeFilter.status, 403, 'outcome filter is denied when the result field is not granted');
    assert.deepEqual(hiddenOutcomeFilter.body, { error: 'restricted' });
    const noFilterOutcomeAll = await requestHttp(baseUrl, '/api/matches?limit=1&outcome=all');
    assert.equal(noFilterOutcomeAll.status, 200, 'outcome=all does not depend on result-field access');

    fixture.setGrant({ fields: ['result', 'map'] });
    const hiddenDateFilter = await requestHttp(baseUrl, '/api/matches?limit=1&from=2026-12-01&to=2026-12-02');
    assert.equal(hiddenDateFilter.status, 403, 'date filtering requires matchDate-field access independent of match existence');
    assert.deepEqual(hiddenDateFilter.body, { error: 'restricted' });

    fixture.setGrant({ fields: ['result', 'map', 'matchDate'] });
    const ranged = await requestHttp(baseUrl, '/api/matches?limit=1&from=2026-12-01&to=2026-12-02&map=synthetic%20map&outcome=win');
    assert.equal(ranged.status, 200);
    assert.equal(ranged.body.items.length, 1);
    assert.equal(ranged.body.items[0].cardRef.includes('canonical-match-private'), false);
    assert.deepEqual(ranged.body.items[0].matchDate, { status: 'confirmed', precision: 'date-time', instant: '2026-12-01T18:30:00.000Z' });
  } finally { await fixture.close(); }
});

test('localhost list and opaque card link return only the authorized projection without raw identifiers', async () => {
  const fixture = createSyntheticMatchesHttpHarness();
  const baseUrl = await fixture.start();
  try {
    const list = await requestHttp(baseUrl, '/api/matches?limit=1', {
      headers: { 'x-role': 'Guest', 'x-principal-id': 'attacker-controlled' },
    });
    assert.equal(list.status, 200);
    assertMatchesOpenApiResponse('/api/matches', 'GET', list.status, list.body);
    assertNoStore(list);
    assert.deepEqual(Object.keys(list.body).sort(), ['items', 'nextCursor', 'projectionContext']);
    assert.match(list.body.projectionContext, /^[0-9a-f-]{36}$/);
    assert.equal(list.raw.includes('access-r'), false);
    assert.equal(list.body.items.length, 1);
    const item = list.body.items[0];
    assert.deepEqual(Object.keys(item).sort(), ['cardRef', 'completeness', 'composition', 'map', 'result', 'revision']);
    assert.equal(item.result, 'win');
    assert.equal(item.completeness, 'incomplete');
    assert.deepEqual(item.map, { status: 'confirmed', name: 'Synthetic Map A' });
    assert.deepEqual(item.composition, { status: 'confirmed', sides: [{ participantCount: 5 }, { participantCount: 5 }] });
    assert.equal(item.cardRef.includes('canonical-match-private'), false);
    for (const secret of ['canonical-match-private', 'person-private', 'team-private', 'source-private', 'source-v9', 'sha256:', 'evidence-private', 'diagnostic', 'statistics']) {
      assert.equal(list.raw.includes(secret), false, `list leaked ${secret}`);
    }

    const card = await requestHttp(baseUrl, `/api/matches/${encodeURIComponent(item.cardRef)}`);
    assert.equal(card.status, 200);
    assertMatchesOpenApiResponse('/api/matches/{matchRef}', 'GET', card.status, card.body);
    assertNoStore(card);
    assert.deepEqual(card.body, { projectionContext: list.body.projectionContext, revision: 'match-r1', result: 'win', completeness: 'incomplete', map: { status: 'confirmed', name: 'Synthetic Map A' }, composition: { status: 'confirmed', sides: [{ participantCount: 5 }, { participantCount: 5 }] } });
    for (const secret of ['canonical-match-private', 'person-private', 'team-private', 'source-private', 'source-v9', 'sha256:', 'evidence-private', 'diagnostic', 'statistics']) {
      assert.equal(card.raw.includes(secret), false, `card leaked ${secret}`);
    }

    const rawId = await requestHttp(baseUrl, '/api/matches/canonical-match-private-a');
    assert.equal(rawId.status, 404);
    assert.deepEqual(rawId.body, { error: 'not_found' });
    assertMatchesOpenApiResponse('/api/matches/{matchRef}', 'GET', rawId.status, rawId.body);
    assertNoStore(rawId);
  } finally { await fixture.close(); }
});

test('archive summary uses unique current canonical snapshot, existing Access, and confirmed eligible outcomes only', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const baseUrl = await fixture.start();
  try {
    const summary = await requestHttp(baseUrl, '/api/matches/summary', { headers: { 'x-role': 'President', 'x-principal-id': 'forged' } });
    assert.equal(summary.status, 200);
    assertNoStore(summary);
    assertMatchesOpenApiResponse('/api/matches/summary', 'GET', summary.status, summary.body);
    assert.deepEqual(archiveSummaryCore(summary.body), { period: 'all', dateUncertainMatches: 0, eligibleMatches: 5, knownOutcomeMatches: 4, unknownOutcomeMatches: 1, confirmedOutcomes: { wins: 2, draws: 1, losses: 1 }, winPercent: 50, metrics: { kd: 'unknown', adr: 'unknown', headshotPercent: 'unknown', rating: 'unknown' }, coverage: 'unknown' });
    for (const secret of ['canonical-match-private', 'person-private', 'team-private', 'evidence-private', 'source-private', 'diagnostic', 'revision']) {
      assert.equal(summary.raw.includes(secret), false, `summary leaked ${secret}`);
    }

    // The match-list grant remains valid, but one record is hidden by the per-card Access decision.
    fixture.setMatchVisible('canonical-match-private-a', false);
    const visibleOnly = await requestHttp(baseUrl, '/api/matches/summary');
    assert.equal(visibleOnly.status, 200);
    assert.deepEqual(archiveSummaryCore(visibleOnly.body), { period: 'all', dateUncertainMatches: 0, eligibleMatches: 4, knownOutcomeMatches: 3, unknownOutcomeMatches: 1, confirmedOutcomes: { wins: 1, draws: 1, losses: 1 }, winPercent: 100 / 3, metrics: { kd: 'unknown', adr: 'unknown', headshotPercent: 'unknown', rating: 'unknown' }, coverage: 'unknown' });
    const period = await requestHttp(baseUrl, '/api/matches/summary?period=current-month');
    assert.equal(period.status, 200);
    assertNoStore(period);
    assert.equal(period.body.period, 'current-month');
    const yearPeriod = await requestHttp(baseUrl, '/api/matches/summary?period=current-year');
    assert.equal(yearPeriod.status, 200);
    assertNoStore(yearPeriod);
    assert.equal(yearPeriod.body.period, 'current-year');
    const range = await requestHttp(baseUrl, '/api/matches/summary?period=custom&from=2026-12-01&to=2026-12-03');
    assert.equal(range.status, 200);
    assertNoStore(range);
    assert.deepEqual({ period: range.body.period, from: range.body.from, to: range.body.to, eligible: range.body.eligibleMatches, uncertain: range.body.dateUncertainMatches }, { period: 'custom', from: '2026-12-01', to: '2026-12-03', eligible: 2, uncertain: 2 });
    const invalidRange = await requestHttp(baseUrl, '/api/matches/summary?period=custom&from=2026-02-30&to=2026-03-01');
    assert.equal(invalidRange.status, 400);
    assert.deepEqual(invalidRange.body, { error: 'invalid_query' });
    const reversedRange = await requestHttp(baseUrl, '/api/matches/summary?period=custom&from=2026-12-03&to=2026-12-01');
    assert.equal(reversedRange.status, 400);

    fixture.setGrant({ fields: ['result', 'completeness'] });
    const missingStatisticsGrant = await requestHttp(baseUrl, '/api/matches/summary');
    assert.equal(missingStatisticsGrant.status, 403);
    assert.deepEqual(missingStatisticsGrant.body, { error: 'restricted' });
    assertNoStore(missingStatisticsGrant);
    const query = await requestHttp(baseUrl, '/api/matches/summary?scope=all');
    assert.equal(query.status, 403);
    assert.deepEqual(query.body, { error: 'restricted' });
    assertNoStore(query);
    const mutation = await requestHttp(baseUrl, '/api/matches/summary', { method: 'POST', body: '{}' });
    assert.equal(mutation.status, 405);
    assert.deepEqual(mutation.body, { error: 'method_not_allowed' });
    assertNoStore(mutation);
  } finally { await fixture.close(); }
});

test('archive summary rechecks access after reading the canonical snapshot and fails closed on revoke', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const baseUrl = await fixture.start();
  try {
    fixture.revokeAfterRead('summary');
    const response = await requestHttp(baseUrl, '/api/matches/summary');
    assert.equal(response.status, 403);
    assert.deepEqual(response.body, { error: 'restricted' });
    assertNoStore(response);
  } finally { await fixture.close(); }
});

test('Worker archive summary returns chemistry empty only for an authorized empty canonical snapshot', async () => {
  const fixture = createSyntheticMatchesHttpHarness({
    scenario: 'archive',
    matchRepository: new InMemoryMatchReadRepository([], 'empty-canonical-view'),
  });
  const baseUrl = await fixture.start();
  try {
    const allowed = await requestHttp(baseUrl, '/api/matches/summary');
    assert.equal(allowed.status, 200);
    assertMatchesOpenApiResponse('/api/matches/summary', 'GET', allowed.status, allowed.body);
    assert.deepEqual(allowed.body.chemistry, []);
    assertNoStore(allowed);

    fixture.setGrant({ fields: ['result', 'completeness', 'playerStatistics'] });
    const noNameGrant = await requestHttp(baseUrl, '/api/matches/summary');
    assert.equal(noNameGrant.status, 200);
    assert.equal(Object.hasOwn(noNameGrant.body, 'chemistry'), false);
    assertNoStore(noNameGrant);

    fixture.setGrant({ fields: ['result', 'completeness', 'playerStatistics', 'currentMadNickname'] });
    fixture.setPrincipal('guest');
    const guest = await requestHttp(baseUrl, '/api/matches/summary');
    assert.equal(guest.status, 403);
    assert.deepEqual(guest.body, { error: 'restricted' });
    assertNoStore(guest);

    fixture.setPrincipal('member');
    fixture.revokeAfterRead('summary');
    const revoked = await requestHttp(baseUrl, '/api/matches/summary');
    assert.equal(revoked.status, 403);
    assert.deepEqual(revoked.body, { error: 'restricted' });
    assertNoStore(revoked);
  } finally { await fixture.close(); }
});

test('archive summary measurement stays linear and reports private read volume only to local test diagnostics', async t => {
  const count = 128;
  const records = Array.from({ length: count }, (_, index) => ({
    ...syntheticMatch(`match-scale-${String(index).padStart(4, '0')}`, `revision-${index}`, `2026-01-${String(index % 28 + 1).padStart(2, '0')}`),
    outcome: ['win', 'draw', 'loss', 'unknown'][index % 4],
    statisticalScope: 'eligible',
    statistics: index % 4 === 3 ? 'unknown' : 'eligible',
  }));
  const repository = new InMemoryMatchReadRepository(records, 'scale-view-r1');
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive', matchRepository: repository });
  const baseUrl = await fixture.start();
  try {
    const response = await requestHttp(baseUrl, '/api/matches/summary');
    assert.equal(response.status, 200);
    assert.equal(response.body.eligibleMatches, count);
    const metrics = fixture.readMatchReadMetrics();
    assert.equal(metrics.snapshotReads, 2);
    assert.equal(metrics.snapshotRecords, count * 2);
    assert.equal(metrics.cardChecks, count * 2);
    assert.equal(metrics.listChecks, 2);
    assert.ok(metrics.snapshotBytes > count * 1000);
    t.diagnostic(`synthetic records=${count}; canonical snapshot reads=${metrics.snapshotReads}; decoded snapshot rows=${metrics.snapshotRecords}; serialized internal read bytes=${metrics.snapshotBytes}; list Access checks=${metrics.listChecks}; per-match Access checks=${metrics.cardChecks}`);
  } finally { await fixture.close(); }
});

test('archive summary is identical after synthetic SQLite restart and follows replay, correction, conflict and unknown imports', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'mad-archive-summary-'));
  const sqlitePath = join(folder, 'synthetic.sqlite');
  const readSummary = async fixture => {
    const baseUrl = await fixture.start();
    try {
      const summary = await requestHttp(baseUrl, '/api/matches/summary');
      assert.equal(summary.status, 200);
      assertNoStore(summary);
      assertMatchesOpenApiResponse('/api/matches/summary', 'GET', summary.status, summary.body);
      const archive = await requestHttp(baseUrl, '/api/matches?limit=10');
      assert.equal(archive.status, 200);
      assertNoStore(archive);
      const match = archive.body.items[0];
      const profileRef = match?.participants?.find(participant => participant.profileRef)?.profileRef;
      assert.equal(typeof profileRef, 'string');
      const profile = await requestHttp(baseUrl, `/api/matches/profiles/${encodeURIComponent(profileRef)}`);
      assert.equal(profile.status, 200);
      assertNoStore(profile);
      return {
        summary: summary.body,
        archive: archive.body.items.map(item => ({ result: item.result, completeness: item.completeness, map: item.map })),
        profile: { history: profile.body.history, statistics: profile.body.statistics },
      };
    } finally { await fixture.close(); }
  };
  try {
    for (const importCase of ['replay', 'correction', 'conflict']) {
      const freshPath = join(folder, `${importCase}.sqlite`);
      const firstFixture = await createUnifiedImportHttpFixture({ importCase, sqlitePath: freshPath });
      const beforeRestart = await readSummary(firstFixture);
      assert.deepEqual(archiveSummaryCore(beforeRestart.summary), { period: 'all', dateUncertainMatches: 0, eligibleMatches: 1, knownOutcomeMatches: 1, unknownOutcomeMatches: 0, confirmedOutcomes: { wins: 1, draws: 0, losses: 0 }, winPercent: 100, metrics: { kd: 'unknown', adr: 'unknown', headshotPercent: 'unknown', rating: 'unknown' }, coverage: 'unknown' }, importCase);
      const reopenedFixture = await createUnifiedImportHttpFixture({ importCase, sqlitePath: freshPath });
      assert.deepEqual(await readSummary(reopenedFixture), beforeRestart, `${importCase} summary survives reopen`);
    }
    const unknownFixture = await createUnifiedImportHttpFixture({ importCase: 'unknown', sqlitePath });
    const unknown = await readSummary(unknownFixture);
    assert.deepEqual(archiveSummaryCore(unknown.summary), { period: 'all', dateUncertainMatches: 0, eligibleMatches: 1, knownOutcomeMatches: 0, unknownOutcomeMatches: 1, confirmedOutcomes: { wins: 0, draws: 0, losses: 0 }, winPercent: null, metrics: { kd: 'unknown', adr: 'unknown', headshotPercent: 'unknown', rating: 'unknown' }, coverage: 'unknown' });
    assert.equal(unknown.archive[0]?.result, 'unknown');
    assert.equal(unknown.profile.statistics.matches, 0);
    assert.deepEqual(unknown.profile.statistics.winPercent, { status: 'unknown' });
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('synthetic Access → roster → audit composition commits internally and changes the ordinary protected roster read', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'identity-admin' });
  const baseUrl = await fixture.start();
  try {
    const before = await requestHttp(baseUrl, '/api/roster');
    assert.equal(before.status, 200);
    assert.equal(before.body.items.some(item => item.nickname === 'Synthetic Admission Target'), false);
    assertNoStore(before);

    const committed = await fixture.runSyntheticRosterAdmission();
    assert.equal(committed.status, 'committed');
    assert.equal(committed.result.operation, 'memberAdmit');
    const after = await requestHttp(baseUrl, '/api/roster', {
      headers: { 'x-role': 'Guest', 'x-principal-id': 'forged', authorization: 'Bearer forged' },
    });
    assert.equal(after.status, 200, 'the server-owned synthetic principal is independent of client privilege hints');
    assertNoStore(after);
    const admitted = after.body.items.find(item => item.nickname === 'Synthetic Admission Target');
    assert.deepEqual(admitted && Object.keys(admitted).sort(), ['nickname', 'profileRef', 'role']);
    assert.equal(admitted.role, 'Member');
    for (const forbidden of ['person:synthetic', 'principal:synthetic', 'synthetic-audit', 'evidence', 'accessRevision', 'communityRevision']) {
      assert.equal(after.raw.includes(forbidden), false, `roster response leaked ${forbidden}`);
    }

    const audit = fixture.readSyntheticAudit();
    assert.equal(audit.length, 1);
    assert.equal(audit[0].action, 'memberAdmit');
    assert.equal(audit[0].actorRef, 'person:synthetic-president');
    assert.equal(audit[0].targetRef, 'person:synthetic-admit-target');
    assert.equal(audit[0].beforeCommunityRevision, 'community-r1');
    assert.equal(audit[0].afterCommunityRevision, committed.result.communityRevision);
    assert.equal(audit[0].beforeAccessRevision, 'access-r1');
    assert.equal(audit[0].afterAccessRevision, committed.result.accessRevision);
    assert.equal(after.body.projectionContext.length > 0, true);
  } finally { await fixture.close(); }
});

test('map and nameless composition require their own explicit grants in list and card projections', async () => {
  const fixture = createSyntheticMatchesHttpHarness();
  const baseUrl = await fixture.start();
  try {
    fixture.setGrant({ fields: ['result', 'map'] });
    const mapOnlyList = await requestHttp(baseUrl, '/api/matches?limit=1');
    assert.equal(mapOnlyList.status, 200);
    assertMatchesOpenApiResponse('/api/matches', 'GET', mapOnlyList.status, mapOnlyList.body);
    assert.deepEqual(mapOnlyList.body.items[0].map, { status: 'confirmed', name: 'Synthetic Map A' });
    assert.equal(Object.hasOwn(mapOnlyList.body.items[0], 'composition'), false);
    const mapOnlyCard = await requestHttp(baseUrl, `/api/matches/${encodeURIComponent(mapOnlyList.body.items[0].cardRef)}`);
    assert.deepEqual(mapOnlyCard.body, { projectionContext: mapOnlyList.body.projectionContext, revision: 'match-r1', result: 'win', map: { status: 'confirmed', name: 'Synthetic Map A' } });
    assertMatchesOpenApiResponse('/api/matches/{matchRef}', 'GET', mapOnlyCard.status, mapOnlyCard.body);

    fixture.setGrant({ fields: ['composition'] });
    const compositionOnlyList = await requestHttp(baseUrl, '/api/matches?limit=1');
    assert.deepEqual(compositionOnlyList.body.items[0].composition, { status: 'confirmed', sides: [{ participantCount: 5 }, { participantCount: 5 }] });
    assert.equal(Object.hasOwn(compositionOnlyList.body.items[0], 'map'), false);
    const compositionOnlyCard = await requestHttp(baseUrl, `/api/matches/${encodeURIComponent(compositionOnlyList.body.items[0].cardRef)}`);
    assert.deepEqual(compositionOnlyCard.body, { projectionContext: compositionOnlyList.body.projectionContext, revision: 'match-r1', composition: { status: 'confirmed', sides: [{ participantCount: 5 }, { participantCount: 5 }] } });
    assertMatchesOpenApiResponse('/api/matches/{matchRef}', 'GET', compositionOnlyCard.status, compositionOnlyCard.body);
    assert.notEqual(mapOnlyList.body.projectionContext, compositionOnlyList.body.projectionContext);
    for (const response of [mapOnlyList, mapOnlyCard, compositionOnlyList, compositionOnlyCard]) assertNoStore(response);
    for (const raw of [mapOnlyList.raw, mapOnlyCard.raw, compositionOnlyList.raw, compositionOnlyCard.raw]) {
      for (const secret of ['team-private-', 'person-private-', 'evidence-private', 'source-private', 'sha256:', 'diagnostic', 'steam']) assert.equal(raw.includes(secret), false, `projection leaked ${secret}`);
    }
  } finally { await fixture.close(); }
});

test('new match fields are independently omitted when their exact field grant is absent', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const baseUrl = await fixture.start();
  try {
    fixture.setGrant({ fields: ['score'] });
    const scoreOnly = await requestHttp(baseUrl, '/api/matches?limit=1');
    assert.equal(scoreOnly.status, 200);
    const scoreItem = scoreOnly.body.items[0];
    assert.deepEqual(scoreItem.score, { status: 'confirmed', sides: [{ score: 13 }, { score: 9 }], madSide: 0 });
    for (const field of ['matchDate', 'matchFormat', 'teams', 'participants', 'concession']) assert.equal(field in scoreItem, false);

    fixture.setGrant({ fields: ['historicalPlayerNickname'] });
    const nickOnly = await requestHttp(baseUrl, '/api/matches?limit=1');
    const participants = nickOnly.body.items[0].participants;
    assert.equal(participants[0].matchNickname, 'HistoricalNickA');
    for (const field of ['currentMadNickname', 'organizationRole', 'profileRef', 'statistics']) assert.equal(field in participants[0], false);
    assert.equal(participants[2].kind, 'external');
    assert.equal(participants[2].profileRef, undefined);

    fixture.setGrant({ fields: ['currentMadNickname'] });
    const currentOnly = await requestHttp(baseUrl, '/api/matches?limit=1');
    assert.equal(currentOnly.body.items[0].participants[0].currentMadNickname, 'CurrentNickA');
    assert.equal('matchNickname' in currentOnly.body.items[0].participants[0], false);
    assert.equal(currentOnly.body.items[0].participants[2].currentMadNickname, undefined);
  } finally { await fixture.close(); }
});

test('localhost cursor continuation succeeds; malformed and stale cursors return safe explicit errors', async () => {
  const fixture = createSyntheticMatchesHttpHarness();
  const baseUrl = await fixture.start();
  try {
    const first = await requestHttp(baseUrl, '/api/matches?limit=1');
    assert.equal(first.status, 200);
    assertMatchesOpenApiResponse('/api/matches', 'GET', first.status, first.body);
    assertNoStore(first);
    assert.ok(first.body.nextCursor);
    const continuation = await requestHttp(baseUrl, `/api/matches?limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`);
    assert.equal(continuation.status, 200);
    assertMatchesOpenApiResponse('/api/matches', 'GET', continuation.status, continuation.body);
    assert.equal(continuation.body.items.length, 1);
    assert.equal(continuation.body.items[0].result, 'unknown');
    assert.equal(continuation.body.projectionContext, first.body.projectionContext);
    assertNoStore(continuation);

    const malformed = await requestHttp(baseUrl, '/api/matches?limit=1&cursor=unknown-cursor');
    assert.equal(malformed.status, 400);
    assert.deepEqual(malformed.body, { error: 'invalid_cursor' });
    assertMatchesOpenApiResponse('/api/matches', 'GET', malformed.status, malformed.body);
    assertNoStore(malformed);

    fixture.advanceView();
    const stale = await requestHttp(baseUrl, `/api/matches?limit=1&cursor=${encodeURIComponent(first.body.nextCursor)}`);
    assert.equal(stale.status, 409);
    assert.deepEqual(stale.body, { error: 'stale_cursor' });
    assertMatchesOpenApiResponse('/api/matches', 'GET', stale.status, stale.body);
    assertNoStore(stale);
  } finally { await fixture.close(); }
});

test('effective field-grant change rotates opaque projection context while list remains allowed', async () => {
  const fixture = createSyntheticMatchesHttpHarness();
  const baseUrl = await fixture.start();
  try {
    const before = await requestHttp(baseUrl, '/api/matches?limit=1');
    assert.equal(before.status, 200);
    assertMatchesOpenApiResponse('/api/matches', 'GET', before.status, before.body);
    assert.ok(Object.hasOwn(before.body.items[0], 'map'));
    const beforeContext = before.body.projectionContext;
    fixture.setGrant({ fields: ['result', 'completeness'] });
    const after = await requestHttp(baseUrl, `/api/matches?limit=1&cursor=${encodeURIComponent(before.body.nextCursor)}`);
    assert.equal(after.status, 200);
    assertMatchesOpenApiResponse('/api/matches', 'GET', after.status, after.body);
    assert.notEqual(after.body.projectionContext, beforeContext);
    assert.deepEqual(Object.keys(after.body.items[0]).sort(), ['cardRef', 'completeness', 'result', 'revision']);
    assert.equal(after.raw.includes(beforeContext), false);
    assert.equal(after.raw.includes('access-r'), false);
    assertNoStore(before); assertNoStore(after);
  } finally { await fixture.close(); }
});

test('localhost reads fail closed after revocation; hidden and missing cards are identical and uncached', async () => {
  const fixture = createSyntheticMatchesHttpHarness();
  const baseUrl = await fixture.start();
  try {
    fixture.revokeAfterRead('list');
    const revokedList = await requestHttp(baseUrl, '/api/matches?limit=2');
    assert.equal(revokedList.status, 403);
    assert.deepEqual(revokedList.body, { error: 'restricted' });
    assertMatchesOpenApiResponse('/api/matches', 'GET', revokedList.status, revokedList.body);
    assertNoStore(revokedList);

    fixture.setGrant({ active: true, revision: 'access-r3', fields: ['result', 'completeness'] });
    const list = await requestHttp(baseUrl, '/api/matches?limit=1');
    const cardRef = list.body.items[0].cardRef;
    fixture.revokeAfterRead('card');
    const revokedCard = await requestHttp(baseUrl, `/api/matches/${encodeURIComponent(cardRef)}`);
    assert.equal(revokedCard.status, 404);
    assert.deepEqual(revokedCard.body, { error: 'not_found' });
    assertMatchesOpenApiResponse('/api/matches/{matchRef}', 'GET', revokedCard.status, revokedCard.body);
    assertNoStore(revokedCard);

    fixture.setGrant({ active: true, revision: 'access-r5', fields: ['result', 'completeness'] });
    const missingCard = await requestHttp(baseUrl, '/api/matches/not-a-known-reference');
    assert.equal(missingCard.status, revokedCard.status);
    assert.deepEqual(missingCard.body, revokedCard.body);
    assertMatchesOpenApiResponse('/api/matches/{matchRef}', 'GET', missingCard.status, missingCard.body);
    assertNoStore(missingCard);
  } finally { await fixture.close(); }
});

test('backend list failure returns a retryable no-store error distinct from restricted access', async () => {
  const fixture = createSyntheticMatchesHttpHarness();
  const baseUrl = await fixture.start();
  try {
    fixture.failNextRead('list');
    const response = await requestHttp(baseUrl, '/api/matches?limit=1');
    assert.equal(response.status, 500);
    assert.deepEqual(response.body, { error: 'internal_error' });
    assertMatchesOpenApiResponse('/api/matches', 'GET', response.status, response.body);
    assertNoStore(response);
  } finally { await fixture.close(); }
});

test('loopback archive demo exposes multiple cursor pages and varied synthetic outcomes through the match HTTP contract', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const baseUrl = await fixture.start();
  try {
    const pages = [];
    let cursor = null;
    do {
      const query = new URLSearchParams({ limit: '2' });
      if (cursor) query.set('cursor', cursor);
      const response = await requestHttp(baseUrl, `/api/matches?${query}`);
      assert.equal(response.status, 200);
      assertNoStore(response);
      pages.push(response.body);
      cursor = response.body.nextCursor;
    } while (cursor !== null);

    assert.deepEqual(pages.map(page => page.items.length), [2, 2, 2]);
    const items = pages.flatMap(page => page.items);
    assert.equal(new Set(items.map(item => item.cardRef)).size, 6);
    assert.deepEqual(items.map(item => item.result), ['loss', 'win', 'unknown', 'draw', 'win', 'unknown']);
    assert.deepEqual(items.map(item => item.completeness), ['incomplete', 'complete', 'complete', 'complete', 'incomplete', 'incomplete']);
    assert.deepEqual(items[0].matchDate, { status: 'confirmed', precision: 'day', day: '2026-12-02' });
    assert.deepEqual(items[1].matchDate, { status: 'confirmed', precision: 'date-time', instant: '2026-12-01T18:30:00.000Z' });
    assert.equal(items[0].matchFormat, 'CS2');
    assert.deepEqual(items[0].score, { status: 'confirmed', sides: [{ score: 13 }, { score: 9 }], madSide: 0 });
    assert.deepEqual(items[0].teams, { status: 'confirmed', sides: [{ name: 'Synthetic MAD' }, { name: 'Synthetic Opponents' }] });
    assert.deepEqual(items[5].result, 'unknown');
    assert.deepEqual(items[5].score, { status: 'unknown' });
    assert.equal(items[5].concession, 'confirmed');
    assert.deepEqual(items[3].matchDate, { status: 'confirmed', precision: 'month', month: '2026-12' });
    assert.deepEqual(items[2].map, { status: 'confirmed', name: 'Synthetic Map D' });
    assert.deepEqual(items[4].map, { status: 'unknown' });
    assert.equal(items[0].participants[0].kind, 'member');
    assert.equal(items[0].participants[0].profileRef.startsWith('participant-'), true);
    assert.equal(items[0].participants[2].kind, 'external');
    assert.equal(items[0].participants[2].profileRef, undefined);
    assert.equal(items[0].participants[2].currentMadNickname, undefined);
    assert.equal(items[0].participants[2].statistics.kills, 4);
    const card = await requestHttp(baseUrl, `/api/matches/${encodeURIComponent(items[0].cardRef)}`);
    assert.equal(card.status, 200);
    assertNoStore(card);
    assert.deepEqual(card.body.map, { status: 'confirmed', name: 'Synthetic Map B' });
    assert.deepEqual(card.body.composition, { status: 'confirmed', sides: [{ participantCount: 5 }, { participantCount: 5 }] });
    const safeJson = JSON.stringify({ items, card: card.body });
    for (const privateValue of ['canonical-match-private', 'person-private', 'team-private', 'evidence-private', 'payloadDigest', 'method']) assert.equal(safeJson.includes(privateValue), false, `HTTP projection leaked ${privateValue}`);
  } finally { await fixture.close(); }
});

test('synthetic roster is independent of match history, keeps no-match active members and hides former members', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const baseUrl = await fixture.start();
  try {
    const response = await requestHttp(baseUrl, '/api/roster', { headers: { 'x-role': 'Guest', 'x-principal-id': 'spoofed' } });
    assert.equal(response.status, 200);
    assertNoStore(response);
    assertMatchesOpenApiResponse('/api/roster', 'GET', response.status, response.body);
    assert.match(response.body.projectionContext, /^[0-9a-f-]{36}$/);
    assert.equal(response.body.items.length, 3);
    assert.deepEqual(response.body.items.map(row => row.nickname), ['CurrentNickA', 'CurrentNickB', 'NoMatchMember']);
    assert.ok(response.body.items.every(row => typeof row.profileRef === 'string'));
    assert.equal(response.raw.includes('person-private'), false);
    assert.equal(response.raw.includes('FormerMember'), false);
    assert.equal(response.raw.includes('Steam'), false);

    const secondMatchedProfile = await requestHttp(baseUrl, `/api/roster/profiles/${encodeURIComponent(response.body.items[1].profileRef)}?period=all`);
    assert.equal(secondMatchedProfile.status, 200);
    assertNoStore(secondMatchedProfile);
    assert.equal(secondMatchedProfile.body.nickname, 'CurrentNickB');
    assert.ok(secondMatchedProfile.body.statistics.matches > 0, 'second explicitly selectable synthetic member has server-aggregated confirmed history');
    assert.equal(secondMatchedProfile.raw.includes('person-private'), false);

    const noMatchRef = response.body.items[2].profileRef;
    const noMatch = await requestHttp(baseUrl, `/api/roster/profiles/${encodeURIComponent(noMatchRef)}?period=all`);
    assert.equal(noMatch.status, 200, 'active member profile is valid without match or Steam history');
    assertNoStore(noMatch);
    assertMatchesOpenApiResponse('/api/roster/profiles/{profileRef}', 'GET', noMatch.status, noMatch.body);
    assert.equal(noMatch.body.nickname, 'NoMatchMember');
    assert.equal(Object.hasOwn(noMatch.body, 'statistics'), false, 'no match history must not become synthetic zero stats');
    assert.equal(noMatch.raw.includes('person-private'), false);
    assert.equal(noMatch.raw.includes('evidence'), false);

    const matchedProfile = await requestHttp(baseUrl, `/api/roster/profiles/${encodeURIComponent(response.body.items[0].profileRef)}?period=all`);
    assert.equal(matchedProfile.status, 200);
    assertNoStore(matchedProfile);
    assertMatchesOpenApiResponse('/api/roster/profiles/{profileRef}', 'GET', matchedProfile.status, matchedProfile.body);
    assert.equal(matchedProfile.body.nickname, 'CurrentNickA');
    assert.ok(matchedProfile.body.statistics.matches > 0, 'existing match profile aggregator supplies confirmed data');
    assert.equal(matchedProfile.raw.includes('person-private'), false);
    assert.equal(matchedProfile.raw.includes('access-r'), false);

    fixture.setGrant({ active: true, revision: 'access-roster-minimal', fields: ['memberProfile'] });
    const minimized = await requestHttp(baseUrl, '/api/roster');
    assert.equal(minimized.status, 200);
    assert.ok(minimized.body.items.every(row => !Object.hasOwn(row, 'nickname') && !Object.hasOwn(row, 'role')), 'ungranted roster fields are omitted');
    const minimizedProfile = await requestHttp(baseUrl, `/api/roster/profiles/${encodeURIComponent(minimized.body.items[1].profileRef)}?period=all`);
    assert.equal(minimizedProfile.status, 200);
    assert.deepEqual(Object.keys(minimizedProfile.body).sort(), ['projectionContext']);

    const formerRef = await fixture.rosterProfileReference('person-private-former');
    const former = await requestHttp(baseUrl, `/api/roster/profiles/${encodeURIComponent(formerRef)}?period=all`);
    const absent = await requestHttp(baseUrl, '/api/roster/profiles/not-a-roster-profile?period=all');
    assert.equal(former.status, 404);
    assert.deepEqual(former.body, { error: 'not_found' });
    assert.deepEqual(absent.body, former.body, 'former and absent roster profiles are indistinguishable');
    assertNoStore(former);
    assertNoStore(absent);
    assertMatchesOpenApiResponse('/api/roster/profiles/{profileRef}', 'GET', former.status, former.body);
  } finally { await fixture.close(); }
});

test('explicit active-roster comparison reads the same authorized aggregate and fails closed when profile statistics are omitted', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const baseUrl = await fixture.start();
  try {
    const roster = await requestHttp(baseUrl, '/api/roster');
    assert.equal(roster.status, 200);
    assertNoStore(roster);
    const selected = roster.body.items.slice(0, 2);
    assert.deepEqual(selected.map(row => row.nickname), ['CurrentNickA', 'CurrentNickB']);
    const query = 'period=custom&from=2026-12-01&to=2027-01-01';
    const [first, second] = await Promise.all(selected.map(row => requestHttp(baseUrl, `/api/roster/profiles/${encodeURIComponent(row.profileRef)}?${query}`)));
    for (const response of [first, second]) {
      assert.equal(response.status, 200);
      assertNoStore(response);
      assert.ok(response.body.statistics.matches > 0, 'each selected profile uses the server aggregate over the same range');
      assert.equal(response.raw.includes('person-private'), false);
      assert.equal(response.raw.includes('evidence-private'), false);
    }
    assert.ok(first.body.projectionContext && second.body.projectionContext, 'each profile response has an opaque request projection context');
    assert.equal(first.body.statistics.completeness, 'incomplete');
    const matchProfile = await requestHttp(baseUrl, `/api/matches/profiles/${encodeURIComponent(selected[0].profileRef)}?${query}`);
    assert.equal(matchProfile.status, 200);
    assertNoStore(matchProfile);
    assert.deepEqual(first.body.statistics, matchProfile.body.statistics, 'roster and match-card profile surfaces return the same authorized aggregate');

    fixture.setGrant({ active: true, revision: 'access-analytics-no-stats', fields: ['memberProfile', 'profileNickname', 'profileRole', 'matchHistory'] });
    const withoutStatistics = await requestHttp(baseUrl, `/api/roster/profiles/${encodeURIComponent(selected[0].profileRef)}?${query}`);
    assert.equal(withoutStatistics.status, 200);
    assertNoStore(withoutStatistics);
    assert.equal(Object.hasOwn(withoutStatistics.body, 'statistics'), false, 'a missing statistics grant is not represented as zeroes');
  } finally { await fixture.close(); }
});

test('roster/profile reads fail closed on direct denial and grant revocation during the read', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const baseUrl = await fixture.start();
  try {
    const list = await requestHttp(baseUrl, '/api/roster');
    const profileRef = list.body.items[0].profileRef;
    fixture.setPrincipal('guest');
    const deniedList = await requestHttp(baseUrl, '/api/roster');
    const deniedProfile = await requestHttp(baseUrl, `/api/roster/profiles/${encodeURIComponent(profileRef)}?period=all`);
    assert.equal(deniedList.status, 403); assert.deepEqual(deniedList.body, { error: 'restricted' }); assertNoStore(deniedList);
    assert.equal(deniedProfile.status, 404); assert.deepEqual(deniedProfile.body, { error: 'not_found' }); assertNoStore(deniedProfile);
    assertMatchesOpenApiResponse('/api/roster', 'GET', deniedList.status, deniedList.body);
    assertMatchesOpenApiResponse('/api/roster/profiles/{profileRef}', 'GET', deniedProfile.status, deniedProfile.body);

    fixture.setPrincipal('member');
    fixture.setGrant({ active: true, revision: 'access-r3', fields: ['memberProfile', 'currentMadNickname', 'profileNickname', 'profileRole', 'profileStatistics', 'matchHistory'] });
    fixture.revokeAfterRead('roster');
    const revokedList = await requestHttp(baseUrl, '/api/roster');
    assert.equal(revokedList.status, 403); assert.deepEqual(revokedList.body, { error: 'restricted' }); assertNoStore(revokedList);
    assertMatchesOpenApiResponse('/api/roster', 'GET', revokedList.status, revokedList.body);

    fixture.setGrant({ active: true, revision: 'access-r5', fields: ['memberProfile', 'currentMadNickname', 'profileNickname', 'profileRole', 'profileStatistics', 'matchHistory'] });
    fixture.revokeAfterRead('roster-profile');
    const revokedProfile = await requestHttp(baseUrl, `/api/roster/profiles/${encodeURIComponent(profileRef)}?period=all`);
    assert.equal(revokedProfile.status, 404); assert.deepEqual(revokedProfile.body, { error: 'not_found' }); assertNoStore(revokedProfile);
    assertMatchesOpenApiResponse('/api/roster/profiles/{profileRef}', 'GET', revokedProfile.status, revokedProfile.body);
    const missingProfile = await requestHttp(baseUrl, '/api/roster/profiles/not-a-reference?period=all');
    assert.deepEqual(missingProfile.body, revokedProfile.body, 'hidden and missing roster profiles are equivalent');
  } finally { await fixture.close(); }
});

test('roster list performs its final Access check after the last directory read completes', async () => {
  const events = [];
  let allowed = true;
  let directoryReads = 0;
  const member = { personId: 'synthetic-person', revision: 'member-r1', identityStatus: 'confirmed', membershipStatus: 'active', nickname: { status: 'confirmed', value: 'SyntheticMember' }, role: { status: 'unknown' } };
  const fields = ['memberProfile', 'currentMadNickname'];
  const app = new RosterReadApplication({
    async authorizeRoster() {
      events.push(`authorize:${allowed}`);
      return allowed ? { allowed: true, accessRevision: 'access-r1', fields } : { allowed: false, accessRevision: 'access-r2' };
    },
    async authorizeProfile() { return { allowed: false, accessRevision: 'access-r1' }; },
  }, {
    async listMembers() {
      directoryReads += 1;
      events.push(`directory:${directoryReads}`);
      if (directoryReads === 2) allowed = false;
      return { revision: 'roster-r1', items: [member] };
    },
    async getMember() { return member; },
    async profileReferenceFor() { events.push('profile-reference'); return 'opaque-synthetic-profile'; },
    async resolveProfileReference() { return null; },
  }, { async profile() { return { status: 'not-found' }; } });

  const result = await app.list({ principalId: 'synthetic-member', sessionId: 'synthetic-session' });
  assert.deepEqual(result, { status: 'restricted' });
  assert.deepEqual(events, ['authorize:true', 'directory:1', 'profile-reference', 'authorize:true', 'directory:2', 'authorize:false']);
});

test('roster profile performs final Access check after the last membership read completes', async () => {
  const events = [];
  let allowed = true;
  let memberReads = 0;
  const fields = ['memberProfile', 'profileNickname'];
  const app = new RosterReadApplication({
    async authorizeRoster() { return { allowed: false, accessRevision: 'access-r1' }; },
    async authorizeProfile() {
      events.push(`authorize:${allowed}`);
      return allowed ? { allowed: true, accessRevision: 'access-r1', fields } : { allowed: false, accessRevision: 'access-r2' };
    },
  }, {
    async listMembers() { return { revision: 'roster-r1', items: [] }; },
    async getMember() {
      memberReads += 1;
      events.push(`member-read:${memberReads}`);
      const member = { personId: 'synthetic-person', revision: 'member-r1', identityStatus: 'confirmed', membershipStatus: 'active', nickname: { status: 'confirmed', value: 'SyntheticMember' }, role: { status: 'unknown' } };
      if (memberReads === 2) allowed = false;
      return member;
    },
    async profileReferenceFor() { return 'opaque-synthetic-profile'; },
    async resolveProfileReference() { events.push('resolve-reference'); return 'synthetic-person'; },
  }, {
    async profile() { events.push('aggregate-read'); return { status: 'found', fields: { nickname: 'SyntheticMember' } }; },
  });

  const result = await app.profile({ principalId: 'synthetic-member', sessionId: 'synthetic-session' }, 'opaque-synthetic-profile', { period: 'all' });
  assert.deepEqual(result, { status: 'not-found' });
  assert.deepEqual(events, ['resolve-reference', 'authorize:true', 'member-read:1', 'aggregate-read', 'member-read:2', 'authorize:false']);
});

test('opaque member profile reads reauthorize contributing matches and aggregate only granted synthetic fields', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const baseUrl = await fixture.start();
  try {
    const list = await requestHttp(baseUrl, '/api/matches?limit=2');
    const profileRef = list.body.items[0].participants[0].profileRef;
    const profile = await requestHttp(baseUrl, `/api/matches/profiles/${encodeURIComponent(profileRef)}?period=all`);
    assert.equal(profile.status, 200);
    assertMatchesOpenApiResponse('/api/matches/profiles/{profileRef}', 'GET', profile.status, profile.body);
    assertNoStore(profile);
    assert.equal(profile.body.nickname, 'CurrentNickA');
    assert.equal(profile.body.history.length, 5);
    assert.equal(profile.body.membershipHistory.length, 2);
    assert.deepEqual(profile.body.membershipHistory[0], { from: { status: 'confirmed', precision: 'day', day: '2022-01-01' }, to: { status: 'confirmed', precision: 'day', day: '2023-03-15' } });
    assert.deepEqual([profile.body.statistics.matches, profile.body.statistics.wins, profile.body.statistics.draws, profile.body.statistics.losses], [4, 2, 1, 1]);
    assert.deepEqual(profile.body.statistics.winPercent, { status: 'confirmed', numerator: 2, denominator: 4, coverage: 'incomplete' });
    assert.deepEqual(profile.body.statistics.wrapped, {
      eligibleMatches: 5, knownOutcomeMatches: 4, unknownOutcomeMatches: 1,
      confirmedOutcomes: { wins: 2, draws: 1, losses: 1 }, winPercent: 50, coverage: 'unknown',
    });
    assert.equal(profile.body.statistics.plusMinus, 20);
    assert.equal(profile.body.statistics.plusMinusCoverage, 'incomplete');
    assert.equal(profile.raw.includes('person-private-a'), false);
    for (const secret of ['evidence-private', 'membership-proof-private', 'team-private', 'source-private', 'sha256:', 'method', 'diagnostic']) assert.equal(profile.raw.includes(secret), false);

    const custom = await requestHttp(baseUrl, `/api/matches/profiles/${encodeURIComponent(profileRef)}?period=custom&from=2026-12-01&to=2027-01-01`);
    assert.equal(custom.status, 200);
    assert.equal(custom.body.history.length, 4);
    assert.equal(custom.body.statistics.matches, 3);
    assert.equal(custom.body.statistics.plusMinus, 15);
    assert.equal(custom.body.statistics.plusMinusCoverage, 'incomplete');
    assertMatchesOpenApiResponse('/api/matches/profiles/{profileRef}', 'GET', custom.status, custom.body);

    const emptyPeriod = await requestHttp(baseUrl, `/api/matches/profiles/${encodeURIComponent(profileRef)}?period=custom&from=2030-01-01&to=2030-02-01`);
    assert.equal(emptyPeriod.status, 200);
    assert.deepEqual(emptyPeriod.body.history, []);
    assert.equal(Object.hasOwn(emptyPeriod.body, 'statistics'), false);
    assert.equal(emptyPeriod.body.nickname, 'CurrentNickA');
    assertNoStore(emptyPeriod);
    assertMatchesOpenApiResponse('/api/matches/profiles/{profileRef}', 'GET', emptyPeriod.status, emptyPeriod.body);

    const currentMonth = await requestHttp(baseUrl, `/api/matches/profiles/${encodeURIComponent(profileRef)}?period=current-month`);
    assert.equal(currentMonth.status, 200);
    const currentKyivParts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit' })
      .formatToParts(new Date());
    const currentKyivYear = currentKyivParts.find(part => part.type === 'year')?.value;
    const currentKyivMonth = currentKyivParts.find(part => part.type === 'month')?.value;
    const fixtureIsCurrentMonth = currentKyivYear === '2026' && currentKyivMonth === '12';
    assert.equal(currentMonth.body.history.length, fixtureIsCurrentMonth ? 4 : 0);
    assert.equal(currentMonth.body.statistics?.matches ?? 0, fixtureIsCurrentMonth ? 3 : 0);
    const currentYear = await requestHttp(baseUrl, `/api/matches/profiles/${encodeURIComponent(profileRef)}?period=current-year`);
    assert.equal(currentYear.status, 200);
    const fixtureIsCurrentYear = currentKyivYear === '2026';
    assert.equal(currentYear.body.history.length, fixtureIsCurrentYear ? 5 : 0);
    assert.equal(currentYear.body.statistics?.matches ?? 0, fixtureIsCurrentYear ? 4 : 0);

    fixture.failNextRead('profile');
    const failed = await requestHttp(baseUrl, `/api/matches/profiles/${encodeURIComponent(profileRef)}`);
    assert.equal(failed.status, 500); assert.deepEqual(failed.body, { error: 'internal_error' }); assertNoStore(failed);
    fixture.revokeAfterRead('profile');
    const revokedDuringRead = await requestHttp(baseUrl, `/api/matches/profiles/${encodeURIComponent(profileRef)}`);
    assert.equal(revokedDuringRead.status, 404); assert.deepEqual(revokedDuringRead.body, { error: 'not_found' }); assertNoStore(revokedDuringRead);

    fixture.setGrant({ active: true, revision: 'access-r2', fields: ['memberProfile', 'profileStatistics'] });
    const statsOnly = await requestHttp(baseUrl, `/api/matches/profiles/${encodeURIComponent(profileRef)}`);
    assert.equal(statsOnly.status, 200);
    assert.equal(Object.hasOwn(statsOnly.body, 'statistics'), true);
    assert.equal(Object.hasOwn(statsOnly.body.statistics, 'wrapped'), false, 'profileStatistics without a separate result grant does not expose Wrapped outcome facts');
    for (const field of ['nickname', 'role', 'avatar', 'history', 'membershipHistory']) assert.equal(Object.hasOwn(statsOnly.body, field), false);
    assertMatchesOpenApiResponse('/api/matches/profiles/{profileRef}', 'GET', statsOnly.status, statsOnly.body);

    fixture.setGrant({ fields: ['memberProfile', 'matchHistory'] });
    const historyWithoutFields = await requestHttp(baseUrl, `/api/matches/profiles/${encodeURIComponent(profileRef)}`);
    assert.equal(historyWithoutFields.status, 200);
    assert.equal(Object.hasOwn(historyWithoutFields.body, 'history'), false);
    assertMatchesOpenApiResponse('/api/matches/profiles/{profileRef}', 'GET', historyWithoutFields.status, historyWithoutFields.body);

    fixture.setPrincipal('guest');
    const revoked = await requestHttp(baseUrl, `/api/matches/profiles/${encodeURIComponent(profileRef)}`);
    const absent = await requestHttp(baseUrl, '/api/matches/profiles/participant-not-known');
    assert.equal(revoked.status, 404); assert.deepEqual(revoked.body, { error: 'not_found' });
    assert.deepEqual(absent.body, revoked.body); assertNoStore(revoked); assertNoStore(absent);
    const invalid = await requestHttp(baseUrl, `/api/matches/profiles/${encodeURIComponent(profileRef)}?period=custom&from=2026-12-31&to=2026-12-01`);
    assert.equal(invalid.status, 400); assert.deepEqual(invalid.body, { error: 'invalid_query' }); assertNoStore(invalid);
    const ignoredRange = await requestHttp(baseUrl, `/api/matches/profiles/${encodeURIComponent(profileRef)}?period=all&from=2026-12-01`);
    assert.equal(ignoredRange.status, 400); assert.deepEqual(ignoredRange.body, { error: 'invalid_query' }); assertNoStore(ignoredRange);
  } finally { await fixture.close(); }
});

test('profile HTTP reads the accepted canonical correction once and keeps it after changed-revision redelivery', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const baseUrl = await fixture.start();
  try {
    const list = await requestHttp(baseUrl, '/api/matches?limit=2');
    const profileRef = list.body.items[0].participants[0].profileRef;
    const path = `/api/matches/profiles/${encodeURIComponent(profileRef)}?period=all`;
    const original = await requestHttp(baseUrl, path);
    assert.equal(original.status, 200);
    assert.equal(original.body.statistics.kills, 40);
    assert.equal(original.body.statistics.deaths, 20);
    assert.equal(original.body.statistics.plusMinus, 20);

    assert.equal(fixture.acceptSyntheticCorrection({
      matchId: 'canonical-match-private-a', expectedRevision: 'match-r1', revision: 'match-correction-r2',
      personId: 'person-private-a', statistics: { kills: 12, deaths: 4, assists: 4, damage: 1000, roundsPlayed: 20, headshotKills: 4 },
    }), true);
    const corrected = await requestHttp(baseUrl, path);
    assert.equal(corrected.status, 200);
    assert.equal(corrected.body.statistics.kills, 42);
    assert.equal(corrected.body.statistics.deaths, 19);
    assert.equal(corrected.body.statistics.plusMinus, 23);

    assert.equal(fixture.redeliverSyntheticCanonicalRevision({ matchId: 'canonical-match-private-a', expectedRevision: 'match-correction-r2', revision: 'match-correction-redelivery-r3' }), true);
    const replayed = await requestHttp(baseUrl, path);
    assert.equal(replayed.status, 200);
    assert.equal(replayed.body.statistics.matches, corrected.body.statistics.matches);
    assert.equal(replayed.body.statistics.kills, corrected.body.statistics.kills);
    assert.equal(replayed.body.statistics.deaths, corrected.body.statistics.deaths);
    assert.equal(replayed.body.statistics.plusMinus, corrected.body.statistics.plusMinus);
    assert.equal(fixture.acceptSyntheticCorrection({
      matchId: 'canonical-match-private-a', expectedRevision: 'match-r1', revision: 'stale-old-revision',
      personId: 'person-private-a', statistics: { kills: 1, deaths: 1, assists: 0 },
    }), false);
    const preserved = await requestHttp(baseUrl, path);
    assert.deepEqual(preserved.body.statistics, replayed.body.statistics);
    for (const response of [original, corrected, replayed, preserved]) assertNoStore(response);
  } finally { await fixture.close(); }
});
