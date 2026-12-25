import assert from 'node:assert/strict';
import test from 'node:test';
import { projectPlayerStats } from '../apps/api/src/preview-worker.ts';

test('public match-card serialization redacts private provenance locators while preserving all 16 metric values and safe labels', () => {
  const controlFixtures = [
    { kills: 21, deaths: 11, assists: 5, adr: 95.4, hsPercent: 52.4, kastPercent: 82.4, rating: 1.38 },
    { kills: 18, deaths: 12, assists: 4, adr: 88.1, hsPercent: 44.4, kastPercent: 76.5, rating: 1.21 },
    { kills: 14, deaths: 13, assists: 6, adr: 74.2, hsPercent: 35.7, kastPercent: 70.6, rating: 1.05 },
    { kills: 11, deaths: 10, assists: 7, adr: 69.8, hsPercent: 45.5, kastPercent: 76.5, rating: 0.99 },
  ];

  const projectedValues = [];
  for (const [idx, fx] of controlFixtures.entries()) {
    const canonicalStats = {
      kills: fx.kills,
      deaths: fx.deaths,
      assists: fx.assists,
      damage: null,
      roundsPlayed: null,
      headshotKills: null,
      kast: { status: 'unknown' },
      rating: { value: fx.rating, version: '2.1' },
      accuracy: { status: 'unknown' },
      adr: fx.adr,
      hsPercent: fx.hsPercent,
      kastPercent: fx.kastPercent,
      metricProvenance: {
        adr: {
          source: 'private-archive/sample-source/normalized.json',
          provider: 'sample-provider',
          sourceRecordId: `sample-record:${idx + 1}`,
          evidenceRef: `private-archive/evidence/row-${idx + 1}.json`,
          rawValue: fx.adr,
          kind: 'source-reported-rounded',
          sourceReported: true,
          method: 'provider-reported',
          precision: '1dp',
          confidence: 'confirmed',
          alternateObservations: [{ provider: 'alt-provider', rawValue: fx.adr + 0.1, evidenceRef: 'private-alt/path.json' }],
        },
        hsPercent: {
          source: 'private-archive/sample-source/normalized.json',
          provider: 'sample-provider',
          sourceRecordId: `sample-record:${idx + 1}`,
          evidenceRef: `private-archive/evidence/hs-${idx + 1}.json`,
          kind: 'source-reported-rounded',
          sourceReported: true,
          confidence: 'confirmed',
        },
        kast: {
          source: 'private-archive/sample-source/normalized.json',
          provider: 'sample-provider',
          evidenceRef: `private-archive/evidence/kast-${idx + 1}.json`,
          kind: 'computed',
          sourceReported: false,
          method: 'private/internal/path.json',
          confidence: 'confirmed',
          competingObservations: [{ kind: 'unknown', evidenceRef: 'private-competing/path.json' }],
        },
        rating: {
          source: 'private-archive/sample-source/normalized.json',
          provider: 'sample-provider',
          sourceRecordId: `sample-record:${idx + 1}`,
          evidenceRef: `private-archive/evidence/rating-${idx + 1}.json`,
          kind: 'source-reported-rounded',
          sourceReported: true,
          version: '2.1',
          confidence: 'confirmed',
        },
      },
    };

    const result = projectPlayerStats(canonicalStats);
    projectedValues.push(result.adr, result.hsPercent, result.kastPercent, result.rating.status === 'confirmed' ? result.rating.value : null);

    // Exact metric values and unknown fields preserved.
    assert.equal(result.adr, fx.adr);
    assert.equal(result.hsPercent, fx.hsPercent);
    assert.equal(result.kastPercent, fx.kastPercent);
    assert.deepEqual(result.rating, { status: 'confirmed', value: fx.rating, version: '2.1', coverage: 'incomplete' });
    assert.deepEqual(result.kast, { status: 'unknown' });
    assert.deepEqual(result.accuracy, { status: 'unknown' });

    // Safe provenance labels preserved.
    assert.deepEqual(result.metricProvenance.adr, {
      kind: 'source-reported-rounded',
      provider: 'sample-provider',
      sourceReported: true,
      method: 'provider-reported',
      precision: '1dp',
      confidence: 'confirmed',
    });
    assert.deepEqual(result.metricProvenance.rating, {
      kind: 'source-reported-rounded',
      provider: 'sample-provider',
      sourceReported: true,
      version: '2.1',
      confidence: 'confirmed',
    });
    // Path-like method label dropped while preserving origin kind/sourceReported/confidence.
    assert.deepEqual(result.metricProvenance.kast, {
      kind: 'computed',
      provider: 'sample-provider',
      sourceReported: false,
      confidence: 'confirmed',
    });

    // Private source/evidence/record locators completely absent from guest/public JSON.
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes('evidenceRef'), false);
    assert.equal(serialized.includes('sourceRecordId'), false);
    assert.equal(serialized.includes('private-archive'), false);
    assert.equal(serialized.includes('sample-record:'), false);
    assert.equal(serialized.includes('alternateObservations'), false);
    assert.equal(serialized.includes('competingObservations'), false);
    assert.equal(serialized.includes('rawValue'), false);
    assert.equal(serialized.includes('.json'), false);

    // Canonical input object remains unmutated for authenticated provenance.
    assert.equal(canonicalStats.metricProvenance.adr.evidenceRef, `private-archive/evidence/row-${idx + 1}.json`);
    assert.equal(canonicalStats.metricProvenance.adr.sourceRecordId, `sample-record:${idx + 1}`);
  }

  assert.equal(projectedValues.length, 16);
  assert.equal(projectedValues.every(v => typeof v === 'number' && Number.isFinite(v)), true);
});
