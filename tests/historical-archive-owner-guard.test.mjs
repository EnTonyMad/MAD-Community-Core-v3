import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createOwnerLabelEventFromVerifiedDispatch, fetchPinnedGitHubJson, fetchPinnedPullRequest, filterHistoricalParticipants, formatGitHubReadDiagnostics, formatHistoricalOperatorFailure, formatPreflightChecks, hasValidPinnedSnapshotIntegrity, isAuthorizedDispatchContext, isPinnedOpenDraftPullRequest, OPERATOR_PIN, verifyTrustedRunnerBundle } from '../tools/historical-archive-owner-guard.mjs';
import { fetchAndStorePinnedSnapshot } from '../tools/download-pinned-historical-snapshot.mjs';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildOwnerApprovedHistoricalAliasCrosswalk } from '../tools/approved-historical-alias-crosswalk.mjs';

function dispatchContext() {
  return {
    actorId: String(OPERATOR_PIN.ownerId), actor: OPERATOR_PIN.ownerLogin,
    triggeringActor: OPERATOR_PIN.ownerLogin,
    repositoryId: String(OPERATOR_PIN.repositoryId), repository: OPERATOR_PIN.repository,
    ref: 'refs/heads/main',
  };
}

function pullRequest() {
  return {
    number: OPERATOR_PIN.pullRequest, state: 'open', draft: true,
    base: { ref: OPERATOR_PIN.baseRef, repo: { id: OPERATOR_PIN.repositoryId, full_name: OPERATOR_PIN.repository } },
    head: { sha: OPERATOR_PIN.headSha, ref: OPERATOR_PIN.headRef, repo: { id: OPERATOR_PIN.repositoryId, full_name: OPERATOR_PIN.repository } },
    labels: [{ name: 'mad-historical-import-once' }],
  };
}

test('dispatch guard allows only the owner on main with the independently pinned PR state', () => {
  assert.equal(isAuthorizedDispatchContext(dispatchContext()), true);
  assert.equal(isAuthorizedDispatchContext({ ...dispatchContext(), ref: 'refs/heads/feat/untrusted' }), false);
  assert.equal(isAuthorizedDispatchContext({ ...dispatchContext(), actorId: '171423971' }), false);
  assert.equal(isAuthorizedDispatchContext({ ...dispatchContext(), repositoryId: '1' }), false);
  const pinned = pullRequest();
  assert.equal(isPinnedOpenDraftPullRequest(pinned), true);
  assert.equal(isPinnedOpenDraftPullRequest({ ...pinned, draft: false }), false);
  assert.equal(isPinnedOpenDraftPullRequest({ ...pinned, labels: [] }), false);
  assert.equal(isPinnedOpenDraftPullRequest({ ...pinned, head: { ...pinned.head, sha: 'f'.repeat(40) } }), false);
  assert.equal(isPinnedOpenDraftPullRequest({ ...pinned, base: { ...pinned.base, repo: { ...pinned.base.repo, id: 1 } } }), false);
  assert.equal(createOwnerLabelEventFromVerifiedDispatch(dispatchContext(), pinned)?.action, 'labeled');
  assert.equal(createOwnerLabelEventFromVerifiedDispatch({ ...dispatchContext(), actorId: '1' }, pinned), null);
});

test('failed preflight diagnostics contain only named boolean checks', () => {
  const diagnostic = formatPreflightChecks({
    dispatch_context: true,
    pinned_pr: false,
    exact_head_ci: true,
    pinned_source: false,
    trusted_bundle: true,
    privateDetail: 'must not be logged',
  });
  assert.deepEqual(JSON.parse(diagnostic), {
    dispatch_context: true,
    pinned_pr: false,
    exact_head_ci: true,
    trusted_bundle: true,
    recovery_source_commitment: false,
  });
  assert.equal(diagnostic.includes('must not be logged'), false);
});

test('operator failure diagnostics redact values and accept only fixed stage and boolean names', () => {
  const diagnostic = formatHistoricalOperatorFailure('remote_binding', {
    remote_binding_initialized: false,
    pinned_snapshot_verified: true,
    privateId: 'must not be logged',
  });
  assert.match(diagnostic, /^historical_archive_operator=blocked stage=remote_binding checks=/);
  assert.equal(diagnostic.includes('must not be logged'), false);
  assert.equal(diagnostic.includes('privateId'), false);
  assert.equal(formatHistoricalOperatorFailure('untrusted value', {}).includes('stage=unknown'), true);
});

test('owner GitHub reads authenticate only the two pinned endpoints and log safe outcomes', async () => {
  const token = 'synthetic-token-do-not-print';
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    return new Response(JSON.stringify({ privateValue: 'synthetic-private-body' }), { status: 403 });
  };
  const prUrl = `https://api.github.com/repos/${OPERATOR_PIN.repository}/pulls/${OPERATOR_PIN.pullRequest}`;
  const runsUrl = `https://api.github.com/repos/${OPERATOR_PIN.repository}/actions/runs?head_sha=${OPERATOR_PIN.headSha}&event=pull_request&per_page=100`;
  assert.equal(await fetchPinnedGitHubJson(prUrl, token, fetchImpl), null);
  assert.equal(await fetchPinnedGitHubJson(runsUrl, token, fetchImpl), null);
  assert.equal(await fetchPinnedGitHubJson('https://api.github.com/repos/other/repo/issues', token, fetchImpl), null);
  assert.equal(calls.length, 2, 'unapproved GitHub endpoints are blocked before fetch');
  for (const call of calls) {
    assert.equal(call.options.redirect, 'error');
    assert.equal(call.options.headers.authorization, `Bearer ${token}`);
  }
  const diagnostic = formatGitHubReadDiagnostics();
  assert.equal(diagnostic.includes(token), false);
  assert.equal(diagnostic.includes('synthetic-private-body'), false);
  assert.match(diagnostic, /"endpoint":"pull_request","outcome":"http_error","status":403/);
  assert.match(diagnostic, /"endpoint":"actions_runs","outcome":"http_error","status":403/);
  assert.match(diagnostic, /"endpoint":"request","outcome":"blocked_endpoint"/);
  await fetchPinnedGitHubJson(runsUrl, token, async () => { throw new TypeError('synthetic token and response text'); });
  const networkDiagnostic = formatGitHubReadDiagnostics();
  assert.match(networkDiagnostic, /"endpoint":"actions_runs","outcome":"network_error"/);
  assert.equal(networkDiagnostic.includes('synthetic token and response text'), false);
  assert.equal(networkDiagnostic.includes(token), false);
  await fetchPinnedGitHubJson(prUrl, token, async () => new Response('not-json', { status: 200 }));
  assert.match(formatGitHubReadDiagnostics(), /"endpoint":"pull_request","outcome":"invalid_json","status":200/);
  assert.equal(await fetchPinnedPullRequest(async () => ({})), null);
  assert.match(formatGitHubReadDiagnostics(), /"endpoint":"pull_request","outcome":"shape_invalid","status":200/);
});

test('pinned snapshot integrity accepts only numeric zero foreign-key violations', () => {
  const snapshot = {
    format: 'mad-dev-d1-sanitized-match-snapshot-v1',
    integrity: { table_allowlist_exact: true, sqlite_integrity_check: 'ok', foreign_key_violations: 0 },
  };
  assert.equal(hasValidPinnedSnapshotIntegrity(snapshot), true);
  assert.equal(hasValidPinnedSnapshotIntegrity({ ...snapshot, integrity: { ...snapshot.integrity, foreign_key_violations: 1 } }), false);
  assert.equal(hasValidPinnedSnapshotIntegrity({ ...snapshot, integrity: { ...snapshot.integrity, foreign_key_violations: undefined } }), false);
  assert.equal(hasValidPinnedSnapshotIntegrity({ ...snapshot, integrity: { ...snapshot.integrity, foreign_key_violations: [] } }), false);
});

test('raw Contents API reads verify a synthetic source larger than 1 MB and reject changed bytes', async () => {
  const bytes = Buffer.alloc(1_100_123, 0x41);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const blob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  const pin = {
    sourceRepository: 'synthetic/source', sourcePath: 'snapshots/test.json', sourceCommit: 'a'.repeat(40),
    sourceSize: bytes.length, sourceBlob: blob, sourceSha256: sha256,
  };
  const root = mkdtempSync(join(tmpdir(), 'pinned-source-test-'));
  const outputFile = join(root, 'output');
  writeFileSync(outputFile, '');
  const fakeFetch = async (url, init) => {
    assert.equal(url, `https://api.github.com/repos/synthetic/source/contents/snapshots/test.json?ref=${'a'.repeat(40)}`);
    assert.equal(init.headers.accept, 'application/vnd.github.raw+json');
    assert.equal(init.headers.authorization, 'Bearer synthetic-token');
    assert.equal(init.redirect, 'error');
    return new Response(bytes, { status: 200 });
  };
  try {
    const storedPath = await fetchAndStorePinnedSnapshot('synthetic-token', outputFile, fakeFetch, pin);
    assert.equal(statSync(storedPath).size, bytes.length);
    assert.equal(statSync(storedPath).mode & 0o777, 0o600);
    assert.deepEqual(readFileSync(storedPath), bytes);
    assert.equal(readFileSync(outputFile, 'utf8'), `snapshot_path=${storedPath}\n`);
    const changed = Buffer.from(bytes);
    changed[0] ^= 0xff;
    await assert.rejects(fetchAndStorePinnedSnapshot('synthetic-token', outputFile, async () => new Response(changed), pin));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('suppression precedes linkage and a participant Steam mismatch is excluded as conflict', () => {
  const digest = value => createHash('sha256').update(value).digest('hex');
  const roster = [
    { member_id: 'legacy-a', steam_id64: '1001' },
    { member_id: 'legacy-b', steam_id64: '1002' },
  ];
  const participants = [
    { match_id: 'match-a', member_id: 'legacy-a', steam_id64: '1001' },
    { match_id: 'match-b', member_id: 'legacy-b', steam_id64: '1002' },
    { match_id: 'match-c', member_id: 'legacy-a', steam_id64: '1002' },
  ];
  const result = filterHistoricalParticipants(participants, roster, [
    { digestKind: 'legacy-source-id', subjectDigest: digest('legacy-b') },
  ]);
  assert.deepEqual(result.safeParticipants, [participants[0]]);
  assert.equal(result.suppressedCount, 1);
  assert.equal(result.conflicts, 1);
});

test('owner-approved alias crosswalk accepts only whole exact groups and fixed commitments', () => {
  const digest = value => createHash('sha256').update(value, 'utf8').digest('hex');
  const sortPairs = pairs => [...pairs].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  const direct = ['direct-member', 'person-direct'];
  const alias = ['historical-alias', 'person-alias'];
  const directSubject = 'steam-direct';
  const aliasSubject = 'steam-alias';
  const targetPairs = [[directSubject, direct[1]], [aliasSubject, alias[1]]];
  const approved = {
    directPairCount: 1, aliasPairCount: 1, totalPairCount: 2, aliasParticipantRows: 2, targetLinkCount: 2,
    aliasDigest: digest(JSON.stringify(sortPairs([[alias[0], aliasSubject]]))),
    totalDigest: digest(JSON.stringify(sortPairs([[direct[0], directSubject], [alias[0], aliasSubject]]))),
    targetLinksDigest: digest(JSON.stringify(sortPairs(targetPairs))),
    targetSubjectsDigest: digest(JSON.stringify([directSubject, aliasSubject].sort((a, b) => a < b ? -1 : a > b ? 1 : 0))),
    counts: { linked: 3, unresolved: 1, suppressed: 1, conflicts: 0 },
  };
  const base = { crosswalk: [
    { legacyMemberId: direct[0], currentPersonRef: direct[1], basis: 'synthetic', legacyIdAlsoMatches: false },
    { legacyMemberId: 'roster-member', currentPersonRef: alias[1], basis: 'synthetic', legacyIdAlsoMatches: false },
  ], suppression: [] };
  const suppressions = [{ digestKind: 'legacy-source-id', subjectDigest: digest('suppressed-member') }];
  const participants = [
    { match_id: 'm1', member_id: direct[0], steam_id64: directSubject },
    { match_id: 'm2', member_id: alias[0], steam_id64: aliasSubject },
    { match_id: 'm3', member_id: alias[0], steam_id64: aliasSubject },
    { match_id: 'm4', member_id: 'unresolved-member', steam_id64: null },
    { match_id: 'm5', member_id: 'suppressed-member', steam_id64: null },
  ];
  const input = {
    base, baseCounts: { linked: 1, unresolved: 3, suppressed: 1, conflicts: 0 },
    roster: [
      { member_id: direct[0], steam_id64: directSubject },
      { member_id: 'roster-member', steam_id64: aliasSubject },
    ],
    participants,
    confirmedTargetLinks: [
      { subject: directSubject, personRef: direct[1], evidenceRef: 'synthetic-direct-readback' },
      { subject: aliasSubject, personRef: alias[1], evidenceRef: 'synthetic-alias-readback' },
    ],
    suppressions,
  };
  const result = buildOwnerApprovedHistoricalAliasCrosswalk(input, approved);
  assert.equal(result.crosswalk.crosswalk.find(row => row.legacyMemberId === alias[0])?.currentPersonRef, alias[1]);
  assert.deepEqual(result.counts, approved.counts);
  assert.throws(() => buildOwnerApprovedHistoricalAliasCrosswalk({ ...input,
    participants: [...participants, { match_id: 'm6', member_id: alias[0], steam_id64: null }],
  }, approved));
  assert.throws(() => buildOwnerApprovedHistoricalAliasCrosswalk({ ...input,
    confirmedTargetLinks: [{ subject: 'steam-alias', personRef: 'different-person', evidenceRef: 'synthetic-conflict' }],
  }, approved));
  assert.throws(() => buildOwnerApprovedHistoricalAliasCrosswalk({ ...input,
    suppressions: [...suppressions, { digestKind: 'legacy-source-id', subjectDigest: digest(alias[0]) }],
  }, approved));
  const capture = fn => { try { fn(); } catch (error) { return error; } assert.fail('expected mismatch rejection'); };
  const changedAliasCommitment = capture(() => buildOwnerApprovedHistoricalAliasCrosswalk(input,
    { ...approved, aliasDigest: '0'.repeat(64) }));
  assert.equal(changedAliasCommitment.safeCheckpoint.code, 'approved_subject_commitment_mismatch');
  assert.equal(changedAliasCommitment.safeCheckpoint.aliasRows, 2);
  assert.equal(JSON.stringify(changedAliasCommitment.safeCheckpoint).includes('historical-alias'), false);
  const changedTargetCommitment = capture(() => buildOwnerApprovedHistoricalAliasCrosswalk(input,
    { ...approved, targetLinksDigest: '0'.repeat(64) }));
  assert.equal(changedTargetCommitment.safeCheckpoint.code, 'target_link_commitment_mismatch');
});

test('preflight verifies exact bundle bytes and imports the runner entrypoint without credentials', async () => {
  assert.equal(await verifyTrustedRunnerBundle(process.cwd()), true);
  const root = mkdtempSync(join(tmpdir(), 'trusted-runner-bundle-'));
  try {
    assert.equal(await verifyTrustedRunnerBundle(root), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
