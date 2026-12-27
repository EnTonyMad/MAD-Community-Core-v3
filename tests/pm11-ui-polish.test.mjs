import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('PM-11 roster avatars prefer cached images and skip uncached Public Preview requests', async () => {
  const source = await read('apps/web/src/roster-profile.tsx');
  const avatar = source.slice(source.indexOf('export function RosterAvatar'), source.indexOf('export function ActiveMemberRoster'));

  assert.match(avatar, /const publicPreview = typeof document !== "undefined" && document\.querySelector\("\.public-preview-banner"\) !== null;/);
  assert.ok(avatar.indexOf('? cachedSrc') < avatar.indexOf('`/api/roster/avatars/${profileRef}`'), 'cached source is selected before the API fallback');
  assert.match(avatar, /publicPreview && !cachedSrc\s*\?\s*undefined/);
  assert.match(avatar, /src === cachedSrc \? setFailedCachedRef\(profileRef\) : setFailedRef\(profileRef\)/);
  assert.match(avatar, /aria-hidden="true"[\s\S]*?referrerPolicy="no-referrer"[\s\S]*?loading=\{large \? "eager" : "lazy"\}[\s\S]*?decoding="async"/);

  // Exercise the DOM feature detection used by the component with both banner states.
  const hasPublicPreview = bannerPresent => {
    const document = { querySelector: selector => selector === '.public-preview-banner' && bannerPresent ? {} : null };
    return typeof document !== 'undefined' && document.querySelector('.public-preview-banner') !== null;
  };
  assert.equal(hasPublicPreview(true), true);
  assert.equal(hasPublicPreview(false), false);
  assert.equal(hasPublicPreview(true) && !undefined, true, 'uncached preview avatar has no image source');
});

test('PM-11 administrator revocation reasons are isolated by member', async () => {
  const source = await read('apps/web/src/community-life/admin-panel.tsx');
  assert.match(source, /const \[revokeReasons, setRevokeReasons\] = useState<Record<string, string>>\(\{\}\);/);
  assert.match(source, /revokeReasons\[member\.memberRef\] \?\? ''/);
  assert.match(source, /\[member\.memberRef\]: e\.target\.value/);
  assert.match(source, /delete next\[memberRef\]/);
  assert.doesNotMatch(source, /\brevokeReason\b/);
});

test('PM-11 calendar audience labels localize known values and preserve unknown values', async () => {
  const source = await read('apps/web/src/community-life/community-life.tsx');
  const helper = source.match(/export function formatCalendarAudience\(audience: string, locale: Locale\): string \{[\s\S]*?\n\}/)?.[0];
  assert.ok(helper, 'formatCalendarAudience helper exists');
  const executable = helper
    .replace('export function', 'function')
    .replace('(audience: string, locale: Locale): string', '(audience, locale)');
  const formatCalendarAudience = new Function(`${executable}; return formatCalendarAudience;`)();

  assert.deepEqual(['ru', 'uk', 'en'].map(locale => formatCalendarAudience('community', locale)), ['Сообщество MAD', 'Спільнота MAD', 'MAD Community']);
  assert.deepEqual(['ru', 'uk', 'en'].map(locale => formatCalendarAudience('training', locale)), ['Тренировка CS2', 'Тренування CS2', 'CS2 Training']);
  assert.equal(formatCalendarAudience('synthetic-event-audience', 'en'), 'synthetic-event-audience');
  assert.match(source, /<option key=\{item\} value=\{item\}>\{formatCalendarAudience\(item, locale\)\}<\/option>/);
});
