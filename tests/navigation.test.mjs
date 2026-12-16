import test from 'node:test';
import assert from 'node:assert/strict';
import { isCs2Section, PRIMARY_NAVIGATION, productNestedView, sectionFromHash, wrappedPeriodFromSearch } from '../apps/web/src/navigation.ts';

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

test('collective Wrapped period is a non-personal URL value with a safe monthly default', () => {
  assert.equal(wrappedPeriodFromSearch(''), 'current-month');
  assert.equal(wrappedPeriodFromSearch('?wrappedPeriod=current-year'), 'current-year');
  assert.equal(wrappedPeriodFromSearch('?wrappedPeriod=profile-private-ref'), 'current-month');
  assert.equal(wrappedPeriodFromSearch('?wrappedPeriod=current-year&wrappedPeriod=current-month'), 'current-month');
  assert.equal(productNestedView('#history/wrapped?period=current-year', 'history'), 'wrapped');
});
