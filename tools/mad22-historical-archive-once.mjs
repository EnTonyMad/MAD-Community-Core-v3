import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createOwnerLabelEventFromVerifiedDispatch, createOwnerLabelRecoveryEventFromVerifiedDispatch,
  fetchPinnedPullRequest, fetchPinnedRecoveryPullRequest, filterHistoricalParticipants, formatGitHubReadDiagnostics,
  formatHistoricalOperatorFailure, hasSuccessfulPinnedCi, hasSuccessfulPinnedRecoveryCi, hasValidPinnedSnapshotIntegrity,
  isAuthorizedDispatchContext, isAuthorizedRecoveryDispatchContext, isPinnedOpenDraftPullRequest,
  isPinnedOpenDraftRecoveryPullRequest, OPERATOR_PIN, RECOVERY_OPERATOR_PIN, verifyPinnedRecoverySources,
  verifyPinnedSourceBytes, verifyTrustedRunnerBundle } from './historical-archive-owner-guard.mjs';
import { buildOwnerApprovedHistoricalAliasCrosswalk } from './approved-historical-alias-crosswalk.mjs';
import { createRecoveryCommitment, deriveRecoveryPairs, preserveRecoverySourceFacts, verifyOriginalReceiptCommitments }
  from './historical-identity-recovery-plan.mjs';

const fail = () => { throw new Error('historical archive operator preflight failed'); };
const sha256 = value => createHash('sha256').update(value).digest('hex');
const confirmed = (value, evidenceRef) => ({ status: 'confirmed', value, evidenceRef });
const unknown = Object.freeze({ status: 'unknown' });
const sourceId = `EnTonyMad/MAD-Community-Core@${OPERATOR_PIN.sourceCommit}/${OPERATOR_PIN.sourcePath}`;
const runnerRoot = resolve(process.cwd(), 'tools/trusted-historical-runner/bundle');

function ensure(condition) { if (!condition) fail(); }

const operatorChecks = {
  dispatch_context_verified: false,
  pinned_pr_verified: false,
  exact_ci_verified: false,
  trusted_bundle_verified: false,
  recovery_source_commitment_verified: false,
  pinned_snapshot_verified: false,
  snapshot_structure_valid: false,
  cloudflare_target_verified: false,
  remote_binding_initialized: false,
  recovery_gate_open: false,
  suppression_valid: false,
  canonical_crosswalk_valid: false,
  receipts_preflight_valid: false,
  admission_verified: false,
  import_complete: false,
  receipt_readback_valid: false,
  position_readback_valid: false,
};
let operatorStage = 'trusted_bundle';

async function fetchPinnedSnapshot(filePath, onPinnedBytesVerified = () => {}, onStructureVerified = () => {}) {
  ensure(typeof filePath === 'string' && basename(filePath) === 'snapshot.json');
  const resolvedFilePath = resolve(filePath);
  const tempRoot = resolve(process.env.RUNNER_TEMP || tmpdir());
  const relativePath = relative(tempRoot, resolvedFilePath);
  const relativeDirectory = dirname(relativePath);
  ensure(relativeDirectory.startsWith('mad22-pinned-source-') && !relativeDirectory.includes(sep)
    && basename(relativePath) === 'snapshot.json' && !relativePath.startsWith('..') && !isAbsolute(relativePath));
  const fileInfo = await stat(resolvedFilePath);
  ensure(fileInfo.isFile() && (fileInfo.mode & 0o077) === 0);
  const bytes = await readFile(resolvedFilePath);
  ensure(await verifyPinnedSourceBytes(bytes));
  onPinnedBytesVerified();
  let snapshot;
  try { snapshot = JSON.parse(bytes.toString('utf8')); } catch { fail(); }
  const tables = snapshot?.tables;
  ensure(hasValidPinnedSnapshotIntegrity(snapshot)
    && tables && Array.isArray(tables.mad_roster) && Array.isArray(tables.matches)
    && Array.isArray(tables.match_participants) && Array.isArray(tables.match_source_refs)
    && Array.isArray(tables.match_provenance));
  ensure(tables.matches.length === 2433 && tables.match_participants.length === 6003
    && tables.match_source_refs.length === 2447 && tables.match_provenance.length === 244);
  onStructureVerified();
  return { snapshot, tables };
}

async function verifyCloudflareTarget() {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  ensure(typeof token === 'string' && token.length > 0 && /^[a-f0-9]{32}$/i.test(accountId ?? ''));
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database?name=${OPERATOR_PIN.targetName}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  ensure(response.ok);
  const body = await response.json();
  const rows = Array.isArray(body?.result) ? body.result.filter(row => row?.name === OPERATOR_PIN.targetName) : [];
  ensure(body?.success === true && rows.length === 1 && rows[0]?.uuid === OPERATOR_PIN.targetId);
  return accountId;
}

async function assertTrustedRunnerBundle() {
  ensure(await verifyTrustedRunnerBundle(process.cwd()));
}

function recoveryDispatchContext() {
  return {
    actorId: process.env.MAD22_CONTEXT_ACTOR_ID, actor: process.env.MAD22_CONTEXT_ACTOR,
    repositoryId: process.env.MAD22_CONTEXT_REPOSITORY_ID, repository: process.env.MAD22_CONTEXT_REPOSITORY,
    ref: process.env.MAD22_CONTEXT_REF, triggeringActor: process.env.MAD22_CONTEXT_TRIGGERING_ACTOR,
    workflowSha: process.env.MAD22_WORKFLOW_SHA,
  };
}

async function runRecoveryOperator() {
  ensure(process.env.MAD22_RECOVERY_SCOPE_COMMITMENT === RECOVERY_OPERATOR_PIN.scopeCommitment);
  const apply = process.env.MAD22_MODE === 'recovery-apply';
  ensure(apply || process.env.MAD22_MODE === 'recovery-dry-run');
  ensure(apply ? /^[a-f0-9]{64}$/.test(process.env.MAD22_RECOVERY_PLAN_DIGEST ?? '')
    : (process.env.MAD22_RECOVERY_PLAN_DIGEST ?? '') === '');
  // Full-mode bundle remains unchanged. Recovery code executes only from the trusted main
  // workflow checkout; recovery remains unavailable until both the PR CI SHA and the
  // separately pinned integrated-main source commitment are present.
  await assertTrustedRunnerBundle();
  ensure(await verifyPinnedRecoverySources(process.cwd()));
  const context = recoveryDispatchContext();
  ensure(isAuthorizedRecoveryDispatchContext(context));
  ensure(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() === context.workflowSha);
  operatorChecks.dispatch_context_verified = true;
  operatorChecks.recovery_source_commitment_verified = true;
  const verifiedPr = await fetchPinnedRecoveryPullRequest();
  ensure(isPinnedOpenDraftRecoveryPullRequest(verifiedPr));
  operatorChecks.pinned_pr_verified = true;
  ensure(await hasSuccessfulPinnedRecoveryCi(verifiedPr.head.sha));
  operatorChecks.exact_ci_verified = true;
  delete process.env.MAD22_GITHUB_READ_TOKEN;
  const event = createOwnerLabelRecoveryEventFromVerifiedDispatch(context, verifiedPr);
  ensure(event);

  const { tables } = await fetchPinnedSnapshot(process.env.MAD22_SNAPSHOT_FILE,
    () => { operatorChecks.pinned_snapshot_verified = true; },
    () => { operatorChecks.snapshot_structure_valid = true; });
  const accountId = await verifyCloudflareTarget();
  operatorChecks.cloudflare_target_verified = true;
  const directory = await mkdtemp(join(tmpdir(), 'mad-historical-recovery-once-'));
  let platform;
  try {
    await buildWranglerConfig(directory, accountId);
    const require = createRequire(new URL('../package.json', import.meta.url));
    const wrangler = require('wrangler');
    platform = await wrangler.getPlatformProxy({ configPath: join(directory, 'wrangler.toml'), remoteBindings: true, envFiles: [] });
    const database = platform?.env?.DB;
    ensure(database && typeof database.prepare === 'function' && typeof database.batch === 'function');
    operatorChecks.remote_binding_initialized = true;

    // Recovery imports the already-integrated main sources, never the PR checkout. The
    // exact main SHA and reviewed PR SHA are independently pinned by the workflow guard.
    const sourceModule = path => import(`${pathToFileURL(resolve(process.cwd(), path)).href}?recovery=${context.workflowSha}`);
    const [crosswalkOps, communityReaders, runnerOps, normalizerOps, admissionOps, importOps] = await Promise.all([
      sourceModule('apps/api/src/ops/legacy-target-crosswalk.ts'),
      sourceModule('modules/community/src/persistence/d1-steam-readers.ts'),
      sourceModule('apps/api/src/ops/d1-historical-archive-runner.ts'),
      sourceModule('apps/api/src/ops/legacy-snapshot-source-normalizer.ts'),
      sourceModule('apps/api/src/ops/owner-label-historical-admission.ts'),
      sourceModule('modules/matches/src/persistence/historical-import-repository.ts'),
    ]);

    operatorStage = 'recovery_gate';
    const recoveryGateState = await crosswalkOps.readD1HistoricalRecoveryGate(database);
    ensure(recoveryGateState === 'open');
    operatorChecks.recovery_gate_open = true;
    const confirmed = communityReaders.createD1SteamCommunityReaders(database);
    operatorStage = 'suppression';
    const suppressions = await crosswalkOps.readD1HistoricalSuppressionDigests(database);
    ensure(suppressions.length === 6);
    operatorChecks.suppression_valid = true;
    const roster = tables.mad_roster.filter(row => row?.status === 'active')
      .map(row => ({ member_id: row.member_id, steam_id64: row.steam_id64 }));
    const steamSubjects = new Set();
    for (const row of roster) {
      if (!row.member_id || !row.steam_id64) continue;
      if (suppressions.some(item => (item.digestKind === 'legacy-source-id' && item.subjectDigest === sha256(row.member_id))
        || (item.digestKind === 'steam-id64' && item.subjectDigest === sha256(row.steam_id64)))) continue;
      steamSubjects.add(row.steam_id64);
    }
    const confirmedLinks = [];
    let conflictedTargetLinks = 0;
    for (const subject of steamSubjects) {
      const link = await confirmed.accountLinks.resolveConfirmed({ provider: 'steam', subject, at: Date.now() });
      if (link.status === 'confirmed') confirmedLinks.push({ subject, personRef: link.personRef, evidenceRef: link.evidenceRef });
      else if (link.status === 'conflicted') conflictedTargetLinks += 1;
    }
    const filtered = filterHistoricalParticipants(tables.match_participants, roster, suppressions);
    ensure(filtered.conflicts === 0);
    operatorStage = 'canonical_crosswalk';
    const base = await crosswalkOps.deriveTargetConfirmedCrosswalk({
      sourceSha256: OPERATOR_PIN.sourceSha256, roster,
      participants: tables.match_participants.map(row => ({ match_id: row.match_id, member_id: row.member_id, steam_id64: row.steam_id64 })),
      confirmedTargetLinks: confirmedLinks, suppressions,
    });
    ensure(conflictedTargetLinks === 0 && base.crosswalk.suppression.length === 6
      && filtered.suppressedCount === base.counts.suppressed);
    const approved = buildOwnerApprovedHistoricalAliasCrosswalk({ base: base.crosswalk, baseCounts: base.counts,
      roster, participants: tables.match_participants, confirmedTargetLinks: confirmedLinks, suppressions });
    ensure(crosswalkOps.matchesApprovedHistoricalAggregates(approved.counts));
    operatorChecks.canonical_crosswalk_valid = true;

    const source = admissionOps.PINNED_HISTORICAL_SOURCE;
    const oldReceiptsResult = await database.prepare(`SELECT source_record_id AS sourceRecordId,
        payload_digest AS payloadDigest, disposition FROM match_import_receipts
      WHERE source_id = ? AND disposition = 'quarantined' ORDER BY source_record_id`).bind(source.sourceId).all();
    ensure(oldReceiptsResult?.success === true && Array.isArray(oldReceiptsResult.results)
      && verifyOriginalReceiptCommitments(oldReceiptsResult.results));
    const oldReceiptById = new Map(oldReceiptsResult.results.map(row => [row.sourceRecordId, row.payloadDigest]));
    const existingAssociationsResult = await database.prepare(`SELECT source_record_id AS sourceRecordId,
        match_id AS matchId, source_record_version AS sourceRecordVersion, payload_digest AS payloadDigest
      FROM match_source_associations WHERE source_id = ?`).bind(source.sourceId).all();
    ensure(existingAssociationsResult?.success === true && Array.isArray(existingAssociationsResult.results));
    const existingAssociations = new Map(existingAssociationsResult.results.map(row => [row.sourceRecordId, row]));
    const existingMemberIds = new Set(approved.crosswalk.crosswalk.map(row => row.legacyMemberId));
    const pairs = deriveRecoveryPairs(filtered.safeParticipants, existingMemberIds, suppressions);
    ensure(pairs.length === 5);
    const recoveryPersonByMember = new Map(pairs.map(([memberId, steam]) => [memberId,
      `historical-only:${sha256(`mad22-historical-person-v1:${steam}`)}`]));
    const recoveryPersonRefs = [...recoveryPersonByMember.values()];
    for (const [, steam] of pairs) {
      const existingLink = await confirmed.accountLinks.resolveConfirmed({ provider: 'steam', subject: steam, at: Date.now() });
      ensure(existingLink.status === 'unknown');
    }
    const recoveryRefJson = JSON.stringify(recoveryPersonRefs);
    const recoverySteamJson = JSON.stringify(pairs.map(([, steam]) => steam));
    const existingIdentityUse = await database.prepare(`SELECT
        (SELECT COUNT(*) FROM community_roster_members WHERE person_ref IN (SELECT value FROM json_each(?))) AS rosterCount,
        (SELECT COUNT(*) FROM community_external_account_links
          WHERE person_ref IN (SELECT value FROM json_each(?)) OR subject IN (SELECT value FROM json_each(?))) AS accountLinkCount,
        (SELECT COUNT(*) FROM match_opaque_references
          WHERE entity_id IN (SELECT value FROM json_each(?)) OR reference IN (SELECT value FROM json_each(?))) AS opaqueProfileCount`)
      .bind(recoveryRefJson, recoveryRefJson, recoverySteamJson, recoveryRefJson, recoveryRefJson)
      .first();
    ensure(existingIdentityUse && Number(existingIdentityUse.rosterCount) === 0
      && Number(existingIdentityUse.accountLinkCount) === 0 && Number(existingIdentityUse.opaqueProfileCount) === 0);
    const recoveryCrosswalk = { ...approved.crosswalk, crosswalk: [...approved.crosswalk.crosswalk,
      ...pairs.map(([legacyMemberId, steam]) => ({ legacyMemberId,
        currentPersonRef: recoveryPersonByMember.get(legacyMemberId), basis: 'owner-approved-historical-only-recovery',
        legacyIdAlsoMatches: false }))] };
    const recoveryProjection = await normalizerOps.projectPinnedLegacySnapshot(snapshotTables(tables, filtered.safeParticipants),
      recoveryCrosswalk, OPERATOR_PIN.sourceSha256, source.sourceId);
    ensure(recoveryProjection.quarantine.length === 0 && recoveryProjection.suppressedParticipants === 0);
    const normalizedById = new Map(recoveryProjection.matches.map(row => [row.sourceRecordId, row]));
    const sourceMatchById = new Map(tables.matches.map(row => [row.id, row]));
    const canonicalKeyCounts = new Map();
    for (const row of tables.matches) if (typeof row.canonical_key === 'string' && row.canonical_key.trim()) {
      canonicalKeyCounts.set(row.canonical_key, (canonicalKeyCounts.get(row.canonical_key) ?? 0) + 1);
    }
    const rawPeopleByMatch = new Map();
    for (const participant of filtered.safeParticipants) {
      const rows = rawPeopleByMatch.get(participant.match_id) ?? [];
      rows.push(participant);
      rawPeopleByMatch.set(participant.match_id, rows);
    }
    const versions = Object.freeze({ formatVersion: 'mad22-snapshot-v1', schemaVersion: 'mad3-historical-recovery-v1',
      parserVersion: `pinned-${OPERATOR_PIN.sourceCommit}`, normalizerVersion: 'owner-committed-historical-identity-v1',
      semanticInputsVersion: 'archive-only-unknown-eligibility-v1' });
    const recoveryInputs = [];
    const recoveryEntries = [];
    const held = [];
    let newlyResolvedParticipations = 0;
    let permittedSourceParticipations = 0;
    const expectedSuppressionPairs = suppressions.map(row => [row.digestKind, row.subjectDigest])
      .sort((left, right) => left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : left[1] < right[1] ? -1 : left[1] > right[1] ? 1 : 0);

    for (const [recordId, priorDigest] of oldReceiptById) {
      const sourceMatch = sourceMatchById.get(recordId);
      const normalized = normalizedById.get(recordId);
      ensure(sourceMatch && normalized && typeof sourceMatch.canonical_key === 'string' && sourceMatch.canonical_key.trim());
      const rawPeople = rawPeopleByMatch.get(recordId) ?? [];
      const recoveryPeople = rawPeople.filter(person => recoveryPersonByMember.has(person.member_id ?? ''));
      const mappedIds = rawPeople.map(person => recoveryPersonByMember.get(person.member_id ?? '')
        ?? approved.crosswalk.crosswalk.find(row => row.legacyMemberId === person.member_id)?.currentPersonRef ?? null);
      const duplicatePerson = mappedIds.some((id, index) => id !== null && mappedIds.indexOf(id) !== index);
      const canonicalConflict = canonicalKeyCounts.get(sourceMatch.canonical_key) !== 1;
      const unresolved = mappedIds.some(id => id === null);
      if (canonicalConflict || duplicatePerson || unresolved) {
        const heldCanonical = await database.prepare('SELECT revision FROM match_canonical_records WHERE match_id = ?')
          .bind(sourceMatch.canonical_key).first();
        ensure(!existingAssociations.has(recordId) && !heldCanonical);
        held.push([recordId, sourceMatch.canonical_key, priorDigest]);
        continue;
      }
      ensure(recoveryPeople.length > 0 && normalized.participants.length === rawPeople.length);
      const canonicalMatchId = sourceMatch.canonical_key;
      const currentAssociation = existingAssociations.get(recordId);
      const currentCanonical = await database.prepare('SELECT revision FROM match_canonical_records WHERE match_id = ?')
        .bind(canonicalMatchId).first();
      const recoveryVersionPrefix = `recovery-v1:sha256:${RECOVERY_OPERATOR_PIN.scopeCommitment}`;
      const existingRecoveryReceipt = await database.prepare(`SELECT payload_digest AS payloadDigest FROM match_import_receipts
        WHERE source_id = ? AND source_record_id = ? AND source_record_version = ? AND disposition IN ('accepted','incomplete')`)
        .bind(source.sourceId, recordId, recoveryVersionPrefix).first();
      if (currentAssociation || currentCanonical) {
        ensure(currentAssociation && currentCanonical && existingRecoveryReceipt
          && currentAssociation.matchId === canonicalMatchId
          && currentAssociation.sourceRecordVersion === recoveryVersionPrefix
          && currentAssociation.payloadDigest === existingRecoveryReceipt.payloadDigest
          && existingRecoveryReceipt.payloadDigest === normalized.payloadDigest
          && currentCanonical.revision === normalized.payloadDigest);
      }
      const peopleMap = new Map(approved.crosswalk.crosswalk.map(row => [row.legacyMemberId, row.currentPersonRef]));
      for (const [memberId, personRef] of recoveryPersonByMember) peopleMap.set(memberId, personRef);
      const input = createImportInput(normalized, canonicalMatchId, peopleMap, 'accepted', versions, true);
      // Bind the new reliable recovery version before canonical projection. The initial
      // input deliberately has no admission until the complete scope is verified below.
      ensure(input.identity.payloadDigest !== priorDigest);
      input.identity = { ...input.identity, sourceRecordVersion: recoveryVersionPrefix };
      input.recoveryGuard = { scopeDigest: `sha256:${RECOVERY_OPERATOR_PIN.scopeCommitment}`,
        priorQuarantinedPayloadDigest: priorDigest, expectedSuppressionPairs };
      recoveryInputs.push(input);
      newlyResolvedParticipations += recoveryPeople.length;
      permittedSourceParticipations += input.observed.participants.length;
      recoveryEntries.push({ sourceRecordId: recordId, canonicalKey: canonicalMatchId,
        priorQuarantinedPayloadDigest: priorDigest, recoveryPayloadDigest: input.identity.payloadDigest });
    }
    ensure(recoveryInputs.length === 392 && held.length === 5 && newlyResolvedParticipations === 408
      && permittedSourceParticipations === 1015);
    const commitment = createRecoveryCommitment({ snapshotSha256: OPERATOR_PIN.sourceSha256,
      targetId: RECOVERY_OPERATOR_PIN.targetId, pairs, entries: recoveryEntries, held });
    ensure(commitment.scope === RECOVERY_OPERATOR_PIN.scopeCommitment);
    const planDigest = commitment.planDigest;
    const planRecords = recoveryEntries.map(row => ({ sourceRecordId: row.sourceRecordId,
      payloadDigest: row.recoveryPayloadDigest, priorQuarantinedPayloadDigest: row.priorQuarantinedPayloadDigest,
      canonicalMatchId: row.canonicalKey }));
    operatorChecks.receipts_preflight_valid = true;
    const preflight = { sourceSha256: OPERATOR_PIN.sourceSha256, sourceGitBlob: OPERATOR_PIN.sourceBlob,
      successfulCi: { headSha: verifiedPr.head.sha, conclusion: 'success' }, target: admissionOps.PINNED_ARCHIVE_TARGET,
      recoveryGateState: 'open', suppressionRecordCount: suppressions.length,
      crosswalk: approved, recoveryScopeDigest: `sha256:${commitment.scope}`, recoveryRecords: planRecords };
    const admissions = admissionOps.createOwnerLabelHistoricalAdmissionPort(event, async () => preflight);
    for (const [index, record] of planRecords.entries()) {
      const recoveryAdmission = await admissions.readRecoveryAdmission({ sourceId: source.sourceId,
        scopeDigest: `sha256:${commitment.scope}`, ...record });
      ensure(recoveryAdmission?.allowed === true);
      const input = recoveryInputs[index];
      const normalized = normalizedById.get(record.sourceRecordId);
      ensure(input.identity.sourceRecordId === record.sourceRecordId && normalized);
      // The existing static projector denies unadmitted input. Use only the independently
      // issued exact per-record admission, after the deterministic scope commitment matches.
      const admittedInput = { ...input, admission: recoveryAdmission };
      const canonicalPreflight = importOps.preflightHistoricalImport(admittedInput);
      ensure(canonicalPreflight.disposition === null && canonicalPreflight.canonicalReadRecord);
      Object.assign(input, preserveRecoverySourceFacts(admittedInput, normalized, canonicalPreflight.canonicalReadRecord));
    }
    operatorChecks.admission_verified = true;

    if (!apply) {
      process.stdout.write(`${JSON.stringify({ status: 'recovery-dry-run', scopeCommitment: commitment.scope,
        planDigest, targetBound: true, recoveryGateOpen: true, suppressionCount: suppressions.length,
        originalQuarantines: 397, eligibleMatches: recoveryInputs.length, heldConflicts: held.length,
        newlyResolvedParticipations, permittedSourceParticipations, historicalEligibility: 'unknown', writes: 0 })}\n`);
      return;
    }
    ensure(process.env.MAD22_RECOVERY_PLAN_DIGEST === planDigest);
    const runner = runnerOps.createD1HistoricalArchiveRunner(database, admissions);
    operatorStage = 'import';
    const results = await runner.ingestRecovery(recoveryInputs);
    ensure(results.length === 392 && results.every(status => ['accepted', 'incomplete', 'replay'].includes(status)));
    // Reuse the existing typed projection extractor and revision-keyed contribution
    // transaction for ONLY the recovered canonical IDs. Never run a full archive backfill.
    const [typedProjection, contributionOps, contributionRepository] = await Promise.all([
      sourceModule('tools/d1-apply-0023-and-backfill-projections.mjs'),
      sourceModule('modules/matches/src/persistence/d1-match-statistics-contributions.ts'),
      sourceModule('modules/matches/src/persistence/statistics-contribution-repository.ts'),
    ]);
    const contributions = new contributionRepository.MatchStatisticsContributionRepository(
      new contributionOps.D1MatchStatisticsTransactionBoundary(database));
    let projectedMatches = 0;
    let projectedParticipations = 0;
    let unconfirmedProjectionMatches = 0;
    for (const [index, input] of recoveryInputs.entries()) {
      const record = planRecords[index];
      ensure(await admissions.readRecoveryAdmission({ sourceId: source.sourceId,
        scopeDigest: `sha256:${commitment.scope}`, ...record }));
      ensure(await crosswalkOps.readD1HistoricalRecoveryGate(database) === 'open');
      const current = await database.prepare('SELECT revision, record_json, date_sort_key FROM match_canonical_records WHERE match_id = ?')
        .bind(record.canonicalMatchId).first();
      ensure(current?.revision === input.canonicalRevision && typeof current.record_json === 'string');
      const canonical = JSON.parse(current.record_json);
      const columns = typedProjection.extractCanonicalColumns(canonical, current.date_sort_key);
      // The canonical revision and source association are immutable here: only typed read
      // columns are materialized, CAS-bound to the exact newly admitted revision.
      const projectionResult = await database.prepare(`UPDATE match_canonical_records SET
        completeness=?, statistical_scope=?, historical_eligibility=?, outcome=?, opposing_results=?,
        map_name=?, mode=?, platform=?, match_format=?, rounds_count=?, duration_seconds=?, score_a=?, score_b=?
        WHERE match_id=? AND revision=? AND EXISTS
          (SELECT 1 FROM community_recovery_gate WHERE gate_id='primary' AND state='open')`)
        .bind(columns.completeness, columns.statistical_scope, columns.historical_eligibility, columns.outcome,
          columns.opposing_results, columns.map_name, columns.mode, columns.platform, columns.match_format,
          columns.rounds_count, columns.duration_seconds, columns.score_a, columns.score_b,
          record.canonicalMatchId, input.canonicalRevision).run();
      ensure(projectionResult?.success === true && projectionResult.meta?.changes === 1);
      const projection = contributionOps.projectCanonicalMatchContributions(canonical);
      if (projection.status !== 'classified') { unconfirmedProjectionMatches += 1; continue; }
      const replacement = await contributions.replaceForCanonicalRevision({
        matchId: record.canonicalMatchId, expectedCanonicalRevision: input.canonicalRevision,
        contributions: projection.contributions });
      ensure(replacement.status === 'replaced' || replacement.status === 'unchanged');
      projectedMatches += 1;
      projectedParticipations += projection.contributions.length;
    }
    operatorChecks.import_complete = true;
    process.stdout.write(`${JSON.stringify({ status: 'recovery-apply-complete', scopeCommitment: commitment.scope,
      planDigest, appliedOrReplayed: results.length, heldConflicts: held.length,
      newlyResolvedParticipations, permittedSourceParticipations, projectedMatches, projectedParticipations,
      unconfirmedProjectionMatches, historicalEligibility: 'unknown' })}\n`);
  } finally {
    try { await platform?.dispose(); } finally { await rm(directory, { recursive: true, force: true }); }
  }
}

function buildWranglerConfig(directory, accountId) {
  const text = `name = "mad-historical-archive-once-local"\nmain = "operator-stub.mjs"\ncompatibility_date = "2026-12-01"\naccount_id = "${accountId}"\n\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "${OPERATOR_PIN.targetName}"\ndatabase_id = "${OPERATOR_PIN.targetId}"\nremote = true\n`;
  return Promise.all([
    writeFile(join(directory, 'operator-stub.mjs'), "export default { fetch() { return new Response('local operator only'); } };\n", { mode: 0o600 }),
    writeFile(join(directory, 'wrangler.toml'), text, { mode: 0o600 }),
  ]);
}

function snapshotTables(tables, participants = tables.match_participants) {
  return {
    matches: tables.matches,
    match_participants: participants,
    match_source_refs: tables.match_source_refs,
    match_provenance: tables.match_provenance,
  };
}

function createImportInput(row, canonicalMatchId, personRefs, associationStatus, versions, preserveSourceFacts = false) {
  const evidence = `${sourceId}#${row.sourceRecordId}`;
  const dateText = row.playedAt;
  const validDate = typeof dateText === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(dateText) && Number.isFinite(Date.parse(dateText));
  const participants = row.participants.map((person, index) => {
    const personId = personRefs.get(person.legacyPersonRef);
    ensure(typeof personId === 'string' && personId.length > 0);
    return {
      personId,
      identity: 'confirmed',
      identityEvidenceRef: `${evidence}:participant-${index + 1}`,
      membershipAtMatch: 'unknown',
      ...(preserveSourceFacts && person.statistics ? { statistics: person.statistics } : {}),
    };
  });
  const association = associationStatus === 'accepted'
    ? { status: 'accepted', canonicalMatchId, expectedRevision: null, evidenceRef: `${evidence}:canonical-key` }
    : { status: 'quarantine', reason: associationStatus === 'conflict' ? 'source-association-conflict' : 'insufficient-match-evidence' };
  return {
    admission: { sourceId, descriptorRevision: `sha256:${OPERATOR_PIN.sourceSha256}`, allowed: false,
      archiveRights: 'unknown', purpose: 'preflight-only; operator admission pending', retentionClass: 'other-source' },
    identity: { sourceId, sourceRecordId: row.sourceRecordId, sourceRecordVersion: row.payloadDigest,
      reliableVersion: true, payloadDigest: row.payloadDigest },
    versions,
    observed: {
      source: { sourceId, sourceRecordId: row.sourceRecordId },
      map: typeof row.map === 'string' && row.map.trim() ? confirmed(row.map, `${evidence}:map`) : unknown,
      playedAt: validDate ? confirmed({ value: new Date(Date.parse(dateText)).toISOString(), precision: 'instant' }, `${evidence}:played-at`) : unknown,
      outcome: preserveSourceFacts && ['win', 'draw', 'loss'].includes(row.outcome) && !row.opposingResults
        ? confirmed(row.outcome, `${evidence}:participant-results`) : unknown,
      participants,
    },
    association,
    canonicalRevision: row.payloadDigest,
    archiveReference: JSON.stringify({ sourceId, sourceRecordId: row.sourceRecordId,
      sourceRefs: row.sourceRefs ?? [], provenanceRefs: row.provenanceRefs ?? [] }),
    archiveDigest: `sha256:${OPERATOR_PIN.sourceSha256}`,
  };
}

async function runOperator() {
  if (process.env.MAD22_MODE === 'recovery-dry-run' || process.env.MAD22_MODE === 'recovery-apply') {
    return runRecoveryOperator();
  }
  await assertTrustedRunnerBundle();
  operatorChecks.trusted_bundle_verified = true;
  operatorStage = 'dispatch_context';
  const dispatchContext = {
    actorId: process.env.MAD22_CONTEXT_ACTOR_ID,
    actor: process.env.MAD22_CONTEXT_ACTOR,
    repositoryId: process.env.MAD22_CONTEXT_REPOSITORY_ID,
    repository: process.env.MAD22_CONTEXT_REPOSITORY,
    ref: process.env.MAD22_CONTEXT_REF,
    triggeringActor: process.env.MAD22_CONTEXT_TRIGGERING_ACTOR,
  };
  ensure(isAuthorizedDispatchContext(dispatchContext));
  operatorChecks.dispatch_context_verified = true;
  operatorStage = 'public_pr_ci';
  const verifiedPr = await fetchPinnedPullRequest();
  ensure(isPinnedOpenDraftPullRequest(verifiedPr));
  operatorChecks.pinned_pr_verified = true;
  ensure(await hasSuccessfulPinnedCi(verifiedPr.head.sha));
  operatorChecks.exact_ci_verified = true;
  delete process.env.MAD22_GITHUB_READ_TOKEN;
  // Adapt only independently verified dispatch and public PR facts to the existing admission contract.
  const event = createOwnerLabelEventFromVerifiedDispatch(dispatchContext, verifiedPr);
  ensure(event);
  operatorStage = 'snapshot_structure';
  const { tables } = await fetchPinnedSnapshot(
    process.env.MAD22_SNAPSHOT_FILE,
    () => { operatorChecks.pinned_snapshot_verified = true; },
    () => { operatorChecks.snapshot_structure_valid = true; },
  );
  operatorStage = 'cloudflare_target';
  const accountId = await verifyCloudflareTarget();
  operatorChecks.cloudflare_target_verified = true;
  const directory = await mkdtemp(join(tmpdir(), 'mad-historical-archive-once-'));
  let platform;
  try {
    operatorStage = 'remote_binding';
    await buildWranglerConfig(directory, accountId);
    const require = createRequire(new URL('../package.json', import.meta.url));
    const wrangler = require('wrangler');
    platform = await wrangler.getPlatformProxy({ configPath: join(directory, 'wrangler.toml'), remoteBindings: true, envFiles: [] });
    const database = platform?.env?.DB;
    ensure(database && typeof database.prepare === 'function' && typeof database.batch === 'function');
    operatorChecks.remote_binding_initialized = true;

    const importURL = path => pathToFileURL(join(runnerRoot, path)).href;
    const [crosswalkOps, communityReaders, runnerOps, positionOps, normalizerOps, admissionOps] = await Promise.all([
      import(importURL('apps/api/src/ops/legacy-target-crosswalk.ts')),
      import(importURL('modules/community/src/persistence/d1-steam-readers.ts')),
      import(importURL('apps/api/src/ops/d1-historical-archive-runner.ts')),
      import(importURL('modules/matches/src/persistence/d1-historical-import-position-reader.ts')),
      import(importURL('apps/api/src/ops/legacy-snapshot-source-normalizer.ts')),
      import(importURL('apps/api/src/ops/owner-label-historical-admission.ts')),
    ]);

    operatorStage = 'recovery_gate';
    const recoveryGateState = await crosswalkOps.readD1HistoricalRecoveryGate(database);
    ensure(recoveryGateState === 'open');
    operatorChecks.recovery_gate_open = true;
    const confirmed = communityReaders.createD1SteamCommunityReaders(database);
    operatorStage = 'suppression';
    const suppressions = await crosswalkOps.readD1HistoricalSuppressionDigests(database);
    ensure(suppressions.length === 6);
    operatorChecks.suppression_valid = true;
    const roster = tables.mad_roster.filter(row => row?.status === 'active')
      .map(row => ({ member_id: row.member_id, steam_id64: row.steam_id64 }));
    const steamSubjects = new Set();
    for (const row of roster) {
      if (!row.member_id || !row.steam_id64) continue;
      const suppression = suppressions.some(item => (item.digestKind === 'legacy-source-id' && item.subjectDigest === sha256(row.member_id))
        || (item.digestKind === 'steam-id64' && item.subjectDigest === sha256(row.steam_id64)));
      if (suppression) continue;
      steamSubjects.add(row.steam_id64);
    }
    const confirmedLinks = [];
    let conflictedTargetLinks = 0;
    for (const subject of steamSubjects) {
      const link = await confirmed.accountLinks.resolveConfirmed({ provider: 'steam', subject, at: Date.now() });
      if (link.status === 'confirmed') confirmedLinks.push({ subject, personRef: link.personRef, evidenceRef: link.evidenceRef });
      else if (link.status === 'conflicted') conflictedTargetLinks += 1;
    }
    const filteredParticipants = filterHistoricalParticipants(tables.match_participants, roster, suppressions);
    const { safeParticipants } = filteredParticipants;
    operatorStage = 'canonical_crosswalk';
    const baseCrosswalk = await crosswalkOps.deriveTargetConfirmedCrosswalk({
      sourceSha256: OPERATOR_PIN.sourceSha256,
      roster,
      participants: tables.match_participants.map(row => ({ match_id: row.match_id, member_id: row.member_id, steam_id64: row.steam_id64 })),
      confirmedTargetLinks: confirmedLinks,
      suppressions,
    });
    ensure(conflictedTargetLinks === 0 && filteredParticipants.conflicts === 0
      && baseCrosswalk.crosswalk.suppression.length === 6
      && filteredParticipants.suppressedCount === baseCrosswalk.counts.suppressed);
    const crosswalk = buildOwnerApprovedHistoricalAliasCrosswalk({
      base: baseCrosswalk.crosswalk,
      baseCounts: baseCrosswalk.counts,
      roster,
      participants: tables.match_participants,
      confirmedTargetLinks: confirmedLinks,
      suppressions,
    });
    ensure(crosswalkOps.matchesApprovedHistoricalAggregates(crosswalk.counts)
      && crosswalk.crosswalk.suppression.length === 6);
    operatorChecks.canonical_crosswalk_valid = true;

    const preflight = {
      sourceSha256: OPERATOR_PIN.sourceSha256,
      sourceGitBlob: OPERATOR_PIN.sourceBlob,
      successfulCi: { headSha: verifiedPr.head.sha, conclusion: 'success' },
      target: admissionOps.PINNED_ARCHIVE_TARGET,
      recoveryGateState,
      suppressionRecordCount: crosswalk.crosswalk.suppression.length,
      crosswalk,
    };
    operatorStage = 'receipts_preflight';
    const positions = new positionOps.D1HistoricalImportPositionReader(database);
    const startingPosition = await positions.readContiguousPosition(admissionOps.PINNED_HISTORICAL_SOURCE.sourceId);
    ensure(startingPosition <= tables.matches.length);

    const normalizedBase = await normalizerOps.projectPinnedLegacySnapshot(snapshotTables(tables, safeParticipants), crosswalk.crosswalk,
      OPERATOR_PIN.sourceSha256, admissionOps.PINNED_HISTORICAL_SOURCE.sourceId);
    ensure(normalizedBase.quarantine.length === 0
      && normalizedBase.suppressedParticipants === 0
      && normalizedBase.unresolvedParticipants === crosswalk.counts.unresolved);

    const personRefs = new Map(crosswalk.crosswalk.crosswalk.map(row => [row.legacyMemberId, row.currentPersonRef]));
    const unresolvedMatchIds = new Set();
    for (const part of safeParticipants) {
      const memberId = typeof part.member_id === 'string' ? part.member_id : '';
      if (!memberId || !personRefs.has(memberId)) unresolvedMatchIds.add(part.match_id);
    }

    const canonicalKeys = new Map();
    for (const match of tables.matches) {
      if (typeof match.canonical_key !== 'string' || !match.canonical_key.trim()) continue;
      canonicalKeys.set(match.canonical_key, (canonicalKeys.get(match.canonical_key) ?? 0) + 1);
    }
    const canonicalBySourceRecord = new Map(tables.matches.map(match => [match.id, match.canonical_key]));
    const versions = Object.freeze({ formatVersion: 'mad22-snapshot-v1', schemaVersion: 'mad3-historical-archive-v1',
      parserVersion: `pinned-${OPERATOR_PIN.sourceCommit}`, normalizerVersion: 'target-confirmed-steam-crosswalk-v1',
      semanticInputsVersion: 'archive-only-unknown-eligibility-v1' });
    const normalized = normalizerOps.normalizeLegacySnapshotSource({ sourceSha256: OPERATOR_PIN.sourceSha256, matches: normalizedBase.matches },
      { sourceSha256: OPERATOR_PIN.sourceSha256, people: personRefs, suppressedPeople: new Set() },
      (row, people) => {
        const key = canonicalBySourceRecord.get(row.sourceRecordId);
        if (unresolvedMatchIds.has(row.sourceRecordId) || typeof key !== 'string' || !key.trim() || canonicalKeys.get(key) !== 1) return null;
        const acceptedRow = { ...row, participants: row.participants.map(person => ({ ...person })) };
        return createImportInput(acceptedRow, key, personRefs, 'accepted', versions);
      });
    const acceptedInputs = new Map();
    if (normalized.source) {
      for (const delivery of await normalized.source.readAfter(null)) acceptedInputs.set(delivery.input.identity.sourceRecordId, delivery.input);
    }
    const byRecord = new Map(normalizedBase.matches.map(row => [row.sourceRecordId, row]));
    let duplicateParticipantQuarantined = 0;
    const inputs = tables.matches.map((sourceMatch, index) => {
      const acceptedInput = acceptedInputs.get(sourceMatch.id);
      if (acceptedInput) {
        const confirmedPeople = acceptedInput.observed.participants
          .filter(person => person.identity === 'confirmed' && person.personId !== null)
          .map(person => person.personId);
        if (new Set(confirmedPeople).size !== confirmedPeople.length) {
          duplicateParticipantQuarantined += 1;
          return {
            ...acceptedInput,
            association: { status: 'quarantine', reason: 'source-association-conflict' },
          };
        }
        return acceptedInput;
      }
      const row = byRecord.get(sourceMatch.id);
      if (!row) fail();
      const key = canonicalBySourceRecord.get(sourceMatch.id);
      const conflict = typeof key !== 'string' || !key.trim() || canonicalKeys.get(key) !== 1;
      return createImportInput(row, key ?? '', personRefs,
        conflict ? 'conflict' : 'quarantine', versions);
    });
    ensure(inputs.length === tables.matches.length);
    const expectedPayloads = new Map(inputs.map(input => [input.identity.sourceRecordId, input.identity.payloadDigest]));
    ensure(expectedPayloads.size === inputs.length);

    // Resume only from exact receipts for this immutable snapshot. This allows recovery
    // after an interrupted run without accepting a mismatched receipt or writing a conflict.
    const existingReceipts = await database.prepare(`
      SELECT source_record_id AS sourceRecordId, payload_digest AS payloadDigest
        FROM match_import_receipts WHERE source_id = ?
       ORDER BY source_record_id
    `).bind(sourceId).all();
    ensure(existingReceipts?.success === true && Array.isArray(existingReceipts.results)
      && existingReceipts.results.length === startingPosition);
    const seenExistingRecords = new Set();
    for (const row of existingReceipts.results) {
      ensure(typeof row?.sourceRecordId === 'string' && typeof row?.payloadDigest === 'string'
        && expectedPayloads.get(row.sourceRecordId) === row.payloadDigest && !seenExistingRecords.has(row.sourceRecordId));
      seenExistingRecords.add(row.sourceRecordId);
    }
    const positionState = await database.prepare(`
      SELECT COUNT(*) AS count, MAX(sequence) AS maximum
        FROM match_source_positions WHERE source_id = ?
    `).bind(sourceId).first();
    ensure(Number(positionState?.count ?? 0) === startingPosition
      && Number(positionState?.maximum ?? 0) === startingPosition);
    operatorChecks.receipts_preflight_valid = true;

    operatorStage = 'admission';
    const admissions = admissionOps.createOwnerLabelHistoricalAdmissionPort(event, async () => preflight);
    const admission = await admissions.readAdmission(admissionOps.PINNED_HISTORICAL_SOURCE.sourceId);
    ensure(admission?.allowed === true);
    operatorChecks.admission_verified = true;

    const records = inputs.map((input, index) => ({ cursor: String(index + 1), input }));
    const source = Object.freeze({ id: admission.sourceId, async readAfter(cursor) {
      const after = Number(cursor ?? 0);
      ensure(Number.isSafeInteger(after) && after >= 0);
      return records.filter(record => Number(record.cursor) > after);
    } });

    const classifySafeError = err => {
      const name = typeof err?.name === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(err.name) ? err.name : 'Error';
      const msg = typeof err?.message === 'string' ? err.message : '';
      const matched = msg.match(/\b(SQLITE_[A-Z_]+|D1_[A-Z_]+|FOREIGN KEY|UNIQUE|NOT NULL|CHECK constraint|no such column|no such table|too many|size|exceed|timeout|aborted|conflict|quarantine|position|receipt|budget|limit|network|fetch|HTTP\s+[1-5][0-9]{2}|429|500|502|503|504|401|403|7429|7500)\b/i);
      const tag = matched ? matched[1].replace(/\s+/g, '_').toLowerCase() : null;
      return { name, ...(tag ? { tag } : {}) };
    };
    let lastDbError = null;
    const rawStatements = new WeakMap();
    const observeStatement = stmt => {
      if (!stmt || typeof stmt !== 'object') return stmt;
      const wrapped = {
        bind: (...args) => observeStatement(stmt.bind(...args)),
        all: async () => { try { return await stmt.all(); } catch (e) { lastDbError = { op: 'all', ...classifySafeError(e) }; throw e; } },
        first: async (...args) => { try { return await stmt.first(...args); } catch (e) { lastDbError = { op: 'first', ...classifySafeError(e) }; throw e; } },
        run: async () => { try { return await stmt.run(); } catch (e) { lastDbError = { op: 'run', ...classifySafeError(e) }; throw e; } },
      };
      const proxy = new Proxy(wrapped, {
        get(target, prop) { return prop in target ? target[prop] : stmt[prop]; },
      });
      rawStatements.set(proxy, stmt);
      return proxy;
    };
    const observedDatabase = {
      prepare: sql => observeStatement(database.prepare(sql)),
      batch: async stmts => {
        try { return await database.batch(stmts.map(s => rawStatements.get(s) ?? s)); } catch (e) {
          lastDbError = { op: 'batch', ...classifySafeError(e) };
          throw e;
        }
      },
    };
    const runner = runnerOps.createD1HistoricalArchiveRunner(observedDatabase, admissions);
    operatorStage = 'import';
    operatorImportProgress.startingPosition = startingPosition;
    operatorImportProgress.totalRecords = tables.matches.length;
    operatorImportProgress.duplicateParticipantQuarantined = duplicateParticipantQuarantined;
    let runs;
    try {
      runs = await runner.run([source]);
    } catch (importError) {
      const info = classifySafeError(importError);
      operatorImportProgress.errorName = info.name;
      if (info.tag) operatorImportProgress.errorTag = info.tag;
      if (lastDbError) operatorImportProgress.lastDbError = lastDbError;
      try {
        operatorImportProgress.afterPosition = await positions.readContiguousPosition(admission.sourceId);
      } catch { /* ignore secondary diagnostic read failure */ }
      throw importError;
    }
    if (!Array.isArray(runs) || runs.length !== 1 || runs[0].status !== 'complete') {
      operatorImportProgress.runStatus = Array.isArray(runs) && runs.length === 1 && typeof runs[0]?.status === 'string'
        ? runs[0].status
        : 'invalid';
      if (lastDbError) operatorImportProgress.lastDbError = lastDbError;
      try {
        const afterPos = await positions.readContiguousPosition(admission.sourceId);
        operatorImportProgress.afterPosition = afterPos;
        const nextRec = records[afterPos]?.input;
        if (nextRec) {
          operatorImportProgress.nextRecord = {
            cursor: records[afterPos].cursor,
            associationStatus: nextRec.association?.status ?? 'unknown',
            associationReason: nextRec.association?.reason ?? null,
            mapStatus: nextRec.observed?.map?.status ?? 'unknown',
            playedAtStatus: nextRec.observed?.playedAt?.status ?? 'unknown',
            outcomeStatus: nextRec.observed?.outcome?.status ?? 'unknown',
            participantCount: Array.isArray(nextRec.observed?.participants) ? nextRec.observed.participants.length : -1,
            hasCanonicalReadRecord: !!nextRec.canonicalReadRecord,
          };
        }
      } catch { /* ignore secondary diagnostic read failure */ }
      fail();
    }
    operatorChecks.import_complete = true;
    operatorStage = 'receipt_readback';
    const receipts = await database.prepare(`
      SELECT disposition, COUNT(*) AS count
        FROM match_import_receipts
       WHERE source_id = ?
       GROUP BY disposition
       ORDER BY disposition
    `).bind(admission.sourceId).all();
    ensure(receipts?.success === true && Array.isArray(receipts.results));
    const receiptCounts = Object.fromEntries(receipts.results.map(row => [row.disposition, row.count]));
    ensure(Object.values(receiptCounts).reduce((sum, count) => sum + count, 0) === tables.matches.length);
    operatorChecks.receipt_readback_valid = true;
    operatorStage = 'position_readback';
    const contiguousPosition = await positions.readContiguousPosition(admission.sourceId);
    ensure(contiguousPosition === tables.matches.length);
    operatorChecks.position_readback_valid = true;
    process.stdout.write(`${JSON.stringify({ status: 'complete', sourceRecords: tables.matches.length,
      receipts: receiptCounts, contiguousPosition, duplicateParticipantQuarantined,
      linked: crosswalk.counts.linked, unresolved: crosswalk.counts.unresolved,
      suppressed: crosswalk.counts.suppressed,
      conflicts: crosswalk.counts.conflicts + conflictedTargetLinks + filteredParticipants.conflicts })}\n`);
  } finally {
    try { await platform?.dispose(); } finally { await rm(directory, { recursive: true, force: true }); }
  }
}

const operatorImportProgress = {};

try { await runOperator(); }
catch (error) {
  const report = [formatHistoricalOperatorFailure(operatorStage, operatorChecks)];
  const checkpoint = error && typeof error === 'object' ? error.safeCheckpoint : null;
  const codes = new Set(['base_mapping_invalid', 'base_mapping_conflict', 'target_links_invalid', 'direct_target_conflict',
    'alias_group_incomplete', 'alias_target_conflict', 'approved_pair_counts_mismatch', 'approved_subject_commitment_mismatch',
    'target_link_commitment_mismatch', 'approved_aggregate_mismatch']);
  const countNames = ['baseRows', 'directPairs', 'aliasPairs', 'totalPairs', 'aliasRows', 'targetLinks',
    'linked', 'unresolved', 'suppressed', 'conflicts'];
  if (checkpoint && codes.has(checkpoint.code)) {
    const counts = Object.fromEntries(countNames.filter(name => Number.isSafeInteger(checkpoint[name]) && checkpoint[name] >= 0)
      .map(name => [name, checkpoint[name]]));
    report.push(`historical_archive_alias_checkpoint=${JSON.stringify({ code: checkpoint.code, ...counts })}`);
  }
  if (Object.keys(operatorImportProgress).length > 0) {
    report.push(`historical_archive_import_progress=${JSON.stringify(operatorImportProgress)}`);
  }
  report.push(`github_reads=${formatGitHubReadDiagnostics()}`);
  process.stderr.write(`${report.join('\n')}\n`);
  process.exitCode = 1;
}
