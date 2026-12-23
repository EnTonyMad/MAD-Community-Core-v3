import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createOwnerLabelEventFromVerifiedDispatch, filterHistoricalParticipants, formatPreflightChecks, isAuthorizedDispatchContext, isPinnedOpenDraftPullRequest, OPERATOR_PIN, verifyTrustedRunnerBundle } from '../tools/historical-archive-owner-guard.mjs';
import { isPinnedSnapshotApiMetadata } from '../tools/download-pinned-historical-snapshot.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
  });
  assert.equal(diagnostic.includes('must not be logged'), false);
});

test('private snapshot API response must match the pinned path, blob, size, and encoding', () => {
  const metadata = {
    path: OPERATOR_PIN.sourcePath,
    sha: OPERATOR_PIN.sourceBlob,
    size: OPERATOR_PIN.sourceSize,
    encoding: 'base64',
    content: 'synthetic-only',
  };
  assert.equal(isPinnedSnapshotApiMetadata(metadata), true);
  assert.equal(isPinnedSnapshotApiMetadata({ ...metadata, sha: '0'.repeat(40) }), false);
  assert.equal(isPinnedSnapshotApiMetadata({ ...metadata, path: 'other.json' }), false);
  assert.equal(isPinnedSnapshotApiMetadata({ ...metadata, size: metadata.size + 1 }), false);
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

test('preflight verifies exact bundle bytes and imports the runner entrypoint without credentials', async () => {
  assert.equal(await verifyTrustedRunnerBundle(process.cwd()), true);
  const root = mkdtempSync(join(tmpdir(), 'trusted-runner-bundle-'));
  try {
    assert.equal(await verifyTrustedRunnerBundle(root), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
