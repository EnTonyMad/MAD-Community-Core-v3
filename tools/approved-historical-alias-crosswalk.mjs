import { createHash } from 'node:crypto';

const OWNER_APPROVED = Object.freeze({
  directPairCount: 8,
  aliasPairCount: 23,
  totalPairCount: 31,
  aliasParticipantRows: 5398,
  targetLinkCount: 28,
  aliasDigest: '8d310afcad85a1e00de92f34a91c4c6d0d52551c54ad3bc5d0d93cae796b5c75',
  totalDigest: '36dc24a53e34915820d665830b661d2be3793f0f16d9bf310076a998c5f62081',
  targetLinksDigest: '44a529ce00e097e4e48ce79b6183fd421939e99924028fa5fed27a4fe94596ca',
  targetSubjectsDigest: '4e43a034f5b09313d0be08c87a0c9bfecbec07f9bc7264be2488e12d0aba1113',
  counts: Object.freeze({ linked: 5587, unresolved: 411, suppressed: 5, conflicts: 0 }),
});

const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');
const sortPairs = pairs => [...pairs].sort((left, right) => left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0);
const digestPairs = pairs => sha256(JSON.stringify(sortPairs(pairs)));
const digestSubjects = subjects => sha256(JSON.stringify([...subjects].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)));

const fail = (code, counts) => {
  const error = new Error('approved historical alias crosswalk mismatch');
  error.safeCheckpoint = Object.freeze({ code, ...counts });
  throw error;
};
const amount = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** Extend the target-derived crosswalk only with owner-committed whole-group aliases. */
export function buildOwnerApprovedHistoricalAliasCrosswalk(input, approved = OWNER_APPROVED) {
  const baseMap = new Map();
  for (const row of input.base.crosswalk) {
    if (typeof row.legacyMemberId !== 'string' || typeof row.currentPersonRef !== 'string') {
      fail('base_mapping_invalid', { baseRows: input.base.crosswalk.length });
    }
    const previous = baseMap.get(row.legacyMemberId);
    if (previous && previous !== row.currentPersonRef) fail('base_mapping_conflict', { baseRows: input.base.crosswalk.length });
    baseMap.set(row.legacyMemberId, row.currentPersonRef);
  }

  const suppressionKeys = new Set(input.suppressions.map(row => `${row.digestKind}:${row.subjectDigest}`));
  const isSuppressed = value => typeof value === 'string' && value.length > 0
    && suppressionKeys.has(`legacy-source-id:${sha256(value)}`);
  const groups = new Map();
  for (const participant of input.participants) {
    const memberId = typeof participant.member_id === 'string' ? participant.member_id : '';
    const steamId = typeof participant.steam_id64 === 'string' ? participant.steam_id64 : '';
    if (isSuppressed(memberId) || (steamId && suppressionKeys.has(`steam-id64:${sha256(steamId)}`))) continue;
    if (!memberId) continue;
    const group = groups.get(memberId) ?? [];
    group.push(participant);
    groups.set(memberId, group);
  }

  const rosterByMember = new Map();
  const rosterConflicts = new Set();
  for (const row of input.roster) {
    const memberId = typeof row.member_id === 'string' ? row.member_id : '';
    if (!memberId) continue;
    const previous = rosterByMember.get(memberId);
    if (previous && previous.steam_id64 !== row.steam_id64) rosterConflicts.add(memberId);
    else rosterByMember.set(memberId, row);
  }

  const targetPeopleBySteam = new Map();
  const targetPairs = [];
  for (const link of input.confirmedTargetLinks) {
    const refs = targetPeopleBySteam.get(link.subject) ?? new Set();
    refs.add(link.personRef);
    targetPeopleBySteam.set(link.subject, refs);
    targetPairs.push([link.subject, link.personRef]);
  }
  const targetSubjects = new Set(targetPeopleBySteam.keys());
  const uniqueTargetLinks = targetPeopleBySteam.size === input.confirmedTargetLinks.length;
  const targetLinksValid = uniqueTargetLinks
    && input.confirmedTargetLinks.every(link => typeof link.subject === 'string' && link.subject.length > 0
      && typeof link.personRef === 'string' && link.personRef.length > 0
      && typeof link.evidenceRef === 'string' && link.evidenceRef.length > 0);
  if (!targetLinksValid) fail('target_links_invalid', { targetLinks: input.confirmedTargetLinks.length, targetSubjects: targetSubjects.size });

  const targetPersonForSteam = steamId => {
    const refs = targetPeopleBySteam.get(steamId);
    return refs?.size === 1 ? [...refs][0] : undefined;
  };
  const rosterPersonForSteam = steamId => {
    const refs = new Set();
    for (const [memberId, row] of rosterByMember) {
      if (row.steam_id64 === steamId && baseMap.has(memberId) && !rosterConflicts.has(memberId)) refs.add(baseMap.get(memberId));
    }
    return refs.size === 1 ? [...refs][0] : undefined;
  };

  const directPairs = [];
  const aliases = [];
  let aliasParticipantRows = 0;
  let directEvidenceConflict = false;
  for (const [memberId, group] of groups) {
    const basePerson = baseMap.get(memberId);
    if (basePerson) {
      const roster = rosterByMember.get(memberId);
      const subject = roster?.steam_id64;
      if (rosterConflicts.has(memberId) || typeof subject !== 'string' || !subject
        || group.some(row => typeof row.steam_id64 === 'string' && row.steam_id64 && row.steam_id64 !== subject)) {
        directEvidenceConflict = true;
        continue;
      }
      const rosterPerson = rosterPersonForSteam(subject);
      const targetPerson = targetPersonForSteam(subject);
      if (!rosterPerson || !targetPerson || rosterPerson !== targetPerson || targetPerson !== basePerson) {
        directEvidenceConflict = true;
        continue;
      }
      directPairs.push([memberId, subject]);
      continue;
    }

    const steamValues = group.map(row => typeof row.steam_id64 === 'string' && row.steam_id64.length > 0 ? row.steam_id64 : null);
    const nonemptySteam = new Set(steamValues.filter(value => value !== null));
    if (nonemptySteam.size === 0) continue;
    if (steamValues.some(value => value === null) || nonemptySteam.size !== 1) {
      fail('alias_group_incomplete', { directPairs: directPairs.length, aliasPairs: aliases.length,
        aliasRows: aliasParticipantRows, targetLinks: targetSubjects.size });
    }
    const [subject] = nonemptySteam;
    const rosterPerson = rosterPersonForSteam(subject);
    const targetPerson = targetPersonForSteam(subject);
    if (!rosterPerson && !targetPerson) continue;
    if (!rosterPerson || !targetPerson || rosterPerson !== targetPerson) {
      fail('alias_target_conflict', { directPairs: directPairs.length, aliasPairs: aliases.length,
        aliasRows: aliasParticipantRows, targetLinks: targetSubjects.size });
    }
    aliases.push([memberId, subject]);
    aliasParticipantRows += group.length;
  }
  if (directEvidenceConflict) fail('direct_target_conflict', { directPairs: directPairs.length,
    aliasPairs: aliases.length, aliasRows: aliasParticipantRows, targetLinks: targetSubjects.size });

  const sortedDirectPairs = sortPairs(directPairs);
  const sortedAliasPairs = sortPairs(aliases);
  const allPairs = sortPairs([...sortedDirectPairs, ...sortedAliasPairs]);
  if (sortedDirectPairs.length !== approved.directPairCount || sortedAliasPairs.length !== approved.aliasPairCount
    || allPairs.length !== approved.totalPairCount || aliasParticipantRows !== approved.aliasParticipantRows) {
    fail('approved_pair_counts_mismatch', { directPairs: sortedDirectPairs.length, aliasPairs: sortedAliasPairs.length,
      totalPairs: allPairs.length, aliasRows: aliasParticipantRows, targetLinks: targetSubjects.size });
  }
  if (digestPairs(sortedAliasPairs) !== approved.aliasDigest || digestPairs(allPairs) !== approved.totalDigest) {
    fail('approved_subject_commitment_mismatch', { directPairs: sortedDirectPairs.length, aliasPairs: sortedAliasPairs.length,
      totalPairs: allPairs.length, aliasRows: aliasParticipantRows, targetLinks: targetSubjects.size });
  }
  if (targetSubjects.size !== approved.targetLinkCount || digestPairs(targetPairs) !== approved.targetLinksDigest
    || digestSubjects(targetSubjects) !== approved.targetSubjectsDigest) {
    fail('target_link_commitment_mismatch', { directPairs: sortedDirectPairs.length, aliasPairs: sortedAliasPairs.length,
      totalPairs: allPairs.length, aliasRows: aliasParticipantRows, targetLinks: targetSubjects.size });
  }

  const counts = {
    linked: input.baseCounts.linked + aliasParticipantRows,
    unresolved: input.baseCounts.unresolved - aliasParticipantRows,
    suppressed: input.baseCounts.suppressed,
    conflicts: input.baseCounts.conflicts,
  };
  if (counts.linked !== approved.counts.linked || counts.unresolved !== approved.counts.unresolved
    || counts.suppressed !== approved.counts.suppressed || counts.conflicts !== approved.counts.conflicts) {
    fail('approved_aggregate_mismatch', { directPairs: sortedDirectPairs.length, aliasPairs: sortedAliasPairs.length,
      aliasRows: aliasParticipantRows, linked: amount(counts.linked), unresolved: amount(counts.unresolved),
      suppressed: amount(counts.suppressed), conflicts: amount(counts.conflicts), targetLinks: targetSubjects.size });
  }

  const aliasRows = sortedAliasPairs.map(([legacyMemberId, subject]) => ({
    legacyMemberId,
    currentPersonRef: targetPersonForSteam(subject),
    basis: 'owner-approved-whole-group-steam-alias',
    legacyIdAlsoMatches: false,
  }));
  return Object.freeze({
    crosswalk: Object.freeze({
      crosswalk: Object.freeze([...input.base.crosswalk, ...aliasRows]),
      suppression: input.base.suppression,
    }),
    counts: Object.freeze(counts),
  });
}
