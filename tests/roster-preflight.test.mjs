import assert from 'node:assert/strict';
import test from 'node:test';
import { preflightRosterCandidates } from '../modules/community/src/roster-preflight.ts';

const candidate = (overrides = {}) => ({
  candidateKey: 'synthetic-a',
  personRef: 'synthetic-person-a',
  identityStatus: 'confirmed',
  membershipStatus: 'active',
  steamSubjects: ['76561198000000001'],
  membershipPeriodEvidence: 'confirmed',
  deletionSuppressionCheck: 'clear',
  ...overrides,
});

test('roster preflight is deterministic and classifies current state without writing', () => {
  const input = [candidate(), candidate({
    candidateKey: 'synthetic-b', personRef: 'synthetic-person-b', membershipStatus: 'former', steamSubjects: [],
  })];
  const first = preflightRosterCandidates(input);
  const second = preflightRosterCandidates([...input].reverse());
  assert.deepEqual(first, second);
  assert.deepEqual(first.writes, []);
  assert.equal(first.mode, 'offline-no-write');
  assert.deepEqual(first.rows.map(row => [row.candidateKey, row.currentMembership, row.steam, row.decision]), [
    ['synthetic-a', 'active', 'unique', 'classified-no-write'],
    ['synthetic-b', 'former', 'absent', 'classified-no-write'],
  ]);
  assert.ok(first.rows.every(row => row.holds.length === 0));
});

test('missing interval evidence, unknown membership, and unknown suppression stay on HOLD', () => {
  const result = preflightRosterCandidates([
    candidate({ candidateKey: 'missing-period', membershipPeriodEvidence: 'missing' }),
    candidate({ candidateKey: 'unknown-status', membershipStatus: 'unknown' }),
    candidate({ candidateKey: 'unknown-suppression', deletionSuppressionCheck: 'unknown' }),
  ]);
  const byKey = new Map(result.rows.map(row => [row.candidateKey, row]));
  assert.ok(byKey.get('missing-period').holds.includes('membership-period-evidence-missing'));
  assert.ok(byKey.get('unknown-status').holds.includes('membership-status-unknown'));
  assert.equal(byKey.get('unknown-status').currentMembership, 'unknown');
  assert.ok(byKey.get('unknown-suppression').holds.includes('deletion-suppression-unverified'));
  assert.ok(result.rows.every(row => row.decision === 'hold'));
});

test('conflicting identities and Steam subjects are held; confirmed suppression is excluded from re-entry', () => {
  const result = preflightRosterCandidates([
    candidate({ candidateKey: 'identity-conflict', identityStatus: 'conflicted' }),
    candidate({ candidateKey: 'steam-owner-a', personRef: 'synthetic-person-c', steamSubjects: ['76561198000000009'] }),
    candidate({ candidateKey: 'steam-owner-b', personRef: 'synthetic-person-d', steamSubjects: ['76561198000000009'] }),
    candidate({ candidateKey: 'suppressed', personRef: 'synthetic-person-suppressed', steamSubjects: [], deletionSuppressionCheck: 'suppressed' }),
  ]);
  const byKey = new Map(result.rows.map(row => [row.candidateKey, row]));
  assert.equal(byKey.get('identity-conflict').decision, 'hold');
  assert.ok(byKey.get('identity-conflict').holds.includes('identity-not-confirmed'));
  assert.equal(byKey.get('steam-owner-a').steam, 'conflicted');
  assert.equal(byKey.get('steam-owner-b').steam, 'conflicted');
  assert.equal(byKey.get('steam-owner-a').decision, 'hold');
  assert.equal(byKey.get('steam-owner-b').decision, 'hold');
  assert.equal(byKey.get('suppressed').decision, 'skip-suppressed');
  assert.deepEqual(result.writes, []);
});
