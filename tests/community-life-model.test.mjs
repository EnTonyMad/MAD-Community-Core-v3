import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assemblyThreads,
  calendarEvents,
  chronicleEntries,
  createLobbyDemoState,
  eventsForMonth,
  filterChronicle,
  monthCalendarDays,
  shiftMonth,
  updateLobbyDemo,
} from '../apps/web/src/community-life/community-life-model.mjs';

test('Chronicle filters its synthetic records by year and returns to all records', () => {
  assert.equal(filterChronicle(chronicleEntries, 2026).length, 2);
  assert.equal(filterChronicle(chronicleEntries, 2025).length, 1);
  assert.equal(filterChronicle(chronicleEntries, 'all').length, chronicleEntries.length);
});

test('calendar periods navigate across year boundaries and render complete Monday-first grids', () => {
  assert.deepEqual(shiftMonth({ year: 2026, month: 11 }, 1), { year: 2027, month: 0 });
  assert.deepEqual(shiftMonth({ year: 2027, month: 0 }, -1), { year: 2026, month: 11 });
  const december = monthCalendarDays(2026, 11);
  assert.equal(december.length % 7, 0);
  assert.deepEqual(december.filter(Boolean), Array.from({ length: 31 }, (_, index) => index + 1));
  const february = monthCalendarDays(2027, 1);
  assert.equal(february.length % 7, 0);
  assert.deepEqual(february.filter(Boolean), Array.from({ length: 28 }, (_, index) => index + 1));
});

test('calendar returns only events in the currently selected month', () => {
  assert.deepEqual(eventsForMonth(calendarEvents, { year: 2026, month: 11 }).map(event => event.date), ['2026-12-12', '2026-12-24']);
  assert.deepEqual(eventsForMonth(calendarEvents, { year: 2027, month: 0 }).map(event => event.date), ['2027-01-08']);
  assert.equal(eventsForMonth(calendarEvents, { year: 2030, month: 0 }).length, 0);
});

test('Assembly fixtures expose discussion threads and synthetic replies without a vote action', () => {
  assert.equal(assemblyThreads.length, 2);
  assert.ok(assemblyThreads.every(thread => thread.comments.length > 0));
  assert.ok(assemblyThreads.every(thread => !('votes' in thread) && !('poll' in thread)));
});

test('Lobby actions mutate only local synthetic state and preserve notification order', () => {
  const initial = createLobbyDemoState();
  assert.deepEqual(initial, { interested: false, compositionReady: false, invitationAccepted: false, notifications: [] });
  const interested = updateLobbyDemo(initial, 'interest');
  const lineup = updateLobbyDemo(interested, 'compose');
  const invitation = updateLobbyDemo(lineup, 'accept-invite');
  assert.equal(initial.interested, false, 'prior snapshots are immutable');
  assert.equal(interested.interested, true);
  assert.equal(lineup.compositionReady, true);
  assert.equal(invitation.invitationAccepted, true);
  assert.deepEqual(invitation.notifications, ['interest-added', 'synthetic-lineup-ready', 'synthetic-invitation-accepted']);
});
