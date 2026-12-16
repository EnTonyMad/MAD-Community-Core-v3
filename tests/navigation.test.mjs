import test from 'node:test';
import assert from 'node:assert/strict';
import { analyticsPeriodFromHash, analyticsPeriodHash, isCs2Section, PRIMARY_NAVIGATION, productNestedView, sectionFromHash, wrappedPeriodFromHash, wrappedPeriodHash } from '../apps/web/src/navigation.ts';

test('the shared shell keeps seven primary sections and nests analytics under CS2', () => {
  assert.equal(PRIMARY_NAVIGATION.length, 7);
  assert.deepEqual(PRIMARY_NAVIGATION.map(([key]) => key), ['home', 'roster', 'cs2', 'achievements', 'history', 'calendar', 'assembly']);
  assert.equal(sectionFromHash('#analytics'), 'analytics');
  assert.equal(sectionFromHash('#matches'), 'matches');
  assert.equal(isCs2Section(sectionFromHash('#analytics')), true);
  assert.equal(isCs2Section(sectionFromHash('#matches')), true);
  assert.equal(isCs2Section(sectionFromHash('#roster')), false);
});

test('hash history resolves all primary navigation destinations and defaults safely to Home', () => {
  for (const [key] of PRIMARY_NAVIGATION) {
    const target = key === 'cs2' ? '#matches' : `#${key}`;
    assert.ok(sectionFromHash(target), `${target} resolves`);
  }
  assert.equal(sectionFromHash(''), 'home');
  assert.equal(sectionFromHash('#unknown'), 'home');
});

test('approved nested destinations keep the parent selected and reject unknown routes', () => {
  for (const [parent, view] of [['roster', 'junior'], ['history', 'media'], ['history', 'wrapped'], ['assembly', 'charter']]) {
    const hash = `#${parent}/${view}`;
    assert.equal(sectionFromHash(hash), parent);
    assert.equal(productNestedView(hash, parent), view);
    assert.equal(productNestedView('#' + parent, parent), null);
    assert.equal(productNestedView(hash, 'home'), null);
    assert.equal(sectionFromHash(hash + '/extra'), 'home');
  }
});

test('Chronicle Wrapped accepts only a safe month or year period on its hash route', () => {
  assert.equal(sectionFromHash('#history/wrapped?period=current-year'), 'history');
  assert.equal(productNestedView('#history/wrapped?period=current-year', 'history'), 'wrapped');
  assert.equal(wrappedPeriodFromHash('#history/wrapped?period=current-year'), 'current-year');
  assert.equal(wrappedPeriodFromHash('#history/wrapped?period=private-ref'), 'current-month');
  assert.equal(wrappedPeriodFromHash('#history/wrapped?period=current-year&period=current-month'), 'current-month');
  assert.equal(wrappedPeriodFromHash('#history/wrapped?profileRef=secret'), 'current-month');
  assert.equal(wrappedPeriodHash('current-month'), '#history/wrapped?period=current-month');
});

test('analytics period hash restores only valid non-protected filters and keeps legacy links at All', () => {
  assert.deepEqual(analyticsPeriodFromHash('#analytics'), { period: 'all', from: '', to: '' });
  assert.equal(sectionFromHash('#analytics?period=current-year'), 'analytics');
  assert.deepEqual(analyticsPeriodFromHash('#analytics?period=current-month'), { period: 'current-month', from: '', to: '' });
  const custom = { period: 'custom', from: '2026-03-01', to: '2026-04-01' };
  const customHash = analyticsPeriodHash(custom);
  assert.equal(customHash, '#analytics?period=custom&from=2026-03-01&to=2026-04-01');
  assert.deepEqual(analyticsPeriodFromHash(customHash), custom);
  for (const invalid of [
    '#analytics?period=custom',
    '#analytics?period=custom&from=2026-02-30&to=2026-03-01',
    '#analytics?period=custom&from=2026-04-01&to=2026-03-01',
    '#analytics?period=current-month&from=2026-03-01&to=2026-04-01',
    '#analytics?period=custom&from=2026-03-01&to=2026-04-01&profileRef=private',
    '#analytics?period=current-month&period=current-year',
  ]) assert.deepEqual(analyticsPeriodFromHash(invalid), { period: 'all', from: '', to: '' }, invalid);
  assert.equal(analyticsPeriodHash({ period: 'custom', from: '', to: '' }), '#analytics');
});
