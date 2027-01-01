import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../apps/web/src/match-summary.tsx', import.meta.url), 'utf8');

test('score orientation uncertainty is localized separately from a confirmed match outcome', () => {
  assert.match(source, /sideNotConfirmed: "Счёт без привязки к стороне MAD"/);
  assert.match(source, /sideNotConfirmed: "Рахунок без прив’язки до сторони MAD"/);
  assert.match(source, /sideNotConfirmed: "Score is not assigned to a confirmed MAD side"/);
  assert.match(source, /score\?\.status === "confirmed" && !orientationConfirmed/);
  assert.match(source, /result === "unknown" \? unknown : t\[result\]/);
});
