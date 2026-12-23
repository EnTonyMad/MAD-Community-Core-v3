import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { filterHistoricalParticipants, isAuthorizedLabelEvent, OPERATOR_PIN, verifyTrustedRunnerBundle } from '../tools/historical-archive-owner-guard.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function event() {
  return {
    action: 'labeled', label: { name: 'mad-historical-import-once' },
    sender: { id: OPERATOR_PIN.ownerId, login: OPERATOR_PIN.ownerLogin },
    repository: { id: OPERATOR_PIN.repositoryId, full_name: OPERATOR_PIN.repository },
    pull_request: {
      number: OPERATOR_PIN.pullRequest, state: 'open', draft: true,
      base: { ref: OPERATOR_PIN.baseRef, repo: { id: OPERATOR_PIN.repositoryId, full_name: OPERATOR_PIN.repository } },
      head: { sha: OPERATOR_PIN.headSha, ref: OPERATOR_PIN.headRef, repo: { id: OPERATOR_PIN.repositoryId, full_name: OPERATOR_PIN.repository } },
    },
  };
}

test('historical operator guard accepts only the one pinned owner label event', () => {
  const allowed = event();
  assert.equal(isAuthorizedLabelEvent(allowed), true);
  assert.equal(isAuthorizedLabelEvent({ ...allowed, action: 'synchronize' }), false);
  assert.equal(isAuthorizedLabelEvent({ ...allowed, label: { name: 'other-label' } }), false);
  assert.equal(isAuthorizedLabelEvent({ ...allowed, sender: { id: 171423971, login: OPERATOR_PIN.ownerLogin } }), false);
  assert.equal(isAuthorizedLabelEvent({ ...allowed, pull_request: { ...allowed.pull_request, draft: false } }), false);
  assert.equal(isAuthorizedLabelEvent({ ...allowed, pull_request: { ...allowed.pull_request, number: 45 } }), false);
  assert.equal(isAuthorizedLabelEvent({ ...allowed, pull_request: { ...allowed.pull_request, head: { ...allowed.pull_request.head, sha: 'f'.repeat(40) } } }), false);
  assert.equal(isAuthorizedLabelEvent({ ...allowed, repository: { ...allowed.repository, id: 1 } }), false);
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
