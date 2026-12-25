import test from 'node:test';
import assert from 'node:assert/strict';
import {
  membershipAtMatch,
  resolveConfirmedAccount,
} from '../modules/community/src/domain.ts';
import {
  assessMatch,
  assessReceiptDelivery,
  associateSourceRecord,
  aggregateMatchStatistics,
  processingKey,
  receiptKey,
  sourceRecordKey,
} from '../modules/matches/src/domain.ts';

const personA = 'person-A';
const personB = 'person-B';
const instant = value => value;
const participants = () => [
  { identityStatus: 'confirmed', identityEvidenceRef: 'id-A', personId: personA, teamId: 'mad', teamAssignment: 'confirmed', teamEvidenceRef: 'team-A', membershipAtMatch: 'confirmed', membershipEvidenceRef: 'membership-A' },
  { identityStatus: 'confirmed', identityEvidenceRef: 'id-B', personId: personB, teamId: 'mad', teamAssignment: 'confirmed', teamEvidenceRef: 'team-B', membershipAtMatch: 'confirmed', membershipEvidenceRef: 'membership-B' },
  ...Array.from({ length: 3 }, (_, i) => ({ identityStatus: 'confirmed', identityEvidenceRef: `id-r${i}`, personId: `r${i}`, teamId: 'mad', teamAssignment: 'confirmed', teamEvidenceRef: `team-r${i}`, membershipAtMatch: 'not_member', membershipEvidenceRef: `membership-r${i}` })),
  ...Array.from({ length: 5 }, (_, i) => ({ identityStatus: 'confirmed', identityEvidenceRef: `id-o${i}`, personId: `o${i}`, teamId: 'opponents', teamAssignment: 'confirmed', teamEvidenceRef: `team-o${i}`, membershipAtMatch: 'not_member', membershipEvidenceRef: `membership-o${i}` })),
];
const confirmed = value => ({ status: 'confirmed', value, evidenceRef: 'synthetic-evidence' });

test('match statistics deduplicate canonical IDs and sum raw fractions before presentation rounding', () => {
  const first = { canonicalMatchId: 'match-a', revision: 'r1', outcome: 'win', eligible: true, completeness: 'complete', statistics: { kills: 10, deaths: 5, assists: 4, damage: 1000, roundsPlayed: 10, headshotKills: 4, kast: { numerator: 8, denominator: 10, method: 'kast-v1' }, rating: { value: 1.2, method: 'rating-v1' }, accuracy: { numerator: 30, denominator: 50, method: 'sacc-v1' } } };
  const second = { canonicalMatchId: 'match-b', revision: 'r1', outcome: 'draw', eligible: true, completeness: 'incomplete', statistics: { kills: 6, deaths: 3, assists: 2, damage: 500, roundsPlayed: 10, headshotKills: 3, kast: { numerator: 7, denominator: 10, method: 'kast-v1' }, rating: { value: 1.0, method: 'rating-v1' }, accuracy: { numerator: 40, denominator: 50, method: 'sacc-v1' } } };
  const result = aggregateMatchStatistics([first, second, first]);
  assert.equal(result.matches, 2);
  assert.deepEqual([result.wins, result.draws, result.losses], [1, 1, 0]);
  assert.equal(result.kills, 16);
  assert.equal(result.deaths, 8);
  assert.equal(result.plusMinus, 8);
  assert.equal(result.plusMinusCoverage, 'incomplete');
  assert.deepEqual(result.kd, { status: 'confirmed', numerator: 16, denominator: 8, coverage: 'incomplete' });
  assert.deepEqual(result.adr, { status: 'confirmed', numerator: 1500, denominator: 20, coverage: 'incomplete' });
  assert.deepEqual(result.headshotPercent, { status: 'confirmed', numerator: 7, denominator: 16, coverage: 'incomplete' });
  assert.deepEqual(result.winPercent, { status: 'confirmed', numerator: 1, denominator: 2, coverage: 'incomplete' });
  assert.deepEqual(result.kast, { status: 'confirmed', numerator: 15, denominator: 20, coverage: 'incomplete' });
  assert.deepEqual(result.accuracy, { status: 'confirmed', numerator: 70, denominator: 100, coverage: 'incomplete' });
  assert.deepEqual(result.rating, { status: 'unknown' });
});

test('plus/minus pairs kills and deaths from the same match; canonical revision conflicts fail closed', () => {
  const base = { eligible: true, completeness: 'complete', outcome: 'win', statistics: { assists: 0 } };
  const partial = aggregateMatchStatistics([
    { ...base, canonicalMatchId: 'match-kills-only', revision: 'opaque-a', statistics: { kills: 10 } },
    { ...base, canonicalMatchId: 'match-deaths-only', revision: 'opaque-b', statistics: { deaths: 5 } },
  ]);
  assert.equal(partial.kills, 10);
  assert.equal(partial.deaths, 5);
  assert.equal(partial.plusMinus, null);
  assert.equal(partial.plusMinusCoverage, 'unknown');

  const pairedZero = aggregateMatchStatistics([
    { ...base, canonicalMatchId: 'match-zero', revision: 'canonical-r2', statistics: { kills: 0, deaths: 0 } },
    { ...base, canonicalMatchId: 'match-zero', revision: 'different-opaque-revision', statistics: { kills: 0, deaths: 0 } },
  ]);
  assert.equal(pairedZero.matches, 1);
  assert.equal(pairedZero.plusMinus, 0);
  assert.equal(pairedZero.plusMinusCoverage, 'complete');

  const conflictingDeliveries = aggregateMatchStatistics([
    { ...base, canonicalMatchId: 'corrected-match', revision: 'r9', statistics: { kills: 17, deaths: 4 } },
    { ...base, canonicalMatchId: 'corrected-match', revision: 'r10', statistics: { kills: 10, deaths: 5 } },
  ]);
  assert.equal(conflictingDeliveries.matches, 0);
  assert.equal(conflictingDeliveries.kills, null);
  assert.equal(conflictingDeliveries.plusMinusCoverage, 'unknown');
});

test('unknown outcomes stay out of WIN% while zero denominators stay unknown and confirmed zero remains zero', () => {
  const result = aggregateMatchStatistics([
    { canonicalMatchId: 'match-unknown', revision: 'r1', outcome: 'unknown', eligible: true, completeness: 'complete', statistics: { kills: 0, deaths: 0, assists: 0, damage: 0, roundsPlayed: 0, headshotKills: 0 } },
  ]);
  assert.equal(result.matches, 1);
  assert.deepEqual(result.winPercent, { status: 'unknown' });
  assert.deepEqual(result.kd, { status: 'unknown' });
  assert.deepEqual(result.adr, { status: 'unknown' });
  assert.deepEqual(result.headshotPercent, { status: 'unknown' });
  assert.equal(result.kills, 0);
});

test('membership distinguishes confirmed-open, closed and unknown bounds at exact half-open boundaries', () => {
  const start = instant('2026-04-10T18:00:00Z');
  const end = instant('2026-05-01T00:00:00Z');
  const exactTime = at => ({ status: 'confirmed', at, precision: 'instant', evidenceRef: 'match-time' });
  const period = {
    membershipPeriodId: 'membership-A-1', personId: personA, revision: 1,
    startsAt: { status: 'confirmed', at: start, precision: 'instant', evidenceRef: 'start-A' },
    endsAt: { status: 'confirmed', kind: 'closed', at: end, precision: 'instant', evidenceRef: 'end-A' },
  };
  const openPeriod = {
    ...period, membershipPeriodId: 'membership-A-open',
    endsAt: { status: 'confirmed', kind: 'open', confirmedThrough: end, evidenceRef: 'active-membership-A' },
  };
  assert.deepEqual(membershipAtMatch(personA, exactTime(instant('2026-04-10T17:59:59Z')), [period]), {
    status: 'not_member', reason: 'outside-confirmed-periods',
  });
  assert.equal(membershipAtMatch(personA, exactTime(start), [period]).status, 'confirmed');
  assert.deepEqual(membershipAtMatch(personA, exactTime(end), [period]), {
    status: 'not_member', reason: 'outside-confirmed-periods',
  });
  assert.equal(membershipAtMatch(personA, exactTime(end), [openPeriod]).status, 'confirmed');
  assert.equal(membershipAtMatch(personA, exactTime(instant('2026-05-02T00:00:00Z')), [openPeriod]).status, 'unknown');
  assert.equal(membershipAtMatch(personA, exactTime(end), [{ ...openPeriod, startsAt: { status: 'unknown' } }]).status, 'unknown');
  assert.equal(membershipAtMatch(personA, { status: 'unknown' }, [openPeriod]).status, 'unknown');
  assert.equal(membershipAtMatch(personA, { status: 'confirmed', at: 'not-an-instant', precision: 'instant', evidenceRef: 'bad-time' }, [openPeriod]).status, 'unknown');
  assert.equal(membershipAtMatch(personA, { status: 'confirmed', at: end, precision: 'instant', evidenceRef: '' }, [openPeriod]).status, 'unknown');
  assert.equal(membershipAtMatch(personA, { status: 'confirmed', at: start, precision: 'approximate', evidenceRef: 'coarse-time' }, [period]).status, 'unknown');
  assert.equal(membershipAtMatch(personA, exactTime(start), [{ ...period, startsAt: { status: 'unknown' } }]).status, 'unknown');
  assert.equal(membershipAtMatch(personA, exactTime(start), [{ ...period, endsAt: { status: 'unknown' } }]).status, 'unknown');
  assert.equal(membershipAtMatch(personA, exactTime(start), [{ ...period, startsAt: { ...period.startsAt, evidenceRef: '' } }]).status, 'unknown');
  assert.equal(membershipAtMatch(personA, exactTime(start), []).status, 'unknown');
});

test('membership re-entry remains a separate period and overlapping evidence stays conflicted', () => {
  const mkPeriod = (id, start, end, revision = 1) => ({
    membershipPeriodId: id, personId: personA, revision,
    startsAt: { status: 'confirmed', at: instant(start), precision: 'instant', evidenceRef: `${id}-start` },
    endsAt: { status: 'confirmed', kind: 'closed', at: instant(end), precision: 'instant', evidenceRef: `${id}-end` },
  });
  const first = mkPeriod('membership-A-1', '2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z');
  const second = mkPeriod('membership-A-2', '2026-04-10T18:00:00Z', '2026-06-01T00:00:00Z', 2);
  const at = value => ({ status: 'confirmed', at: instant(value), precision: 'instant', evidenceRef: 'match-time' });
  assert.deepEqual(membershipAtMatch(personA, at('2026-04-10T18:00:00Z'), [first, second]), {
    status: 'confirmed', membershipPeriodId: 'membership-A-2', revision: 2,
    evidenceRef: 'membership-A-2-start;membership-A-2-end',
  });
  assert.deepEqual(membershipAtMatch(personA, at('2026-03-01T00:00:00Z'), [first, second]), {
    status: 'not_member', reason: 'outside-confirmed-periods',
  });
  const overlap = mkPeriod('membership-A-overlap', '2026-05-01T00:00:00Z', '2026-07-01T00:00:00Z', 3);
  assert.deepEqual(membershipAtMatch(personA, at('2026-05-15T00:00:00Z'), [second, overlap]), {
    status: 'conflicted', reason: 'overlapping-membership-evidence',
  });
  assert.deepEqual(membershipAtMatch(personA, at('2026-04-15T00:00:00Z'), [second, { ...overlap, startsAt: { status: 'unknown' } }]), {
    status: 'conflicted', reason: 'overlapping-membership-evidence',
  });
  assert.equal(membershipAtMatch(personA, at('2026-01-15T00:00:00Z'), [mkPeriod('bad-period', '2026-02-01T00:00:00Z', '2026-02-01T00:00:00Z')]).status, 'conflicted');
});

test('only confirmed external accounts resolve identity; a nickname cannot resolve a person', () => {
  const at = instant('2026-04-10T18:00:00Z');
  const pending = {
    provider: 'steam', subject: '76561198000000001', personId: personA,
    status: 'pending', evidenceRef: null, confirmedBy: null,
    validFrom: null, validUntil: null,
  };
  assert.deepEqual(resolveConfirmedAccount('steam', pending.subject, at, [pending]), {
    status: 'unknown', reason: 'unconfirmed-account',
  });
  const confirmed = { ...pending, status: 'confirmed', evidenceRef: 'synthetic-admin-proof', confirmedBy: 'synthetic-admin' };
  assert.deepEqual(resolveConfirmedAccount('steam', confirmed.subject, at, [confirmed]), {
    status: 'confirmed', personId: personA, evidenceRef: 'synthetic-admin-proof',
  });
  assert.equal(resolveConfirmedAccount('steam', 'same-visible-nickname', at, [confirmed]).status, 'unknown');
});

test('MAD match requires two confirmed MAD members on the same team; 5x5 and concession govern statistics', () => {
  const base = {
    format: confirmed('CS2'), teams: confirmed([{ teamId: 'mad', rosterSize: 5 }, { teamId: 'opponents', rosterSize: 5 }]),
    participants: participants(), outcome: 'win',
    completeness: 'complete', concession: false,
  };
  assert.deepEqual(assessMatch(base), {
    madMatch: 'confirmed', statisticalScope: 'eligible', outcome: 'win', completeness: 'complete', statistics: 'eligible', reasons: [],
  });
  assert.equal(assessMatch({ ...base, participants: participants().map(p => ({ ...p, membershipAtMatch: 'unknown' })) }).madMatch, 'not_confirmed');
  assert.equal(assessMatch({ ...base, participants: participants().map(p => ({ ...p, identityEvidenceRef: null })) }).madMatch, 'not_confirmed');
  const splitMembers = participants().map(p => p.personId === personB ? { ...p, teamId: 'opponents' } : p);
  assert.equal(assessMatch({ ...base, participants: splitMembers }).madMatch, 'not_confirmed');
  const duplicatePerson = participants().map(p => p.personId === personB ? { ...p, personId: personA } : p);
  assert.equal(assessMatch({ ...base, participants: duplicatePerson }).madMatch, 'not_confirmed');
  assert.equal(assessMatch({ ...base, concession: true }).statistics, 'excluded');
  const partial = assessMatch({ ...base, completeness: 'incomplete', outcome: 'unknown' });
  assert.equal(partial.completeness, 'incomplete');
  assert.equal(partial.outcome, 'unknown');
  assert.equal(partial.madMatch, 'confirmed');
  assert.equal(partial.statisticalScope, 'eligible');
  assert.equal(partial.statistics, 'unknown');
  assert.ok(partial.reasons.includes('outcome-unknown'));
  assert.equal(assessMatch({ ...base, completeness: 'incomplete' }).statistics, 'partial');
  assert.equal(assessMatch({ ...base, format: { status: 'unknown' } }).statistics, 'unknown');
  assert.equal(assessMatch({ ...base, format: { status: 'conflicted' } }).statistics, 'conflicted');
  assert.equal(assessMatch({ ...base, teams: { status: 'unknown' } }).statistics, 'unknown');
  assert.equal(assessMatch({ ...base, teams: { status: 'conflicted' } }).statistics, 'conflicted');
  assert.equal(assessMatch({ ...base, teams: confirmed([{ teamId: 'mad', rosterSize: 4 }, { teamId: 'opponents', rosterSize: 4 }]) }).statistics, 'excluded');
  assert.equal(assessMatch({ ...base, teams: confirmed([{ teamId: 'mad', rosterSize: 5 }, { teamId: 'mad', rosterSize: 5 }]) }).statistics, 'conflicted');
  assert.equal(assessMatch({ ...base, teams: { status: 'conflicted' }, concession: true }).statistics, 'excluded');
  assert.equal(assessMatch({ ...base, participants: participants().map(p => p.teamId === 'opponents' ? { ...p, teamId: 'third-team' } : p) }).statistics, 'conflicted');
  assert.equal(assessMatch({ ...base, participants: participants().slice(0, 6), completeness: 'incomplete' }).statistics, 'partial');
  assert.equal(assessMatch({ ...base, participants: participants().slice(0, 6), completeness: 'complete' }).statistics, 'conflicted');
});

test('two synthetic source records associate to one canonical ID only with explicit same-match evidence', () => {
  const matchId = 'match-opaque-0001';
  const evidence = { kind: 'confirmed-upstream-match-id', value: 'fixture-match-0001', semantics: 'same-real-match' };
  const first = associateSourceRecord({
    source: { sourceId: 'S1', sourceRecordId: 's1-match-0001' }, proposedMatchId: matchId, evidence, existing: [],
  });
  assert.equal(first.status, 'associated');
  const second = associateSourceRecord({
    source: { sourceId: 'S2', sourceRecordId: 's2-record-77' }, proposedMatchId: matchId, evidence, existing: [first.association],
  });
  assert.equal(second.status, 'associated');
  assert.equal(second.association.matchId, matchId);
  assert.equal(associateSourceRecord({
    source: { sourceId: 'S3', sourceRecordId: 'similar-only' }, proposedMatchId: matchId,
    evidence: { kind: 'similarity-only', features: ['same-map', 'same-score'] }, existing: [first.association, second.association],
  }).status, 'quarantine');
  assert.equal(associateSourceRecord({
    source: { sourceId: 'S3', sourceRecordId: 'unseen-exact' }, proposedMatchId: matchId,
    evidence: { kind: 'exact-source-record' }, existing: [],
  }).status, 'quarantine');
  assert.equal(associateSourceRecord({
    source: { sourceId: 'S1', sourceRecordId: 's1-match-0001' }, proposedMatchId: 'other-match', evidence, existing: [first.association],
  }).status, 'conflict');
});

test('source record ID, upstream version, digest and processing key remain separate; repeat is idempotent and changed digest conflicts', () => {
  const input = {
    sourceId: 'S1', sourceRecordId: 's1-match-0001', sourceRecordVersion: 'v1',
    reliableVersion: true, payloadDigest: `sha256:${'a'.repeat(64)}`,
  };
  const key = receiptKey(input);
  const stableRecordKey = sourceRecordKey(input);
  const receiptId = 'receipt-opaque-1';
  const prior = [{ key, receiptId, payloadDigest: input.payloadDigest, disposition: 'accepted' }];
  assert.deepEqual(assessReceiptDelivery(input, prior), { status: 'repeat', receiptId, disposition: 'accepted' });
  const changed = { ...input, payloadDigest: `sha256:${'b'.repeat(64)}` };
  assert.equal(assessReceiptDelivery(changed, prior).status, 'conflict');
  assert.notEqual(stableRecordKey, key);
  assert.notEqual(processingKey(receiptId, input.payloadDigest, {
    formatVersion: 'json-utf8-v1', schemaVersion: 'match-input-v1', parserVersion: 'parser-v1',
    normalizerVersion: 'normalizer-v1', semanticInputsVersion: 'semantic-v1',
  }), key);
  const digestSelected = { ...input, reliableVersion: false, sourceRecordVersion: null };
  const newDigest = { ...digestSelected, payloadDigest: changed.payloadDigest };
  const firstDigest = [{ key: receiptKey(digestSelected), receiptId, payloadDigest: digestSelected.payloadDigest, disposition: 'accepted' }];
  assert.deepEqual(assessReceiptDelivery(newDigest, firstDigest).reason, 'new-digest-candidate');
});
