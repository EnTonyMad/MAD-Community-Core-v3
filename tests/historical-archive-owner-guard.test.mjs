import assert from 'node:assert/strict';
import test from 'node:test';
import { isAuthorizedLabelEvent, OPERATOR_PIN } from '../tools/historical-archive-owner-guard.mjs';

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
