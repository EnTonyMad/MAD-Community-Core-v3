import { assessMatch, associateSourceRecord } from '../../../modules/matches/src/domain.ts';
import { MatchReadApplication } from '../../../modules/matches/src/application.ts';
import { HistoricalImportRepository } from '../../../modules/matches/src/persistence/historical-import-repository.ts';
import { MatchStatisticsContributionRepository } from '../../../modules/matches/src/persistence/statistics-contribution-repository.ts';
import { InMemoryHistoricalImportTransactionBoundary } from '../../../modules/matches/src/testing/in-memory-historical-import-transaction.ts';
import { InMemoryMatchReadRepository } from '../../../modules/matches/src/testing/in-memory-match-read-repository.ts';
import { InMemoryMatchStatisticsTransactionBoundary } from '../../../modules/matches/src/testing/in-memory-match-statistics-transaction.ts';

const IDENTITY_MEMBERSHIP = new Map([
  ['player-a', { personId: 'person-a', identity: 'confirmed', identityEvidenceRef: 'evidence:account-a', teamId: 'mad', teamEvidenceRef: 'evidence:team-a', membershipAtMatch: 'confirmed', membershipEvidenceRef: 'evidence:member-a' }],
  ['player-b', { personId: 'person-b', identity: 'confirmed', identityEvidenceRef: 'evidence:account-b', teamId: 'mad', teamEvidenceRef: 'evidence:team-b', membershipAtMatch: 'confirmed', membershipEvidenceRef: 'evidence:member-b' }],
  ...['c', 'd', 'e'].map(suffix => [`mad-unknown-${suffix}`, { personId: `person-mad-${suffix}`, identity: 'confirmed', identityEvidenceRef: `evidence:account-${suffix}`, teamId: 'mad', teamEvidenceRef: `evidence:team-${suffix}`, membershipAtMatch: 'confirmed', membershipEvidenceRef: `evidence:member-${suffix}` }]),
  ...Array.from({ length: 5 }, (_, index) => [`opponent-${index + 1}`, { personId: `person-opponent-${index + 1}`, identity: 'confirmed', identityEvidenceRef: `evidence:opponent-account-${index + 1}`, teamId: 'opponent', teamEvidenceRef: `evidence:opponent-${index + 1}`, membershipAtMatch: 'not_member', membershipEvidenceRef: `evidence:not-member-${index + 1}` }]),
]);

export function bridgeAccess() {
  const fields = ['memberProfile', 'result', 'completeness', 'map', 'matchDate', 'matchFormat', 'teamDisplayNames', 'score', 'historicalPlayerNickname', 'playerStatistics', 'matchHistory', 'profileStatistics', 'membershipHistory'];
  return {
    async authorizeList() { return { allowed: true, accessRevision: 'synthetic-access-r1', fields }; },
    async authorizeCard() { return { allowed: true, accessRevision: 'synthetic-access-r1', fields }; },
  };
}

export function contributionsForCanonical(matchId, row) {
  const observation = row.observation;
  const outcome = observation.outcome.status === 'confirmed' ? observation.outcome.value : observation.outcome.status;
  const participants = observation.participants.map((person, index) => ({
    personId: person.personId,
    identityStatus: person.identity,
    identityEvidenceRef: person.identityEvidenceRef ?? (person.identity === 'confirmed' ? `evidence:identity-${index}` : null),
    teamId: person.teamId ?? null,
    teamAssignment: person.teamId ? 'confirmed' : 'unknown',
    teamEvidenceRef: person.teamEvidenceRef ?? null,
    membershipAtMatch: person.membershipAtMatch ?? 'unknown',
    membershipEvidenceRef: person.membershipEvidenceRef ?? null,
  }));
  const assessment = assessMatch({
    format: { status: 'confirmed', value: 'CS2', evidenceRef: 'evidence:format' },
    teams: { status: 'confirmed', value: [{ teamId: 'mad', rosterSize: 5 }, { teamId: 'opponent', rosterSize: 5 }], evidenceRef: 'evidence:teams' },
    participants, outcome, completeness: 'complete', concession: false,
  });
  return observation.participants.flatMap(person => person.personId ? [{
    personId: person.personId,
    canonicalMatchId: matchId,
    revision: row.revision,
    outcome,
    eligible: assessment.statistics === 'partial' || assessment.statistics === 'eligible',
    completeness: 'complete',
    statistics: person.statistics ?? {},
  }] : []);
}

export class UnifiedImportScenario {
  constructor({ allocateId, sourceAdmission, readViewRevision = 'bridge-view-1', importTransactions, statisticsTransactions, autoProjectStatistics = true } = {}) {
    this.nextId = 0;
    this.allocateId = allocateId ?? (() => `bridge-id-${++this.nextId}`);
    this.importTransactions = importTransactions ?? new InMemoryHistoricalImportTransactionBoundary();
    this.importRepository = new HistoricalImportRepository(this.importTransactions, this.allocateId);
    this.statisticsTransactions = statisticsTransactions ?? new InMemoryMatchStatisticsTransactionBoundary({ canonicalRevisions: new Map() });
    this.statisticsRepository = new MatchStatisticsContributionRepository(this.statisticsTransactions);
    this.readRepository = new InMemoryMatchReadRepository([], readViewRevision);
    this.readViewRevision = readViewRevision;
    this.sourceAdmission = sourceAdmission;
    this.autoProjectStatistics = autoProjectStatistics;
  }

  async ingest(input) {
    if (input.association?.expectedRevision !== null && input.association?.expectedRevision !== undefined && input.association.evidenceRef !== 'evidence:confirmed-correction') {
      throw new Error('Synthetic correction requires the reviewed correction evidence reference');
    }
    const observed = {
      ...input.observed,
      participants: input.observed.participants.map(participant => {
        const resolution = participant.resolutionKey ? IDENTITY_MEMBERSHIP.get(participant.resolutionKey) : null;
        if (!resolution) return { ...participant, personId: null, identity: 'unknown', teamId: null, membershipAtMatch: 'unknown' };
        return { ...participant, personId: resolution.personId, identity: resolution.identity, identityEvidenceRef: resolution.identityEvidenceRef, teamId: resolution.teamId, teamEvidenceRef: resolution.teamEvidenceRef, membershipAtMatch: resolution.membershipAtMatch, membershipEvidenceRef: resolution.membershipEvidenceRef };
      }),
    };
    const identityAssessment = assessMatch({
      format: { status: 'confirmed', value: 'CS2', evidenceRef: 'evidence:format' },
      teams: { status: 'confirmed', value: [{ teamId: 'mad', rosterSize: 5 }, { teamId: 'opponent', rosterSize: 5 }], evidenceRef: 'evidence:teams' },
      participants: observed.participants.map(participant => ({
        personId: participant.personId,
        identityStatus: participant.identity,
        identityEvidenceRef: participant.identityEvidenceRef ?? null,
        teamId: participant.teamId ?? null,
        teamAssignment: participant.teamId ? 'confirmed' : 'unknown',
        teamEvidenceRef: participant.teamEvidenceRef ?? null,
        membershipAtMatch: participant.membershipAtMatch ?? 'unknown',
        membershipEvidenceRef: participant.membershipEvidenceRef ?? null,
      })),
      outcome: input.observed.outcome.status === 'confirmed' ? input.observed.outcome.value : input.observed.outcome.status,
      completeness: 'complete',
      concession: false,
    });
    const current = await this.importTransactions.snapshot();
    const existingAssociations = [...current.canonical.entries()].flatMap(([matchId, row]) => row.sourceAssociations.map(item => ({ ...item, matchId, decision: 'accepted' })));
    const associationDecision = associateSourceRecord({
      source: input.identity,
      proposedMatchId: input.association.canonicalMatchId,
      evidence: input.linkEvidence ?? { kind: 'reviewed-match-evidence', evidenceRef: input.association.evidenceRef, decision: 'confirmed' },
      existing: existingAssociations.map(({ sourceId, sourceRecordId, matchId }) => ({ sourceId, sourceRecordId, matchId, decision: 'accepted' })),
    });
    const resolved = {
      ...input,
      observed,
      association: input.association?.status === 'accepted' && associationDecision.status !== 'associated'
        ? { status: 'quarantine', reason: associationDecision.status === 'conflict' ? 'source-association-conflict' : 'insufficient-match-evidence' }
        : input.association?.status === 'accepted' && identityAssessment.madMatch !== 'confirmed'
          ? { status: 'quarantine', reason: 'insufficient-match-evidence' }
          : input.association,
      admission: input.admission ?? this.sourceAdmission,
    };
    const result = await this.importRepository.ingest(resolved);
    if (result.status === 'accepted' || result.status === 'incomplete') await this.#refreshDerivedAndReadRows({ projectStatistics: this.autoProjectStatistics });
    return result;
  }

  async reloadReadPort() { await this.#refreshDerivedAndReadRows({ projectStatistics: false }); }

  async #refreshDerivedAndReadRows({ projectStatistics }) {
    const snapshot = await this.importTransactions.snapshot();
    const readRecords = [];
    for (const [matchId, row] of snapshot.canonical) {
      const observation = row.observation;
      const outcome = observation.outcome.status === 'confirmed' ? observation.outcome.value : observation.outcome.status;
      const participants = observation.participants.map((person, index) => ({
        personId: person.personId,
        identityStatus: person.identity,
        identityEvidenceRef: person.identityEvidenceRef ?? (person.identity === 'confirmed' ? `evidence:identity-${index}` : null),
        teamId: person.teamId ?? null,
        teamAssignment: person.teamId ? 'confirmed' : 'unknown',
        teamEvidenceRef: person.teamEvidenceRef ?? null,
        membershipAtMatch: person.membershipAtMatch ?? 'unknown',
        membershipEvidenceRef: person.membershipEvidenceRef ?? null,
      }));
      const assessment = assessMatch({
        format: { status: 'confirmed', value: 'CS2', evidenceRef: 'evidence:format' },
        teams: { status: 'confirmed', value: [{ teamId: 'mad', rosterSize: 5 }, { teamId: 'opponent', rosterSize: 5 }], evidenceRef: 'evidence:teams' },
        participants, outcome, completeness: 'complete', concession: false,
      });
      const statistics = contributionsForCanonical(matchId, row);
      if (projectStatistics) {
        this.statisticsTransactions.setCanonicalRevision(matchId, row.revision);
        const contributionResult = await this.statisticsRepository.replaceForCanonicalRevision({ matchId, expectedCanonicalRevision: row.revision, contributions: statistics });
        if (contributionResult.status === 'revision-conflict' || contributionResult.status === 'invalid-contributions') throw new Error(`Contribution replacement did not match canonical row: ${contributionResult.status}`);
      }
      const currentContributionsByPerson = new Map();
      for (const contribution of statistics) {
        const current = (await this.statisticsRepository.forPerson(contribution.personId))
          .find(candidate => candidate.canonicalMatchId === matchId && candidate.revision === row.revision);
        if (current) currentContributionsByPerson.set(contribution.personId, current);
      }
      const projectionCurrent = currentContributionsByPerson.size === statistics.length
        && [...currentContributionsByPerson.values()].every(item => item.revision === row.revision);

      const participantsForRead = observation.participants.map(person => ({
        personId: person.personId,
        identityStatus: person.identity,
        teamId: person.teamId ?? null,
        teamAssignment: person.teamId ? 'confirmed' : 'unknown',
        membershipAtMatch: person.membershipAtMatch ?? 'unknown',
        ...(person.membershipAtMatch === 'confirmed' ? { membershipPeriods: [{ startsAt: { status: 'confirmed', precision: 'year', year: 2020, evidenceRef: person.membershipEvidenceRef ?? 'evidence:membership' }, endsAt: null }] } : {}),
        matchNickname: person.nicknameEvidence ? { status: 'confirmed', value: person.nicknameEvidence, evidenceRef: `evidence:nickname-${person.personId ?? 'unknown'}` } : { status: 'unknown' },
        statistics: currentContributionsByPerson.get(person.personId)?.statistics ?? {},
      }));
      const playedAt = observation.playedAt.status === 'confirmed' && observation.playedAt.value.precision === 'instant'
        ? { status: 'confirmed', precision: 'date-time', instant: observation.playedAt.value.value, evidenceRef: observation.playedAt.evidenceRef }
        : observation.playedAt.status === 'confirmed' ? { status: 'confirmed', precision: observation.playedAt.value.precision, [observation.playedAt.value.precision === 'day' ? 'day' : observation.playedAt.value.precision]: observation.playedAt.value.value, evidenceRef: observation.playedAt.evidenceRef }
          : { status: observation.playedAt.status };
      readRecords.push({
        matchId, revision: row.revision,
        playedAt: observation.playedAt.status === 'confirmed' && observation.playedAt.value.precision === 'instant'
          ? { status: 'confirmed', value: { instant: observation.playedAt.value.value, precision: 'date-time' }, evidenceRef: observation.playedAt.evidenceRef }
          : observation.playedAt.status === 'unknown' ? { status: 'unknown' } : { status: 'unknown' },
        matchDate: playedAt,
        format: { status: 'confirmed', value: 'CS2', evidenceRef: 'evidence:format' },
        map: observation.map.status === 'confirmed' ? { status: 'confirmed', value: observation.map.value, evidenceRef: observation.map.evidenceRef } : { status: observation.map.status },
        outcome, completeness: 'complete', statisticalScope: assessment.statisticalScope, statistics: projectionCurrent ? assessment.statistics : 'unknown',
        teams: { status: 'confirmed', value: [{ teamId: 'mad', rosterSize: 5, displayName: { status: 'confirmed', value: 'MAD', evidenceRef: 'evidence:team-mad' } }, { teamId: 'opponent', rosterSize: 5, displayName: { status: 'confirmed', value: 'Opponent', evidenceRef: 'evidence:team-opponent' } }], evidenceRef: 'evidence:teams' },
        score: { status: 'unknown' }, participants: participantsForRead, sourceAssociations: row.sourceAssociations,
      });
    }
    this.readViewRevision = `bridge-view-${readRecords.map(record => record.revision).join('-')}`;
    this.readRepository.replaceSnapshot(readRecords, this.readViewRevision);
  }

  async readMatch(matchId) { return this.readRepository.getById(matchId); }

  async readProfile(personId) {
    const reference = await this.readRepository.profileReferenceFor(personId);
    const reader = new MatchReadApplication(bridgeAccess(), this.readRepository);
    return reader.profile({ principalId: 'synthetic-principal', sessionId: 'synthetic-session' }, reference, { period: 'all' });
  }

  async contributionsFor(personId) { return this.statisticsRepository.forPerson(personId); }
  async snapshot() { return this.importTransactions.snapshot(); }
}
