import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMatchDate, newestFirst } from '../apps/web/src/match-date.ts';
import { isMatchPage } from '../apps/web/src/match-projection.ts';
import { kyivCalendarBounds, kyivCalendarRangeBounds } from '../modules/matches/src/domain.ts';

test('match date rendering preserves supplied precision and formats instants in Europe/Kyiv seasonal time', () => {
  assert.match(formatMatchDate({ status: 'confirmed', precision: 'date-time', instant: '2026-01-15T10:30:00Z' }, 'en'), /15 Jan 2026, 12:30:00/);
  assert.match(formatMatchDate({ status: 'confirmed', precision: 'date-time', instant: '2026-07-15T10:30:00Z' }, 'en'), /15 Jul 2026, 13:30:00/);
  assert.equal(formatMatchDate({ status: 'confirmed', precision: 'day', day: '2026-01-01' }, 'en'), '1 Jan 2026');
  assert.equal(formatMatchDate({ status: 'confirmed', precision: 'month', month: '2026-02' }, 'en'), 'February 2026');
  assert.equal(formatMatchDate({ status: 'confirmed', precision: 'year', year: 2026 }, 'en'), '2026');
  assert.equal(formatMatchDate({ status: 'unknown' }, 'en'), '—');
});

test('Kyiv calendar periods are half-open local-midnight ranges across DST boundaries', () => {
  assert.deepEqual(kyivCalendarBounds('2026-03-15T12:00:00Z', 'current-month'), {
    from: '2026-02-28T22:00:00.000Z', to: '2026-03-31T21:00:00.000Z',
  });
  assert.deepEqual(kyivCalendarBounds('2026-06-01T00:00:00Z', 'current-year'), {
    from: '2025-12-31T22:00:00.000Z', to: '2026-12-31T22:00:00.000Z',
  });
});

test('custom Kyiv profile range validates dates and has a 23-hour spring-forward day', () => {
  assert.deepEqual(kyivCalendarRangeBounds('2026-03-29', '2026-03-30'), {
    from: '2026-03-28T22:00:00.000Z', to: '2026-03-29T21:00:00.000Z',
  });
  assert.equal(kyivCalendarRangeBounds('2026-02-30', '2026-03-01'), null);
  assert.equal(kyivCalendarRangeBounds('2026-05-01', '2026-05-01'), null);
});

test('latest matches sort granted dates without promoting missing values or mutating the archive page', () => {
  const dates = [
    { status: 'unknown' },
    { status: 'confirmed', precision: 'year', year: 2025 },
    { status: 'confirmed', precision: 'day', day: '2026-01-01' },
    { status: 'confirmed', precision: 'date-time', instant: '2025-12-31T23:30:00Z' },
    { status: 'confirmed', precision: 'month', month: '2026-01' },
    { status: 'confirmed', precision: 'date-time', instant: '2025-12-31T23:55:00Z' },
    { status: 'confirmed', precision: 'day', day: '2026-01-01' },
  ];
  const page = [...dates.map((matchDate, id) => ({ matchDate, id })), { id: 7 }];
  assert.deepEqual(newestFirst(page).map(item => item.id), [5, 3, 2, 6, 4, 1, 0, 7]);
  assert.deepEqual(page.map(item => item.id), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(formatMatchDate(dates[3], 'en', true), '1 Jan 2026, 01:30');
  assert.equal(formatMatchDate(dates[4], 'en', true), 'Jan 2026');
  for (const locale of ['ru', 'uk', 'en']) {
    assert.doesNotMatch(formatMatchDate(dates[2], locale, true), /:/);
    assert.equal(formatMatchDate(dates[1], locale, true), '2025');
    assert.equal(formatMatchDate(dates[0], locale, true), '—');
  }
});

test('home and archive reject invalid calendar fields and malformed side projections', () => {
  const page = fields => ({ projectionContext: '00000000-0000-4000-8000-000000000001',
    items: [{ cardRef: 'synthetic-card', revision: 'v1', ...fields }], nextCursor: null });
  assert.ok(isMatchPage(page({})), 'ungranted fields can be omitted');
  assert.ok(isMatchPage(page({ score: { status: 'unknown' } })));
  assert.ok(!isMatchPage(page({ score: { status: 'confirmed', sides: [{ score: 1 }] } })));
  for (const date of [{ precision: 'month', month: '2026-13' }, { precision: 'day', day: '2026-02-30' },
    { precision: 'date-time', instant: '2026-02-29T07:00:00Z' }]) {
    assert.ok(!isMatchPage(page({ matchDate: { status: 'confirmed', ...date } })));
  }
});
