import test from 'node:test';
import assert from 'node:assert/strict';
import { MAD_LEGACY_CATALOG_DIMENSIONS, MAD_LEGACY_DEFINITION_CATALOG } from '../modules/community/src/community-achievements.ts';

test('MAD LEGACY catalogue keeps approved tiers, families, evidence states, and inactive definitions separate from awards', () => {
  assert.deepEqual(
    MAD_LEGACY_DEFINITION_CATALOG.map(group => [group.family, group.definitions.length]),
    [['PATH', 10], ['SIGNS', 8], ['HONOR', 5], ['MADNESS', 5], ['GLORY', 2]],
  );
  const definitions = MAD_LEGACY_DEFINITION_CATALOG.flatMap(group => [...group.definitions]);
  const ids = definitions.map(definition => definition.id);
  assert.equal(ids.length, 30);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(ids, [
    'P01', 'P02', 'P03', 'P04', 'P05', 'P06', 'P07', 'P08', 'P09', 'P10',
    'S01', 'S02', 'S03', 'S04', 'S05', 'S06', 'S07', 'S08',
    'H01', 'H02', 'H03', 'H04', 'H05',
    'M01', 'M02', 'M03', 'M04', 'M05',
    'G01', 'G02',
  ]);
  for (const definition of definitions) {
    assert.ok(definition.name.ru && definition.name.uk && definition.name.en, `${definition.id} has all three names`);
    assert.ok(definition.criteria.ru && definition.criteria.uk && definition.criteria.en, `${definition.id} has all three criteria summaries`);
    assert.deepEqual(Object.keys(definition).sort(), ['criteria', 'evidenceState', 'id', 'name', 'tiers']);
  }
  const byId = new Map(definitions.map(definition => [definition.id, definition]));
  assert.deepEqual(byId.get('P01').tiers, [3, 6, 12, 18, 24, 36, 60, 96, 120]);
  assert.equal(byId.get('P01').evidenceState, 'blocked');
  assert.deepEqual(byId.get('P02').tiers, [10, 50, 150, 300, 600]);
  assert.deepEqual(byId.get('P03').tiers, [5, 25, 75, 150, 300]);
  assert.deepEqual(byId.get('P08').tiers, [3, 5, 7, 10, 15]);
  assert.deepEqual(byId.get('S07').tiers, [30, 40, 50]);
  for (const id of ['P02', 'P03', 'S07']) assert.equal(byId.get(id).evidenceState, 'aggregate-only');
  for (const id of ['M04', 'M05']) {
    assert.equal(byId.get(id).evidenceState, 'inactive');
    assert.deepEqual(byId.get(id).tiers, []);
    assert.match(byId.get(id).criteria.en, /criteria are not published/i);
  }
  assert.deepEqual(MAD_LEGACY_CATALOG_DIMENSIONS.themes, ['LEGACY', 'COMBAT', 'BROTHERHOOD', 'SERVICE', 'JUNIOR', 'CULTURE', 'COMPETITION']);
  assert.deepEqual(MAD_LEGACY_CATALOG_DIMENSIONS.forms, ['Medal', 'Insignia', 'Order', 'Title', 'Trophy']);
  assert.equal(MAD_LEGACY_CATALOG_DIMENSIONS.rarityAssignment, 'not-specified-per-definition');
});
