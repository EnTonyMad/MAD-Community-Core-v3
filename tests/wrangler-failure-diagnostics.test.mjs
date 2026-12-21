import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyWranglerFailure } from '../tools/deploy-mad-preview.mjs';

test('Wrangler diagnostics expose only allowlisted category, numeric status/code and exit status', () => {
  const result = classifyWranglerFailure({
    status: 1,
    stderr: 'HTTP status: 403 code: 10000 token=super-secret https://private.invalid/account/123',
    stdout: 'private account response body',
  });
  assert.deepEqual(result, { category: 'authorization', httpStatus: '403', code: '10000', errno: null, stderrPresent: true, stdoutPresent: true, exitCode: 1 });
  assert.doesNotMatch(JSON.stringify(result), /super-secret|private\.invalid|private account/);
  assert.deepEqual(classifyWranglerFailure({ status: 2, stderr: 'unexpected secret payload' }), {
    category: 'unknown', httpStatus: null, code: null, errno: null, stderrPresent: true, stdoutPresent: false, exitCode: 2,
  });
  assert.equal(classifyWranglerFailure({ stderr: '\u001b[31m{"code":10021,"message":"private response"}\u001b[0m' }).code, '10021');
  assert.equal(classifyWranglerFailure({ stderr: '[code: 10044] private response' }).code, '10044');
  assert.equal(classifyWranglerFailure({ stderr: '✘ Could not resolve "private-module"' }).category, 'build');
  assert.equal(classifyWranglerFailure({ stderr: 'invalid config: private/path' }).category, 'config');
  assert.equal(classifyWranglerFailure({ code: 'ENOENT', stderr: 'secret path' }).errno, 'ENOENT');
  assert.doesNotMatch(JSON.stringify(classifyWranglerFailure({ code: 'ENOENT', stderr: 'secret path token=abc' })), /secret path|token=abc/);
});
