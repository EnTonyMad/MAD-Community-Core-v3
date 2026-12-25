import assert from 'node:assert/strict';
import test from 'node:test';
import { isOpaqueCardRef } from '../apps/web/src/match-projection.ts';
import { isRosterProfile } from '../apps/web/src/roster-projection.ts';

const VALID_CTX = '11111111-2222-4333-8444-555555555555';
const VALID_CARD_REF = `preview-match-${'a'.repeat(64)}`;

test('profile history cardRef validation accepts exact opaque ref and missing ref while denying unsafe/invalid refs', () => {
  assert.equal(isOpaqueCardRef(VALID_CARD_REF), true);
  assert.equal(isOpaqueCardRef(''), false);
  assert.equal(isOpaqueCardRef('   '), false);
  assert.equal(isOpaqueCardRef('match:73759741'), false);
  assert.equal(isOpaqueCardRef('../private/path'), false);
  assert.equal(isOpaqueCardRef('a/b/c'), false);
  assert.equal(isOpaqueCardRef('x'.repeat(129)), false);

  // Authorized history row WITH valid opaque cardRef is accepted.
  assert.equal(isRosterProfile({
    projectionContext: VALID_CTX,
    history: [
      {
        cardRef: VALID_CARD_REF,
        date: { status: 'confirmed', precision: 'day', day: '2026-11-23' },
        result: 'win',
        map: { status: 'confirmed', name: 'de_vertigo' },
      },
    ],
  }), true);

  // Unknown/missing/forbidden history row WITHOUT cardRef remains valid (renders noninteractive).
  assert.equal(isRosterProfile({
    projectionContext: VALID_CTX,
    history: [
      {
        date: { status: 'confirmed', precision: 'day', day: '2026-11-23' },
        result: 'unknown',
        map: { status: 'unknown' },
      },
    ],
  }), true);

  // Unsafe/internal canonical IDs or paths in cardRef are rejected.
  for (const badRef of ['cstracker:73759741', 'private/match.json', '../escape', 'has space', '']) {
    assert.equal(isRosterProfile({
      projectionContext: VALID_CTX,
      history: [
        {
          cardRef: badRef,
          date: { status: 'confirmed', precision: 'day', day: '2026-11-23' },
          result: 'win',
          map: { status: 'confirmed', name: 'de_vertigo' },
        },
      ],
    }), false);
  }
});
