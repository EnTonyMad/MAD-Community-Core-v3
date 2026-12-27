import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { parse } from 'yaml';

const workflowText = await readFile(new URL('../.github/workflows/historical-extended-enrichment-once.yml', import.meta.url), 'utf8');
const workflow = parse(workflowText);
const dispatch = workflow.on.workflow_dispatch;
const steps = workflow.jobs['enrich-extended'].steps;

test('workflow YAML, name, and dispatch-only trigger are valid', () => {
  assert.equal(workflow.name, 'MAD historical extended enrichment one-shot');
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
  assert.ok(dispatch);
});

test('checkout is pinned to the reviewed missing-only and metric-fix commit', () => {
  const checkout = steps.find(step => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout?.with?.ref, '48872d7d260ce9b1474e9ad7dfe8f410daa23df9');
});

test('enrichment_policy defaults to legacy and offers only legacy and missing-only', () => {
  assert.deepEqual(dispatch.inputs.enrichment_policy, {
    description: 'Enrichment policy (missing-only is dry-run only)',
    required: true,
    type: 'choice',
    options: ['legacy', 'missing-only'],
    default: 'legacy',
  });
});

test('policy guard accepts the two policies and fails closed on missing-only apply or invalid values', () => {
  const guard = steps.find(step => step.name === 'Validate enrichment policy and reject missing-only apply');
  assert.ok(guard);
  assert.match(guard.run, /case\s+"\$ENRICHMENT_POLICY"/);
  assert.match(guard.run, /legacy\|missing-only/);
  assert.match(guard.run, /\[\[\s*"\$ENRICHMENT_POLICY"\s*==\s*"missing-only"\s*&&\s*"\$MODE"\s*==\s*"apply"\s*\]\]/);
  for (const [policy, mode, expected] of [
    ['legacy', 'apply', 0], ['missing-only', 'dry-run', 0], ['missing-only', 'apply', 1], ['unexpected', 'dry-run', 1],
  ]) {
    const result = spawnSync('bash', ['-c', guard.run], {
      encoding: 'utf8', env: { ...process.env, ENRICHMENT_POLICY: policy, MODE: mode },
    });
    assert.equal(result.status, expected, `${policy}/${mode} guard exit status`);
  }
});

test('writer receives the selected enrichment policy', () => {
  const writer = steps.find(step => step.name === 'Run protected extended historical enrichment operator');
  assert.equal(writer?.env?.MAD_ENRICHMENT_POLICY, '${{ inputs.enrichment_policy }}');
});

test('snapshot, mandatory source, identity gates, legacy apply hash, and private cleanup guards remain', () => {
  assert.match(workflowText, /PINNED_SNAPSHOT_SHA256\s*=\s*"282763eb15429e99c5f8ffd5639515580b1ebe1c20c426dda54023f7dd7a512e"/);
  assert.match(workflowText, /path:\s*"data\/cstracker\/2026-11-26\/normalized\.json",\s*sha256:\s*"9a0d52825f1140ff5444f9bd40cd08a9a437d132e1537d58249a7bc244c9cddc"/);
  for (const gate of [
    "github.actor_id == '171423972'", "github.actor == 'EnTonyMad'",
    "github.triggering_actor == 'EnTonyMad'", "github.repository_id == '1484819914'",
    "github.repository == 'EnTonyMad/MAD-Community-Core-v3'", "github.ref == 'refs/heads/main'",
  ]) assert.ok(workflow.jobs['enrich-extended'].if.includes(gate), `missing workflow gate: ${gate}`);
  const applyHash = steps.find(step => step.name === 'Require nonempty expected_payload_sha256 on apply');
  assert.equal(applyHash.if, "inputs.mode == 'apply'");
  assert.match(applyHash.run, /EXPECTED_SHA.*64-hex/s);
  const fetch = steps.find(step => step.id === 'private-sources');
  assert.match(fetch.run, /mkdtemp\(join\(process\.env\.RUNNER_TEMP/);
  const cleanup = steps.find(step => step.name === 'Remove all private sources and generated payload from runner temp');
  assert.equal(cleanup.if, 'always()');
});
