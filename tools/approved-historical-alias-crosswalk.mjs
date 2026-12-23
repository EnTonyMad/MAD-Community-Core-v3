import { createHash } from 'node:crypto';

const OWNER_APPROVED = Object.freeze({
  directPairCount: 8,
  aliasPairCount: 23,
  totalPairCount: 31,
  aliasParticipantRows: 5398,
  aliasDigest: '4fbee0f4821f63196de8f55c8d163336ca3ac1fb7e3cbb5b36ae53aa4a8686f1',
  totalDigest: '229d3345aaad2c68578f26e1268e9154911a63ee8e83bbf3503d95bf105b1663',
  counts: Object.freeze({ linked: 5587, unresolved: 411, suppressed: 5, conflicts: 0 }),
});

const fail = () => { throw new Error('approved historical alias crosswalk mismatch'); };
const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');
const sortPairs = pairs => [...pairs].sort((left, right) => left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0);
const digestPairs = pairs => sha256(JSON.stringify(sortPairs(pairs)));

/** Add only owner-committed participant aliases with whole-group Steam consistency and target readback. */
export function buildOwnerApprovedHistoricalAliasCrosswalk(input, approved = OWNER_APPROVED) {
  const baseMap = new Map();
  for (const row of input.base.crosswalk) {
    if (typeof row.legacyMemberId !== 'string' || typeof row.currentPersonRef !== 'string') fail();
    const previous = baseMap.get(row.legacyMemberId);
    if (previous && previous !== row.currentPersonRef) fail();
    baseMap.set(row.legacyMemberId, row.currentPersonRef);
  }

  const suppressionKeys = new Set(input.suppressions.map(row => `${row.digestKind}:${row.subjectDigest}`));
  const isSuppressed = value => typeof value === 'string' && value.length > 0
    && suppressionKeys.has(`legacy-source-id:${sha256(value)}`);
  const directPairsByMember = new Map();
  const groups = new Map();
  for (const participant of input.participants) {
    const memberId = typeof participant.member_id === 'string' ? participant.member_id : '';
    const steamId = typeof participant.steam_id64 === 'string' ? participant.steam_id64 : '';
    if (isSuppressed(memberId) || (steamId && suppressionKeys.has(`steam-id64:${sha256(steamId)}`))) continue;
    if (!memberId) continue;
    const directPerson = baseMap.get(memberId);
    if (directPerson) {
      directPairsByMember.set(memberId, directPerson);
      continue;
    }
    const group = groups.get(memberId) ?? [];
    group.push(participant);
    groups.set(memberId, group);
  }

  const rosterPeopleBySteam = new Map();
  for (const row of input.roster) {
    const memberId = typeof row.member_id === 'string' ? row.member_id : '';
    const steamId = typeof row.steam_id64 === 'string' ? row.steam_id64 : '';
    if (!memberId || !steamId || isSuppressed(memberId)
      || suppressionKeys.has(`steam-id64:${sha256(steamId)}`)) continue;
    const personRef = baseMap.get(memberId);
    if (!personRef) continue;
    const refs = rosterPeopleBySteam.get(steamId) ?? new Set();
    refs.add(personRef);
    rosterPeopleBySteam.set(steamId, refs);
  }

  const targetPeopleBySteam = new Map();
  for (const link of input.confirmedTargetLinks) {
    const refs = targetPeopleBySteam.get(link.subject) ?? new Set();
    refs.add(link.personRef);
    targetPeopleBySteam.set(link.subject, refs);
  }

  const aliases = [];
  let aliasParticipantRows = 0;
  for (const [memberId, group] of groups) {
    const steamValues = group.map(row => typeof row.steam_id64 === 'string' && row.steam_id64.length > 0 ? row.steam_id64 : null);
    const nonemptySteam = new Set(steamValues.filter(value => value !== null));
    if (nonemptySteam.size === 0) continue;
    if (steamValues.some(value => value === null) || nonemptySteam.size !== 1) fail();
    const [steamId] = nonemptySteam;
    const rosterRefs = rosterPeopleBySteam.get(steamId);
    const targetRefs = targetPeopleBySteam.get(steamId);
    if (!rosterRefs && !targetRefs) continue;
    if (!rosterRefs || !targetRefs || rosterRefs.size !== 1 || targetRefs.size !== 1) fail();
    const [rosterPerson] = rosterRefs;
    const [targetPerson] = targetRefs;
    if (rosterPerson !== targetPerson) fail();
    aliases.push([memberId, rosterPerson]);
    aliasParticipantRows += group.length;
  }

  const directPairs = sortPairs([...directPairsByMember].map(([memberId, personRef]) => [memberId, personRef]));
  const aliasPairs = sortPairs(aliases);
  const allPairs = sortPairs([...directPairs, ...aliasPairs]);
  if (directPairs.length !== approved.directPairCount || aliasPairs.length !== approved.aliasPairCount
    || allPairs.length !== approved.totalPairCount || aliasParticipantRows !== approved.aliasParticipantRows
    || digestPairs(aliasPairs) !== approved.aliasDigest || digestPairs(allPairs) !== approved.totalDigest) fail();

  const counts = {
    linked: input.baseCounts.linked + aliasParticipantRows,
    unresolved: input.baseCounts.unresolved - aliasParticipantRows,
    suppressed: input.baseCounts.suppressed,
    conflicts: input.baseCounts.conflicts,
  };
  if (counts.linked !== approved.counts.linked || counts.unresolved !== approved.counts.unresolved
    || counts.suppressed !== approved.counts.suppressed || counts.conflicts !== approved.counts.conflicts) fail();

  const aliasRows = aliasPairs.map(([legacyMemberId, currentPersonRef]) => ({
    legacyMemberId,
    currentPersonRef,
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
