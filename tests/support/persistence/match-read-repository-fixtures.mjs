/** Deterministic synthetic records for MatchReadRepositoryPort contract checks. */
export const SYNTHETIC_MATCH_VIEW_REVISION = 'fixture-match-view-r1';
export const SYNTHETIC_PERSON_ID = 'person-synthetic-0001';
export const SYNTHETIC_OTHER_PERSON_ID = 'person-synthetic-00010';

function participant(personId, resultIndex) {
  return {
    personId,
    identityStatus: 'confirmed',
    teamId: 'team-synthetic-mad',
    teamAssignment: 'confirmed',
    membershipAtMatch: 'confirmed',
    matchNickname: { status: 'confirmed', value: `Player ${resultIndex}`, evidenceRef: `evidence-nick-${resultIndex}` },
    statistics: { kills: resultIndex + 10, deaths: 4, assists: 2, damage: 900, roundsPlayed: 20, headshotKills: 3 },
    membershipPeriods: [{
      startsAt: { status: 'confirmed', precision: 'date-time', instant: '2026-01-01T00:00:00Z', evidenceRef: 'membership-start-synthetic' },
      endsAt: null,
    }],
  };
}

export function syntheticMatch(matchId, revision, day, personIds = [SYNTHETIC_PERSON_ID]) {
  const numeric = Number(matchId.slice(-1)) || 1;
  return {
    matchId,
    revision,
    playedAt: { status: 'confirmed', value: { instant: `${day}T18:00:00Z`, precision: 'date-time' }, evidenceRef: `evidence-time-${numeric}` },
    matchDate: { status: 'confirmed', precision: 'date-time', instant: `${day}T18:00:00Z`, evidenceRef: `evidence-time-${numeric}` },
    format: { status: 'confirmed', value: 'CS2', evidenceRef: 'evidence-format-synthetic' },
    map: { status: 'confirmed', value: `Synthetic Map ${numeric}`, evidenceRef: `evidence-map-${numeric}` },
    outcome: numeric % 2 === 0 ? 'loss' : 'win',
    completeness: 'complete',
    statisticalScope: 'eligible',
    statistics: 'eligible',
    teams: {
      status: 'confirmed',
      value: [
        { teamId: 'team-synthetic-mad', rosterSize: 5, displayName: { status: 'confirmed', value: 'MAD (synthetic)', evidenceRef: 'evidence-team-mad' } },
        { teamId: 'team-synthetic-opponent', rosterSize: 5, displayName: { status: 'confirmed', value: 'Opponent (synthetic)', evidenceRef: 'evidence-team-opponent' } },
      ],
      evidenceRef: 'evidence-teams-synthetic',
    },
    score: { status: 'confirmed', sides: [{ teamId: 'team-synthetic-mad', score: 13 }, { teamId: 'team-synthetic-opponent', score: 9 }], evidenceRef: `evidence-score-${numeric}` },
    participants: personIds.map((personId, index) => ({ ...participant(personId, numeric + index), teamId: 'team-synthetic-mad' })),
    sourceAssociations: [{
      sourceId: 'source-synthetic-01',
      sourceRecordId: `record-synthetic-${numeric}`,
      sourceRecordVersion: `v${numeric}`,
      payloadDigest: `sha256:${String(numeric).repeat(64)}`,
    }],
  };
}

export function syntheticMatchReadRecords() {
  // Deliberately unsorted input verifies that the adapter's stable match-ID ordering is observable.
  return [
    syntheticMatch('match-synthetic-003', 'match-revision-c', '2026-03-03', [SYNTHETIC_PERSON_ID, 'person-synthetic-0002']),
    syntheticMatch('match-synthetic-001', 'match-revision-a', '2026-03-01', [SYNTHETIC_PERSON_ID, SYNTHETIC_OTHER_PERSON_ID]),
    syntheticMatch('match-synthetic-002', 'match-revision-b', '2026-03-02', [SYNTHETIC_OTHER_PERSON_ID]),
  ];
}
