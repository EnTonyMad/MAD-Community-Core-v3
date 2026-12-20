import assert from 'node:assert/strict';
import test from 'node:test';
import { preflightTemporalRoster } from '../modules/community/src/roster-temporal-preflight.ts';

function person({ key, membership = 'active', steam = true, steamToken = null, periods = null, identity = 'confirmed', source = 'present', suppression = 'clear' }) {
  const evidence = [];
  const add = (suffix, claim) => {
    const ref = `${key}-${suffix}`;
    evidence.push({ ref, claim, provenance: `synthetic:${key}`, observedAt: '2026-12-20T10:00:00Z' });
    return ref;
  };
  const periodInput = periods ?? [{ start: { kind: 'known', value: '2025-01-01', precision: 'day' }, end: membership === 'active' ? { kind: 'open' } : { kind: 'known', value: '2025-12-01', precision: 'day' } }];
  const normalizedPeriods = periodInput.map((period, index) => ({
    periodRef: `${key}-period-${index + 1}`,
    start: { ...period.start, evidenceRef: add(`start-${index + 1}`, 'membership-start') },
    end: { ...period.end, evidenceRef: add(`end-${index + 1}`, period.end.kind === 'open' ? 'membership-status' : 'membership-end') },
  }));
  const steamLinks = steam ? [{ subjectToken: steamToken ?? `synthetic:steam-${key}`, status: 'confirmed', evidenceRef: add('steam', 'steam-link') }] : [];
  return {
    personRef: `person-${key}`,
    identity: { status: identity, evidenceRef: add('identity', 'identity') },
    currentRole: { value: 'member', evidenceRef: add('role', 'role') },
    membershipStatus: { value: membership, evidenceRef: add('membership-status', 'membership-status') },
    periods: normalizedPeriods,
    steamLinks,
    source: { state: source, evidenceRef: add('source', 'source-state') },
    suppression: { state: suppression, evidenceRef: add('suppression', 'suppression') },
    evidence,
  };
}

test('synthetic temporal roster preflight preserves periods, provenance, suppression, and replay determinism without writes', () => {
  const people = [
    person({ key: 'active-steam' }),
    person({ key: 'active-no-steam', steam: false }),
    person({ key: 'steam-conflict-a', steamToken: 'synthetic:shared-steam' }),
    person({ key: 'steam-conflict-b', steamToken: 'synthetic:shared-steam' }),
    person({ key: 'former', membership: 'former' }),
    person({ key: 'rejoin', periods: [
      { start: { kind: 'known', value: '2022-01-01', precision: 'day' }, end: { kind: 'known', value: '2022-12-01', precision: 'day' } },
      { start: { kind: 'known', value: '2024-02-01', precision: 'day' }, end: { kind: 'open' } },
    ] }),
    person({ key: 'unknown-date', periods: [{ start: { kind: 'unknown' }, end: { kind: 'open' } }] }),
    person({ key: 'identity-conflict', identity: 'conflicted' }),
    person({ key: 'deleted-source', source: 'deleted', suppression: 'confirmed' }),
    person({ key: 'deleted-unverified', source: 'deleted', suppression: 'unknown' }),
    person({ key: 'overlap', periods: [
      { start: { kind: 'known', value: '2022-01-01', precision: 'day' }, end: { kind: 'known', value: '2023-01-01', precision: 'day' } },
      { start: { kind: 'known', value: '2022-12-01', precision: 'day' }, end: { kind: 'open' } },
    ] }),
  ];
  const first = preflightTemporalRoster(people);
  const replay = preflightTemporalRoster([...people].reverse());
  assert.deepEqual(first, replay, 'same canonical identities and evidence produce the same plan regardless of input order');
  assert.deepEqual(first.writes, []);
  assert.equal(first.mode, 'synthetic-offline-no-write');
  const byRef = new Map(first.rows.map(row => [row.personRef, row]));
  assert.equal(byRef.get('person-active-steam').decision, 'classified-no-write');
  assert.equal(byRef.get('person-active-no-steam').steamLinkCount, 0);
  assert.equal(byRef.get('person-former').membershipStatus, 'former');
  assert.equal(byRef.get('person-rejoin').periodCount, 2);
  assert.equal(byRef.get('person-unknown-date').decision, 'hold');
  assert.ok(byRef.get('person-unknown-date').holds.includes('unknown-membership-date'));
  assert.equal(byRef.get('person-identity-conflict').decision, 'hold');
  assert.ok(byRef.get('person-steam-conflict-a').holds.includes('steam-subject-conflict'));
  assert.ok(byRef.get('person-steam-conflict-b').holds.includes('steam-subject-conflict'));
  assert.equal(byRef.get('person-deleted-source').decision, 'skip-suppressed');
  assert.equal(byRef.get('person-deleted-unverified').decision, 'hold');
  assert.ok(byRef.get('person-overlap').holds.includes('overlapping-membership-periods'));
});
