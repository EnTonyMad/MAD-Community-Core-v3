import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCharterRevisionImport } from '../apps/web/src/community-life/charter-import.ts';

test('complete Charter file preserves all localized sections and requires independent confirmation and an explicit nullable effective date', () => {
  const text = { ru: 'Синтетический пункт', uk: 'Синтетичний пункт', en: 'Synthetic clause' };
  const draft = { revisionId: 'synthetic-1', versionLabel: 'Synthetic v1', effectiveAt: '2026-12-26T00:00:00Z', sourceRef: 'synthetic-source', title: text, summary: text,
    sections: Array.from({ length: 9 }, (_, i) => ({ sectionId: `section-${i + 1}`, number: String(i + 1), heading: text, paragraphs: [text, text] })), confirmCritical: false };
  for (const metadata of [
    { revisionId: null }, { revisionId: 'invalid id' }, { revisionId: 'x'.repeat(81) },
    { versionLabel: null }, { versionLabel: ' ' }, { versionLabel: 'x'.repeat(61) },
    { sourceRef: null }, { sourceRef: ' ' }, { sourceRef: 'x'.repeat(201) },
  ]) {
    assert.equal(parseCharterRevisionImport(JSON.stringify({ ...draft, effectiveAt: null, ...metadata }), true), null);
  }
  assert.deepEqual(parseCharterRevisionImport(JSON.stringify(draft), true), { ...draft, confirmCritical: true });
  assert.equal(parseCharterRevisionImport(JSON.stringify({ ...draft, confirmCritical: true }), false), null);
  assert.equal(parseCharterRevisionImport(JSON.stringify({ ...draft, effectiveAt: null }), true).effectiveAt, null);
  assert.equal(parseCharterRevisionImport(JSON.stringify({ ...draft, effectiveAt: '' }), true), null);
  assert.equal(parseCharterRevisionImport(JSON.stringify({ ...draft, sections: [] }), true), null);
  assert.equal(parseCharterRevisionImport(JSON.stringify({ ...draft, extra: 'not allowed' }), true), null);
});
