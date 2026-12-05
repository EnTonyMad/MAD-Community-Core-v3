import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

test('architecture gate blocks alias-based module-boundary bypasses', () => {
  const fixture = 'modules/alpha/src/__architecture_violation_fixture.ts';
  writeFileSync(fixture, 'import { betaModule } from "@/modules/beta/src/index.js";\nimport "@cloudflare/workers-types";\nvoid betaModule;\n');
  try {
    const result = spawnSync(process.execPath, ['tools/check-architecture.mjs'], { encoding: 'utf8' });
    assert.equal(result.status, 1, 'architecture gate must reject the fixture');
    assert.match(result.stderr, /Module boundary/);
    assert.match(result.stderr, /undeclared external\/aliased dependency/);
  } finally {
    unlinkSync(fixture);
  }
});
