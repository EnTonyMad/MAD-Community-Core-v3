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
  processingKey,
  receiptKey,
  sourceRecordKey,
} from '../modules/matches/src/domain.ts';

const personA = 'person-A';
const personB = 'person-B';
const instant = value => value;
const members = (membershipAtMatch = 'confirmed') => [
  { personId: personA, teamId: 'mad', membershipAtMatch },
  { personId: personB, teamId: 'mad', membershipAtMatch },
  ...Array.from({ length: 3 }, (_, i) => ({ personId: `r${i}`, teamId: 'mad', membershipAtMatch: 'not_member' })),
  ...Array.from({ length: 5 }, (_, i) => ({ personId: `o${i}`, teamId: 'opponents', membershipAtMatch: 'not_member' })),
];

test('membership uses half-open historical periods and keeps unknown boundaries explicit', () => {
  const at = instant('2026-04-10T18:00:00Z');
  const period = {
    membershipPeriodId: 'membership-A-1', personId: personA,
    startsAt: instant('2026-04-10T18:00:00Z'), endsAt: instant('2026-05-01T00:00:00Z'),
    revision: 1, evidenceRef: 'synthetic-membership-evidence-A',
  };
  assert.equal(membershipAtMatch(personA, at, [period]).status, 'confirmed');
  assert.deepEqual(membershipAtMatch(personA, instant('2026-05-01T00:00:00Z'), [period]), {
    status: 'not_member', reason: 'outside-confirmed-periods',
  });
  assert.equal(membershipAtMatch(personA, at, [{ ...period, startsAt: null }]).status, 'unknown');
  assert.equal(membershipAtMatch(personA, at, []).status, 'unknown');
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
    game: 'CS2', teamSizes: [5, 5], participants: members(), outcome: 'win',
    completeness: 'complete', concession: false,
  };
  assert.deepEqual(assessMatch(base), {
    madMatch: 'confirmed', outcome: 'win', completeness: 'complete', statistics: 'eligible', reasons: [],
  });
  assert.equal(assessMatch({ ...base, participants: members('unknown') }).madMatch, 'not_confirmed');
  assert.equal(assessMatch({ ...base, teamSizes: [4, 4] }).statistics, 'excluded');
  assert.equal(assessMatch({ ...base, concession: true }).statistics, 'excluded');
  const partial = assessMatch({ ...base, completeness: 'incomplete', outcome: 'unknown' });
  assert.equal(partial.completeness, 'incomplete');
  assert.equal(partial.outcome, 'unknown');
  assert.equal(partial.statistics, 'unknown');
  assert.ok(partial.reasons.includes('outcome-unknown'));
  assert.equal(assessMatch({ ...base, completeness: 'incomplete' }).statistics, 'partial');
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
