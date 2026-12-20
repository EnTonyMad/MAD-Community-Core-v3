import { createHash } from 'node:crypto';

const playedAt = '2023-04-12T21:00:00+03:00';
const participant = index => ({
  subject: `synthetic-account-${index}`,
  nickname: 'SameNick',
  teamId: index < 5 ? 'mad' : 'opponent',
  ...(index === 0 ? { kills: 18 } : {}),
});

const participants = Array.from({ length: 10 }, (_, index) => participant(index));
const base = { playedAt, participants, map: '  de_mirage  ', outcome: ' WIN ' };
const row = (label, overrides = {}) => ({
  label, sourceId: 'synthetic-primary', recordId: 'synthetic-record-a', version: 'v1',
  matchId: 'synthetic-match-a', revision: 'r1', expectedRevision: null,
  linkEvidence: { kind: 'reviewed-match-evidence', evidenceRef: 'synthetic-review-a', decision: 'confirmed' },
  payload: JSON.stringify(base),
  ...overrides,
});
const correction = row('correction', {
  version: 'v2', revision: 'r2', expectedRevision: 'r1',
  linkEvidence: { kind: 'reviewed-match-evidence', evidenceRef: 'synthetic-review-correction', decision: 'confirmed' },
  payload: JSON.stringify({ ...base, participants: [{ ...participants[0], kills: 21 }, ...participants.slice(1)] }),
});
const other = (label, payload, overrides) => row(label, {
  recordId: `synthetic-record-${label}`, matchId: `synthetic-match-${label}`, payload: JSON.stringify(payload), ...overrides,
});
// Seal the fixture payloads before handing them to the migration runner.
function withChecksum(delivery) {
  return {
    ...delivery,
    checksum: delivery.checksum ?? `sha256:${createHash('sha256').update(delivery.payload).digest('hex')}`,
  };
}

export const deliveries = [
  row('first'),
  row('exact-replay'),
  row('changed-bytes', { payload: JSON.stringify({ ...base, outcome: 'loss' }) }),
  row('second-source', { sourceId: 'synthetic-secondary', expectedRevision: 'r1', revision: 'r1-linked' }),
  { ...correction, expectedRevision: 'r1-linked' },
  row('stale-correction', { version: 'v3', revision: 'r3', expectedRevision: 'r1' }),
  other('unproven-link', base, { linkEvidence: { kind: 'similarity-only', features: ['map', 'nickname'] } }),
  other('unknown-time', { ...base, playedAt: null }),
  other('unknown-membership', { ...base, participants: participants.map(p => ({ ...p, subject: `uncertain-${p.subject}` })) }),
  other('outside-membership', { ...base, playedAt: '2024-01-01T00:00:00Z' }),
  other('ambiguous-account', { ...base, participants: [{ ...participants[0], subject: 'disputed' }, ...participants.slice(1)] }),
  other('unknown-outcome', { ...base, outcome: null }),
  other('archive-rights', base, { archiveRights: 'unknown' }),
  other('invalid-time', { ...base, playedAt: 'not-a-timestamp' }),
  other('checksum-mismatch', base, { checksum: 'sha256:invalid' }),
  other('suppressed-source', base, { sourceId: 'synthetic-suppressed-source', recordId: 'synthetic-deleted-record', payload: '{suppressed-before-parse' }),
].map(withChecksum);
export const correctionReplay = withChecksum({ ...correction, expectedRevision: 'r1-linked', label: 'correction-replay' });

// Synthetic suppression is deliberately keyed by source provenance and checked before parsing
// or resolving participant identities. This is fixture evidence only, not a live suppression list.
export const suppressedSourceRecords = new Set([JSON.stringify(['synthetic-suppressed-source', 'synthetic-deleted-record'])]);

const account = (subject, personId) => ({
  provider: 'synthetic', subject, personId, status: 'confirmed', evidenceRef: `account-proof:${personId}`,
  confirmedBy: 'synthetic-reviewer', validFrom: null, validUntil: null,
});
export const accounts = [
  ...participants.map((p, index) => account(p.subject, `synthetic-person-${index}`)),
  ...participants.map(p => account(`uncertain-${p.subject}`, `uncertain-${p.subject}`)),
  account('disputed', 'synthetic-dispute-a'), account('disputed', 'synthetic-dispute-b'),
];
export const membershipPeriods = participants.flatMap((p, index) => [{
  membershipPeriodId: `uncertain-period-${index}`, personId: `uncertain-${p.subject}`, revision: 1,
  startsAt: { status: 'unknown' }, endsAt: { status: 'unknown' },
}, {
  membershipPeriodId: `synthetic-period-${index}`, personId: `synthetic-person-${index}`, revision: 3,
  startsAt: { status: 'confirmed', precision: 'instant', at: index < 5 ? '2022-01-01T00:00:00Z' : '2025-01-01T00:00:00Z', evidenceRef: `start-proof:${index}` },
  endsAt: { status: 'confirmed', kind: 'closed', precision: 'instant', at: index < 5 ? '2024-01-01T00:00:00Z' : '2026-01-01T00:00:00Z', evidenceRef: `end-proof:${index}` },
}]);
