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

test('architecture gate blocks cross-module re-exports', () => {
  const fixture = 'modules/alpha/src/__architecture_reexport_fixture.ts';
  writeFileSync(fixture, 'export { betaModule } from "../../beta/src/index.js";\n');
  try {
    const result = spawnSync(process.execPath, ['tools/check-architecture.mjs'], { encoding: 'utf8' });
    assert.equal(result.status, 1, 'architecture gate must reject the re-export fixture');
    assert.match(result.stderr, /Module boundary/);
  } finally {
    unlinkSync(fixture);
  }
});

test('architecture gate rejects a dependency cycle between safe synthetic modules', () => {
  const first = 'modules/alpha/src/__architecture_cycle_a.ts';
  const second = 'modules/alpha/src/__architecture_cycle_b.ts';
  writeFileSync(first, 'import { cycleB } from "./__architecture_cycle_b.js";\nexport const cycleA = cycleB;\n');
  writeFileSync(second, 'import { cycleA } from "./__architecture_cycle_a.js";\nexport const cycleB = cycleA;\n');
  try {
    const result = spawnSync(process.execPath, ['tools/check-architecture.mjs'], { encoding: 'utf8' });
    assert.equal(result.status, 1, 'architecture gate must reject the cycle fixture');
    assert.match(result.stderr, /Cycle: .*__architecture_cycle_a.*__architecture_cycle_b/);
  } finally {
    unlinkSync(first);
    unlinkSync(second);
  }
});
