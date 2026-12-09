/** Pure match and ingestion identity rules. This module does not implement persistence or a statistical pipeline. */

export type StableId = string & { readonly __stableId: unique symbol };
export type SourceRecordKey = string & { readonly __sourceRecordKey: unique symbol };
export type ReceiptKey = string & { readonly __receiptKey: unique symbol };
export type ProcessingKey = string & { readonly __processingKey: unique symbol };
export type PayloadDigest = `sha256:${string}`;

export type SourceRecordIdentity = {
  sourceId: string;
  sourceRecordId: string;
};

export type SourceReceiptIdentity = SourceRecordIdentity & {
  /** Upstream revision. It is independent of both payload digest and MAD IDs. */
  sourceRecordVersion: string | null;
  /** Digest of exact received bytes; it is not an entity ID or a truth claim. */
  payloadDigest: PayloadDigest;
  reliableVersion: boolean;
};

export type ReceiptSelector =
  | { kind: 'version'; sourceRecordVersion: string }
  | { kind: 'digest'; payloadDigest: PayloadDigest };

export function sourceRecordKey(identity: SourceRecordIdentity): SourceRecordKey {
  return JSON.stringify([identity.sourceId, identity.sourceRecordId]) as SourceRecordKey;
}

export function receiptSelector(input: SourceReceiptIdentity): ReceiptSelector {
  if (input.reliableVersion && input.sourceRecordVersion !== null) {
    return { kind: 'version', sourceRecordVersion: input.sourceRecordVersion };
  }
  return { kind: 'digest', payloadDigest: input.payloadDigest };
}

export function receiptKey(input: SourceReceiptIdentity): ReceiptKey {
  const selector = receiptSelector(input);
  return JSON.stringify([input.sourceId, input.sourceRecordId, selector.kind, selector.kind === 'version' ? selector.sourceRecordVersion : selector.payloadDigest]) as ReceiptKey;
}

export type ProcessingVersions = {
  formatVersion: string;
  schemaVersion: string;
  parserVersion: string;
  normalizerVersion: string;
  semanticInputsVersion: string;
};

/** Processing key is distinct from record key, upstream version, digest, receipt ID, and canonical match ID. */
export function processingKey(receiptId: StableId, digest: PayloadDigest, versions: ProcessingVersions): ProcessingKey {
  return JSON.stringify([
    receiptId,
    digest,
    versions.formatVersion,
    versions.schemaVersion,
    versions.parserVersion,
    versions.normalizerVersion,
    versions.semanticInputsVersion,
  ]) as ProcessingKey;
}

export type ReceiptDisposition =
  | { status: 'new'; receiptKey: ReceiptKey; reason: 'first-delivery' | 'new-digest-candidate' }
  | { status: 'repeat'; receiptId: StableId; disposition: string }
  | { status: 'conflict'; receiptId: StableId; reason: 'same-receipt-key-different-digest'; incomingDigest: PayloadDigest; acceptedDigest: PayloadDigest };

export type ExistingReceipt = {
  key: ReceiptKey;
  receiptId: StableId;
  payloadDigest: PayloadDigest;
  disposition: string;
};

/** Pure decision only: a persistence adapter must enforce the lookup/insert atomically and durably. */
export function assessReceiptDelivery(
  incoming: SourceReceiptIdentity,
  existingByKey: readonly ExistingReceipt[],
): ReceiptDisposition {
  const key = receiptKey(incoming);
  const existing = existingByKey.find(receipt => receipt.key === key);
  if (existing) {
    if (existing.payloadDigest === incoming.payloadDigest) {
      return { status: 'repeat', receiptId: existing.receiptId, disposition: existing.disposition };
    }
    return {
      status: 'conflict', receiptId: existing.receiptId, reason: 'same-receipt-key-different-digest',
      incomingDigest: incoming.payloadDigest, acceptedDigest: existing.payloadDigest,
    };
  }
  const sameRecordExists = existingByKey.some(receipt => {
    // Keys are JSON tuples; compare the independent (source, source record) prefix.
    const prior = JSON.parse(receipt.key) as unknown[];
    return prior[0] === incoming.sourceId && prior[1] === incoming.sourceRecordId;
  });
  return { status: 'new', receiptKey: key, reason: sameRecordExists ? 'new-digest-candidate' : 'first-delivery' };
}

export type EvidenceValue<T> =
  | { status: 'confirmed'; value: T; evidenceRef: string }
  | { status: 'unknown' }
  | { status: 'conflicted' };

export type MatchParticipant = {
  /** A person ID is countable only with confirmed identity; nicknames are not represented here. */
  personId: string | null;
  identityStatus: 'confirmed' | 'unknown' | 'conflicted';
  identityEvidenceRef: string | null;
  teamId: string | null;
  teamAssignment: 'confirmed' | 'unknown' | 'conflicted';
  teamEvidenceRef: string | null;
  membershipAtMatch: 'confirmed' | 'not_member' | 'unknown' | 'conflicted';
  membershipEvidenceRef: string | null;
};

export type TeamStructure = readonly { teamId: string; rosterSize: number }[];

export type VerifiedOutcome = 'win' | 'draw' | 'loss' | 'unknown' | 'conflicted';
export type MatchAssessment = {
  madMatch: 'confirmed' | 'not_confirmed';
  outcome: VerifiedOutcome;
  completeness: 'complete' | 'incomplete';
  statistics: 'eligible' | 'excluded' | 'partial' | 'unknown' | 'conflicted';
  reasons: readonly string[];
};

export function assessMatch(input: {
  format: EvidenceValue<string>;
  teams: EvidenceValue<TeamStructure>;
  participants: readonly MatchParticipant[];
  outcome: VerifiedOutcome;
  completeness: 'complete' | 'incomplete';
  concession: boolean;
}): MatchAssessment {
  const confirmedTeamsByPerson = new Map<string, Set<string>>();
  for (const participant of input.participants) {
    if (participant.personId !== null && participant.identityStatus === 'confirmed'
      && participant.teamId !== null && participant.teamAssignment === 'confirmed'
      && participant.membershipAtMatch === 'confirmed'
      && participant.identityEvidenceRef && participant.teamEvidenceRef && participant.membershipEvidenceRef) {
      const teams = confirmedTeamsByPerson.get(participant.personId) ?? new Set<string>();
      teams.add(participant.teamId);
      confirmedTeamsByPerson.set(participant.personId, teams);
    }
  }
  const confirmedMadByTeam = new Map<string, Set<string>>();
  for (const [personId, teams] of confirmedTeamsByPerson) {
    // A repeated participant counts once; a person assigned to multiple teams is unresolved.
    if (teams.size !== 1) continue;
    const teamId = [...teams][0]!;
    const people = confirmedMadByTeam.get(teamId) ?? new Set<string>();
    people.add(personId);
    confirmedMadByTeam.set(teamId, people);
  }
  const madMatch = [...confirmedMadByTeam.values()].some(people => people.size >= 2) ? 'confirmed' : 'not_confirmed';
  const reasons: string[] = [];
  if (madMatch !== 'confirmed') reasons.push('minimum-two-confirmed-members-same-team-not-met');
  if (input.concession) reasons.push('concession-excluded-from-game-statistics');
  if (input.outcome === 'unknown') reasons.push('outcome-unknown');
  if (input.outcome === 'conflicted') reasons.push('outcome-conflicted');

  let formatState: 'valid' | 'excluded' | 'unknown' | 'conflicted' = 'valid';
  if (input.format.status === 'unknown') formatState = 'unknown';
  else if (input.format.status === 'conflicted') formatState = 'conflicted';
  else if (!input.format.evidenceRef) formatState = 'conflicted';
  else if (input.format.value !== 'CS2') formatState = 'excluded';

  let teamState: 'valid' | 'excluded' | 'unknown' | 'conflicted' = 'valid';
  const declaredTeams = input.teams.status === 'confirmed' ? input.teams.value : [];
  if (input.teams.status === 'unknown') teamState = 'unknown';
  else if (input.teams.status === 'conflicted') teamState = 'conflicted';
  else if (!input.teams.evidenceRef) teamState = 'conflicted';
  else {
    const teamIds = declaredTeams.map(team => team.teamId);
    const uniqueTeamIds = new Set(teamIds);
    if (declaredTeams.some(team => !team.teamId || !Number.isInteger(team.rosterSize) || team.rosterSize < 1)
      || uniqueTeamIds.size !== declaredTeams.length) teamState = 'conflicted';
    else if (declaredTeams.length === 0 || declaredTeams.length === 1) teamState = 'conflicted';
    else if (declaredTeams.length !== 2 || declaredTeams.some(team => team.rosterSize !== 5)) teamState = 'excluded';

    const knownTeamIds = new Set(teamIds);
    const assigned = input.participants.filter(participant => participant.teamAssignment === 'confirmed');
    if (assigned.some(participant => participant.teamId === null || !knownTeamIds.has(participant.teamId))) teamState = 'conflicted';
    if (assigned.some(participant => !participant.teamEvidenceRef)) teamState = 'conflicted';
    if (input.participants.some(participant => participant.teamAssignment === 'conflicted')) teamState = 'conflicted';
    if (input.completeness === 'complete' && input.participants.some(participant => participant.teamAssignment !== 'confirmed')) {
      if (teamState === 'valid') teamState = 'unknown';
    }

    const personRows = new Map<string, number>();
    for (const participant of assigned) {
      if (participant.personId !== null && participant.identityStatus === 'confirmed') {
        personRows.set(participant.personId, (personRows.get(participant.personId) ?? 0) + 1);
      }
    }
    if ([...personRows.values()].some(count => count > 1)) teamState = 'conflicted';

    if (teamState === 'valid') {
      for (const team of declaredTeams) {
        const observedCount = assigned.filter(participant => participant.teamId === team.teamId).length;
        if (observedCount > team.rosterSize || (input.completeness === 'complete' && observedCount !== team.rosterSize)) {
          teamState = 'conflicted';
          break;
        }
      }
    }
  }

  if (formatState === 'excluded' || teamState === 'excluded') reasons.push('not-confirmed-cs2-5x5-scope');
  if (formatState === 'unknown' || teamState === 'unknown') reasons.push('format-or-team-structure-unknown');
  if (formatState === 'conflicted' || teamState === 'conflicted') reasons.push('format-or-team-structure-conflicted');

  let statistics: MatchAssessment['statistics'];
  if (input.concession) statistics = 'excluded';
  else if (formatState === 'conflicted' || teamState === 'conflicted' || input.outcome === 'conflicted') statistics = 'conflicted';
  else if (madMatch !== 'confirmed' || formatState === 'excluded' || teamState === 'excluded') statistics = 'excluded';
  else if (formatState === 'unknown' || teamState === 'unknown') statistics = 'unknown';
  else if (input.outcome === 'unknown') statistics = 'unknown';
  else statistics = input.completeness === 'complete' ? 'eligible' : 'partial';
  return { madMatch, outcome: input.outcome, completeness: input.completeness, statistics, reasons };
}

export type MatchLinkEvidence =
  | { kind: 'exact-source-record' }
  | { kind: 'confirmed-upstream-match-id'; value: string; semantics: 'same-real-match' }
  | { kind: 'reviewed-match-evidence'; evidenceRef: string; decision: 'confirmed' }
  | { kind: 'similarity-only'; features: readonly string[] };

export type SourceAssociation = {
  sourceId: string;
  sourceRecordId: string;
  matchId: StableId;
  decision: 'accepted';
};

export type AssociationDecision =
  | { status: 'associated'; association: SourceAssociation; idempotent: boolean }
  | { status: 'quarantine'; reason: 'insufficient-match-evidence' }
  | { status: 'conflict'; reason: 'source-record-already-associated' };

/** A new canonical ID is supplied by an ID port; it is never derived from source, nickname, fingerprint, or digest. */
export function associateSourceRecord(input: {
  source: SourceRecordIdentity;
  proposedMatchId: StableId;
  evidence: MatchLinkEvidence;
  existing: readonly SourceAssociation[];
}): AssociationDecision {
  const prior = input.existing.find(association => association.sourceId === input.source.sourceId && association.sourceRecordId === input.source.sourceRecordId);
  if (prior) {
    if (prior.matchId === input.proposedMatchId) return { status: 'associated', association: prior, idempotent: true };
    return { status: 'conflict', reason: 'source-record-already-associated' };
  }
  const sufficient = input.evidence.kind === 'exact-source-record'
    ? false
    : (input.evidence.kind === 'confirmed-upstream-match-id' && input.evidence.value.length > 0 && input.evidence.semantics === 'same-real-match')
      || (input.evidence.kind === 'reviewed-match-evidence' && input.evidence.evidenceRef.length > 0 && input.evidence.decision === 'confirmed');
  if (!sufficient) return { status: 'quarantine', reason: 'insufficient-match-evidence' };
  return {
    status: 'associated', idempotent: false,
    association: { sourceId: input.source.sourceId, sourceRecordId: input.source.sourceRecordId, matchId: input.proposedMatchId, decision: 'accepted' },
  };
}

export function createCanonicalMatch(createOpaqueId: () => StableId): { matchId: StableId } {
  return { matchId: createOpaqueId() };
}
