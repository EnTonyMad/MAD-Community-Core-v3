import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMatchDate } from '../apps/web/src/match-date.ts';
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
