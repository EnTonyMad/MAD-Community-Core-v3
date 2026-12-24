import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_TARGET_ID, DEFAULT_TARGET_NAME, mergeExtendedMatchEnrichment } from '../tools/mad22-extended-enrichment-once.mjs';

test('writer pins exact authorized isolated D1 database target', () => {
  assert.equal(DEFAULT_TARGET_NAME, 'mad-30-data-isolated');
  assert.equal(DEFAULT_TARGET_ID, '50d2ebda-2d58-4552-96c6-2dd7442fca1d');
});

test('extended enrichment preserves confirmed primary components and team identity/evidence without fabricating missing values', () => {
  const entry = {
    sourceId: 'mad22',
    sourceRecordId: 'm-primary-1',
    participants: [
      {
        personId: 'person-en-tony',
        teamNumber: 1,
        teamAssignment: 'confirmed',
        teamId: 'team-mad-1',
        teamEvidenceRef: 'ev-team-1',
        statistics: {
          damage: 1576,
          roundsPlayed: 17,
          headshotKills: 5,
          shotsFired: 210,
          shotsHit: 48,
          kast: { numerator: 12, denominator: 17, method: 'exact' },
          accuracy: { numerator: 48, denominator: 210, method: 'provider-shots' },
        },
      },
    ],
  };
  const first = mergeExtendedMatchEnrichment(baseRecord, entry);
  assert.equal(first.changed, true);
  const p = first.nextRecord.participants[0];
  assert.equal(p.teamAssignment, 'confirmed');
  assert.equal(p.teamId, 'team-mad-1');
  assert.equal(p.teamEvidenceRef, 'ev-team-1');
  assert.equal(p.statistics.damage, 1576);
  assert.equal(p.statistics.roundsPlayed, 17);
  assert.equal(p.statistics.headshotKills, 5);
  assert.equal(p.statistics.shotsFired, 210);
  assert.equal(p.statistics.shotsHit, 48);
  assert.deepEqual(p.statistics.kast, { numerator: 12, denominator: 17, method: 'exact' });
  assert.deepEqual(p.statistics.accuracy, { numerator: 48, denominator: 210, method: 'provider-shots' });
  // S.ACC remains strictly absent unless explicitly verified
  assert.equal(p.statistics.sAccPercent, undefined);
  assert.equal(mergeExtendedMatchEnrichment(first.nextRecord, entry).changed, false);
});

const baseRecord = {
  matchId: 'match-vertigo-1',
  revision: 'sha256:kda-v1:old',
  outcome: 'unknown',
  completeness: 'incomplete',
  statisticalScope: 'unknown',
  participants: [
    {
      personId: 'person-en-tony',
      identityStatus: 'confirmed',
      membershipAtMatch: 'confirmed',
      statistics: { kills: 14, deaths: 8, assists: 6 },
    },
    {
      personId: 'person-dd',
      identityStatus: 'confirmed',
      membershipAtMatch: 'confirmed',
      statistics: { kills: 12, deaths: 10, assists: 6 },
    },
  ],
};

test('extended enrichment preserves existing K/D/A, adds source-reported metrics without fabricating components, and is idempotent', () => {
  const entry = {
    sourceId: 'EnTonyMad/MAD-Community-Core@11fa8732',
    sourceRecordId: 'cstracker:73759741',
    score: { status: 'confirmed', sides: [{ score: 13 }, { score: 4 }] },
    outcome: 'win',
    matchFormat: '5v5',
    historicalEligibility: 'eligible',
    participants: [
      {
        personId: 'person-en-tony',
        matchNickname: 'En_Tony',
        result: 'win',
        teamNumber: 1,
        statistics: {
          adr: 92.7,
          hsPercent: 36,
          kastPercent: 71,
          rating: { value: 1.37, method: 'hltv-rating', version: null },
          sAccPercent: 21.5,
          metricProvenance: {
            adr: { source: 'cstracker-normalized', kind: 'source-reported-rounded', rawValue: 92.7, sourceReported: true, confidence: 'confirmed' },
            sAcc: { source: 'csstats', kind: 'source-reported-rounded', rawValue: 21.5, sourceReported: true, confidence: 'unverified' },
          },
        },
      },
    ],
  };

  const first = mergeExtendedMatchEnrichment(baseRecord, entry);
  assert.equal(first.changed, true);
  assert.equal(first.nextRecord.score.sides[0].score, 13);
  assert.equal(first.nextRecord.score.sides[1].score, 4);
  assert.equal(first.nextRecord.outcome, 'win');
  assert.equal(first.stats.sAccBlockedUnverified, 1);

  const enTony = first.nextRecord.participants[0];
  assert.deepEqual({ k: enTony.statistics.kills, d: enTony.statistics.deaths, a: enTony.statistics.assists }, { k: 14, d: 8, a: 6 });
  assert.equal(enTony.statistics.adr, 92.7);
  assert.equal(enTony.statistics.hsPercent, 36);
  assert.equal(enTony.statistics.kastPercent, 71);
  assert.equal(enTony.statistics.rating.value, 1.37);
  assert.equal(enTony.statistics.rating.version, undefined);
  assert.equal(enTony.statistics.damage, undefined);
  assert.equal(enTony.statistics.headshotKills, undefined);
  assert.equal(enTony.statistics.sAccPercent, undefined);

  // Replay must be idempotent
  const second = mergeExtendedMatchEnrichment(first.nextRecord, entry);
  assert.equal(second.changed, false);
  assert.equal(second.newRevision, first.newRevision);
});

test('extended enrichment keeps MAD-vs-MAD opposing results separate without global win/loss', () => {
  const entry = {
    sourceId: 'mad22',
    sourceRecordId: 'm-civil-war',
    opposingResults: true,
    outcome: 'win',
    participants: [
      { personId: 'person-en-tony', result: 'win', teamNumber: 1 },
      { personId: 'person-dd', result: 'loss', teamNumber: 2 },
    ],
  };
  const merged = mergeExtendedMatchEnrichment(baseRecord, entry);
  assert.equal(merged.changed, true);
  assert.equal(merged.nextRecord.opposingResults, true);
  assert.equal(merged.nextRecord.outcome, 'unknown');
  assert.equal(merged.nextRecord.participants[0].result, 'win');
  assert.equal(merged.nextRecord.participants[1].result, 'loss');
});
