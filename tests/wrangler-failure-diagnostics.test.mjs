import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyWranglerFailure } from '../tools/deploy-mad-preview.mjs';

test('Wrangler diagnostics expose only allowlisted category, numeric status/code and exit status', () => {
  const result = classifyWranglerFailure({
    status: 1,
    stderr: 'HTTP status: 403 code: 10000 token=super-secret https://private.invalid/account/123',
    stdout: 'private account response body',
  });
  assert.deepEqual(result, { category: 'authorization', httpStatus: '403', code: '10000', exitCode: 1 });
  assert.doesNotMatch(JSON.stringify(result), /super-secret|private\.invalid|private account/);
  assert.deepEqual(classifyWranglerFailure({ status: 2, stderr: 'unexpected secret payload' }), {
    category: 'unknown', httpStatus: null, code: null, exitCode: 2,
  });
});
