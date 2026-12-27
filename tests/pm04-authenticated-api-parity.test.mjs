import assert from 'node:assert/strict';
import test from 'node:test';
import { createSyntheticMatchesHttpHarness, requestHttp } from './support/matches-http-harness.mjs';

test('PM-04 authenticated scope, coverage, and profile projection parity', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const base = await fixture.start();
  try {
    const profileRef = await fixture.rosterProfileReference('person-private-a');
    const historyRecord = fixture.records[0];
    historyRecord.participants[0].statistics = {
      ...historyRecord.participants[0].statistics,
      adr: 88.5,
      hsPercent: 40,
      kastPercent: 75,
      sAccPercent: 99,
      metricProvenance: {
        adr: { kind: 'source-reported-rounded', confidence: 'confirmed', method: 'preview-adr-v1', evidenceRef: 'private-evidence' },
        sAcc: { kind: 'computed', confidence: 'unverified', method: 'private-method', sourceRecordId: 'private-source' },
      },
    };

    for (const scope of ['all', 'historical', 'strict']) {
      for (const path of [
        `/api/matches/summary?scope=${scope}`,
        `/api/matches/profiles/${encodeURIComponent(profileRef)}?scope=${scope}`,
        `/api/roster/profiles/${encodeURIComponent(profileRef)}?scope=${scope}`,
      ]) {
        const response = await requestHttp(base, path);
        assert.equal(response.status, 200, path);
      }
    }
    for (const path of [
      '/api/matches/summary?scope=unknown',
      `/api/matches/profiles/${encodeURIComponent(profileRef)}?scope=unknown`,
      `/api/roster/profiles/${encodeURIComponent(profileRef)}?scope=unknown`,
    ]) {
      const response = await requestHttp(base, path);
      assert.equal(response.status, 400, path);
      assert.deepEqual(response.body, { error: 'invalid_query' });
    }

    const coverage = await requestHttp(base, '/api/matches/coverage');
    assert.equal(coverage.status, 200);
    assert.deepEqual(coverage.body, {
      canonicalMatches: 6,
      canonicalIncompleteMatches: 3,
      quarantinedMatches: null,
      eligibleMatches: 5,
      unknownScopeMatches: 0,
      coverage: 'unknown',
    });
    fixture.setPrincipal('guest');
    const deniedCoverage = await requestHttp(base, '/api/matches/coverage');
    assert.equal(deniedCoverage.status, 403);
    assert.deepEqual(deniedCoverage.body, { error: 'restricted' });
  } finally {
    await fixture.close();
  }
});

test('PM-04 archive coverage counts only authorized cards and hides archive-wide counts for partial access', async () => {
  const denied = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const deniedBase = await denied.start();
  try {
    for (const record of denied.records) denied.setMatchVisible(record.matchId, false);
    const response = await requestHttp(deniedBase, '/api/matches/coverage');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, {
      canonicalMatches: 0,
      canonicalIncompleteMatches: 0,
      eligibleMatches: 0,
      unknownScopeMatches: 0,
      quarantinedMatches: null,
      coverage: 'unknown',
    });
  } finally {
    await denied.close();
  }

  const partial = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const partialBase = await partial.start();
  try {
    for (const record of partial.records.slice(1)) partial.setMatchVisible(record.matchId, false);
    const response = await requestHttp(partialBase, '/api/matches/coverage');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, {
      canonicalMatches: 1,
      canonicalIncompleteMatches: 0,
      eligibleMatches: 1,
      unknownScopeMatches: 0,
      quarantinedMatches: null,
      coverage: 'unknown',
    });
  } finally {
    await partial.close();
  }
});

test('PM-04 profile history exposes opaque card references and sanitized enriched metrics only', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const base = await fixture.start();
  try {
    const profileRef = await fixture.rosterProfileReference('person-private-a');
    const historyRecord = fixture.records[0];
    historyRecord.participants[0].statistics = {
      ...historyRecord.participants[0].statistics,
      adr: 88.5,
      hsPercent: 40,
      kastPercent: 75,
      sAccPercent: 99,
      metricProvenance: {
        adr: { kind: 'source-reported-rounded', confidence: 'confirmed', method: 'preview-adr-v1', evidenceRef: 'private-evidence' },
        sAcc: { kind: 'computed', confidence: 'unverified', method: 'private-method', sourceRecordId: 'private-source' },
      },
    };
    const response = await requestHttp(base, `/api/matches/profiles/${encodeURIComponent(profileRef)}?scope=all`);
    assert.equal(response.status, 200);
    const history = response.body.history;
    assert.ok(history.length > 0);
    const row = history.find(item => item.adr === 88.5);
    assert.ok(row);
    assert.equal(typeof row.cardRef, 'string');
    assert.ok(row.cardRef.length > 0);
    assert.equal(row.cardRef.includes('canonical-match-private'), false);
    assert.equal(row.hsPercent, 40);
    assert.equal(row.kastPercent, 75);
    assert.equal(Object.hasOwn(row, 'sAccPercent'), false);
    assert.equal(row.metricProvenance.adr.method, 'preview-adr-v1');
    assert.equal(JSON.stringify(row).includes('private-evidence'), false);
    assert.equal(JSON.stringify(row).includes('private-source'), false);
    assert.ok(response.body.statistics.sampleCoverage);
    assert.equal(response.body.statistics.sampleCoverage.totalMatches, response.body.statistics.matches);
    assert.equal(response.body.statistics.sampleCoverage.totalMatches, 4);
  } finally {
    await fixture.close();
  }
});

test('PM-04 all and historical profile scopes retain confirmed-member matches with unknown statistical scope', async () => {
  const fixture = createSyntheticMatchesHttpHarness({ scenario: 'archive' });
  const base = await fixture.start();
  try {
    const profileRef = await fixture.rosterProfileReference('person-private-a');
    const record = fixture.records[0];
    record.statisticalScope = 'unknown';
    record.historicalEligibility = 'eligible';
    record.participants[0].statistics = { ...record.participants[0].statistics, kills: 999, deaths: 5 };
    const cardRef = await fixture.repository.referenceFor(record.matchId);

    const readFull = async scope => {
      const response = await requestHttp(base, `/api/matches/profiles/${encodeURIComponent(profileRef)}?scope=${scope}`);
      assert.equal(response.status, 200);
      return response.body;
    };
    const allBody = await readFull('all');
    assert.ok(allBody.history.some(item => item.cardRef === cardRef));
    assert.equal(allBody.statistics.sampleCoverage.totalMatches, allBody.statistics.matches);
    assert.ok(allBody.statistics.sampleCoverage.kdPairedKills < 999);
    assert.ok((await readFull('historical')).history.some(item => item.cardRef === cardRef));
    const strict = (await readFull('strict')).history;
    assert.equal(strict.some(item => item.cardRef === cardRef), false);
  } finally {
    await fixture.close();
  }
});
