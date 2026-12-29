import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';

const projectionContext = '00000000-0000-4000-8000-000000000081';
const homeRosterFixture = Array.from({ length: 29 }, (_, index) => ({
  profileRef: `preview-${String(index).padStart(64, '0')}`,
  nickname: index === 1 ? 'SyntheticLongMemberName' : `SyntheticMember${String(index + 1).padStart(2, '0')}`,
  role: 'Member',
}));
function summary(url) {
  const period = url.searchParams.get('period') ?? 'all';
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');
  const scope = url.searchParams.get('scope') ?? 'all';
  const values = scope === 'strict'
    ? { eligibleMatches: 0, knownOutcomeMatches: 0, unknownOutcomeMatches: 0, wins: 0, draws: 0, losses: 0, winPercent: null }
    : scope === 'historical'
      ? { eligibleMatches: 2, knownOutcomeMatches: 1, unknownOutcomeMatches: 1, wins: 1, draws: 0, losses: 0, winPercent: 100 }
      : { eligibleMatches: 3, knownOutcomeMatches: 2, unknownOutcomeMatches: 1, wins: 1, draws: 0, losses: 1, winPercent: 50 };
  return {
    eligibleMatches: values.eligibleMatches,
    knownOutcomeMatches: values.knownOutcomeMatches,
    unknownOutcomeMatches: values.unknownOutcomeMatches,
    dateUncertainMatches: 1,
    confirmedOutcomes: { wins: values.wins, draws: values.draws, losses: values.losses },
    winPercent: values.winPercent,
    metrics: { kd: 'unknown', adr: 'unknown', headshotPercent: 'unknown', rating: 'unknown' },
    coverage: 'unknown',
    maximumKills: { status: 'unknown' },
    period,
    ...(period === 'custom' ? { from, to } : {}),
  };
}

async function startServer() {
  const webRoot = resolve(fileURLToPath(new URL('../apps/web/dist/', import.meta.url)));
  let summaryDenied = false;
  const summaryCalls = [];
  const server = createServer(async (incoming, outgoing) => {
    const url = new URL(incoming.url ?? '/', 'http://127.0.0.1');
    const json = (status, value) => {
      outgoing.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      outgoing.end(JSON.stringify(value));
    };
    if (url.pathname === '/api/matches/summary') {
      summaryCalls.push({ period: url.searchParams.get('period'), scope: url.searchParams.get('scope') ?? 'all' });
      if (summaryDenied) return json(403, { error: 'restricted' });
      return json(200, summary(url));
    }
    if (url.pathname === '/api/matches/coverage') return json(503, { error: 'unavailable' });
    if (url.pathname === '/api/matches') return json(200, {
      projectionContext, items: [{ cardRef: 'synthetic-home-match', revision: 'fixture-r1',
        matchDate: { status: 'confirmed', precision: 'day', day: '2026-12-20' },
        map: { status: 'confirmed', name: 'Fixture Map' }, result: 'unknown',
        score: { status: 'unknown' }, completeness: 'incomplete' }], nextCursor: null,
    });
    if (url.pathname === '/api/roster') return json(200, { projectionContext, items: homeRosterFixture });
    if (url.pathname.startsWith('/api/')) return json(503, { error: 'unavailable' });

    let filename = resolve(webRoot, `.${decodeURIComponent(url.pathname === '/' ? '/public-preview.html' : url.pathname)}`);
    if (!filename.startsWith(`${webRoot}/`)) { outgoing.writeHead(404); outgoing.end(); return; }
    try { if ((await stat(filename)).isDirectory()) filename = join(filename, 'index.html'); }
    catch { outgoing.writeHead(404); outgoing.end(); return; }
    outgoing.writeHead(200, { 'content-type': new Map([['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8'], ['.svg', 'image/svg+xml']]).get(extname(filename)) ?? 'application/octet-stream' });
    outgoing.end(await readFile(filename));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Home test server did not bind');
  return {
    url: `http://127.0.0.1:${address.port}`,
    summaryCalls,
    setSummaryDenied(value) { summaryDenied = value; },
    close: () => new Promise(resolveClose => server.close(resolveClose)),
  };
}

test('Home compact summary keeps scope, unknowns, denied state and responsive layout (synthetic fixture)', { timeout: 30000 }, async t => {
  const server = await startServer();
  let browser;
  t.after(async () => { await browser?.close(); await server.close(); });
  const chromiumPath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  const page = await browser.newPage({ viewport: { width: 1363, height: 936 } });
  let releaseInitialRoster;
  let rosterIntercepted;
  const initialRosterGate = new Promise(resolveGate => { releaseInitialRoster = resolveGate; });
  const initialRosterStarted = new Promise(resolveStarted => { rosterIntercepted = resolveStarted; });
  let holdInitialRoster = true;
  await page.route('**/api/roster', async route => {
    if (!holdInitialRoster) return route.continue();
    holdInitialRoster = false;
    rosterIntercepted();
    await initialRosterGate;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ projectionContext, items: homeRosterFixture }) });
  });
  await page.goto(`${server.url}/public-preview.html#home`, { waitUntil: 'domcontentloaded' });
  await initialRosterStarted;
  await page.evaluate(() => {
    const values = [0, ...Array(27).fill(0.999999)];
    window.__madFaceRandomCalls = 0;
    Math.random = () => { const value = values[window.__madFaceRandomCalls] ?? 0.5; window.__madFaceRandomCalls++; return value; };
  });
  releaseInitialRoster();
  const compact = page.locator('.archive-summary--home-compact');
  await compact.locator('.archive-summary__home-grid').waitFor();
  assert.equal(await compact.locator('#archive-summary-period').inputValue(), 'all');
  assert.equal(await compact.locator('#archive-summary-scope').inputValue(), 'all');
  assert.match(await compact.innerText(), /3/);
  assert.match(await compact.innerText(), /1 \/ 0 \/ 1/);
  assert.ok(await compact.getByRole('link', { name: 'Подробная статистика и разбор' }).count());
  assert.match(await page.locator('.home-match-list').innerText(), /Fixture Map/, 'latest match remains visible in the separate Home panel');
  await page.screenshot({ path: '/tmp/mad-home-compact-desktop.png', fullPage: true });

  const historicalResponse = page.waitForResponse(response => {
    const url = new URL(response.url()); return url.pathname === '/api/matches/summary' && url.searchParams.get('scope') === 'historical';
  });
  await compact.locator('#archive-summary-scope').selectOption('historical');
  assert.equal((await historicalResponse).status(), 200);
  await page.waitForFunction(() => document.querySelector('.archive-summary--home-compact .archive-summary__grid')?.innerText.includes('100'));

  const strictResponse = page.waitForResponse(response => {
    const url = new URL(response.url()); return url.pathname === '/api/matches/summary' && url.searchParams.get('scope') === 'strict';
  });
  await compact.locator('#archive-summary-scope').selectOption('strict');
  assert.equal((await strictResponse).status(), 200);
  await page.waitForFunction(() => {
    const cells = [...document.querySelectorAll('.archive-summary--home-compact .archive-summary__grid .info-cell')];
    return cells.some(cell => cell.querySelector('.info-cell__label')?.textContent === 'WIN%' && cell.querySelector('.info-cell__value')?.textContent?.includes('—'));
  });
  assert.match(await compact.innerText(), /0/);

  server.setSummaryDenied(true);
  const deniedResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/matches/summary' && response.status() === 403);
  await compact.locator('#archive-summary-period').selectOption('current-month');
  assert.equal((await deniedResponse).status(), 403);
  await compact.getByText('Сводка недоступна для текущего доступа.', { exact: true }).waitFor();
  assert.equal(await compact.locator('.archive-summary__home-grid').count(), 0, 'a denied response clears summary values');
  server.setSummaryDenied(false);
  const retryResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/matches/summary' && response.status() === 200 && new URL(response.url()).searchParams.get('period') === 'current-month');
  await compact.getByRole('button', { name: 'Повторить', exact: true }).click();
  assert.equal((await retryResponse).status(), 200);
  await compact.locator('.archive-summary__home-grid').waitFor();

  const face = page.getByRole('button', { name: 'SyntheticLongMemberName', exact: true });
  const initialSample = await page.locator('.home-face-link').evaluateAll(buttons => buttons.map(button => button.lastElementChild?.textContent?.trim() ?? ''));
  assert.equal(initialSample.length, 8, 'Home samples eight rows from the complete active roster');
  assert.equal(new Set(initialSample).size, 8, 'the sample contains no duplicate roster entries');
  assert.ok(initialSample.every(nickname => homeRosterFixture.some(person => person.nickname === nickname)), 'every sampled row comes from the current roster');
  assert.notDeepEqual(initialSample, homeRosterFixture.slice(0, 8).map(person => person.nickname), 'the sample is shuffled across all 29 roster entries');
  assert.equal(initialSample[0], homeRosterFixture[28].nickname, 'the deterministic shuffle can select a roster member beyond the first eight');
  const initialRandomCalls = await page.evaluate(() => window.__madFaceRandomCalls);
  assert.ok(initialRandomCalls >= homeRosterFixture.length - 1, 'the full roster sample uses Fisher–Yates');
  await face.locator('.roster-avatar--compact .roster-avatar-fallback').waitFor({ timeout: 5000 });
  assert.equal(await face.locator('img').count(), 0, 'uncached public avatar uses the MAD fallback');
  for (const width of [390, 320]) {

    await page.setViewportSize({ width, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, `Home has no horizontal overflow at ${width}px`);
    assert.ok(await face.evaluate(button => {
      const cell = button.closest('li').getBoundingClientRect();
      const avatar = button.querySelector('.roster-avatar').getBoundingClientRect();
      const label = button.lastElementChild.getBoundingClientRect();
      return avatar.width > 0 && avatar.left >= cell.left - 1 && avatar.right <= label.left + 1
        && label.right <= cell.right + 1 && button.scrollWidth <= button.clientWidth + 1;
    }), `Avatar and long nickname fit their own column at ${width}px`);
    if (width === 390) {
      const faces = await page.getByRole('region', { name: 'Лица MAD', exact: true }).boundingBox();
      const latestMatches = await page.getByRole('region', { name: 'Последние матчи', exact: true }).boundingBox();
      assert.ok(faces && latestMatches, 'Faces and latest-match UI panels are present');
      assert.ok(faces.y < 844 && latestMatches.y < 844, `Faces and latest matches start in the first mobile viewport (faces=${faces.y}, matches=${latestMatches.y})`);
      assert.ok(faces.y < latestMatches.y, 'Faces appears before latest matches in the mobile reading order');
      assert.equal(await page.getByRole('region', { name: 'Активность сообщества', exact: true }).count(), 0, 'the static activity placeholder is removed');
      assert.equal(await page.getByRole('region', { name: 'MAD Radio', exact: true }).count(), 0, 'the duplicate unavailable Radio card is removed');
      await page.screenshot({ path: '/tmp/mad-home-first-screen-390.png' });
    }
    if (width === 320) await page.screenshot({ path: '/tmp/mad-home-compact-320.png', fullPage: true });
  }

  const radioToggle = page.getByRole('button', { name: 'MAD Radio', exact: true });
  const radioStatus = page.locator('#radio-status');
  assert.equal(await radioStatus.isVisible(), false, 'the unavailable Radio queue starts closed');
  await radioToggle.click();
  assert.equal(await radioToggle.getAttribute('aria-expanded'), 'true');
  assert.match(await radioStatus.innerText(), /Радио не подключено в этой сборке/);
  await page.keyboard.press('Escape');
  assert.equal(await radioStatus.isVisible(), false, 'Escape closes the Radio status panel');
  assert.equal(await radioToggle.evaluate(element => element === document.activeElement), true, 'closing the Radio panel restores focus to its toggle');

  await face.press('Enter');
  await page.waitForURL(url => url.hash === '#roster', { timeout: 5000 });
  await page.locator('main#roster').waitFor();
  await page.goBack();
  await page.waitForURL(url => url.hash === '#home', { timeout: 5000 });
  await face.waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains('home-face-link'), undefined, { timeout: 5000 });
  assert.equal(await face.evaluate(node => node === document.activeElement), true, 'Back restores the initiating synthetic member');
  const restoredSample = await page.locator('.home-face-link').evaluateAll(buttons => buttons.map(button => button.lastElementChild?.textContent?.trim() ?? ''));
  assert.deepEqual(restoredSample, initialSample, 'Back restores the same sample order');
  assert.equal(await page.evaluate(() => window.__madFaceRandomCalls), initialRandomCalls, 'Back does not create a new sample');

  await face.press('Enter');
  await page.locator('main#roster').waitFor();
  // Hold the synthetic response until the user has moved away from the returning card.
  let releaseRoster;
  const pendingRoster = new Promise(resolve => { releaseRoster = resolve; });
  await page.route('**/api/roster', async route => {
    await pendingRoster;
    await route.continue();
  }, { times: 1 });
  await page.goBack();
  await page.locator('main#home').waitFor();
  await radioToggle.focus();
  releaseRoster();
  await face.waitFor({ timeout: 5000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(await radioToggle.evaluate(node => document.activeElement === node), true,
    'a late synthetic roster response preserves the user’s new focus');

  await face.press('Enter');
  await page.locator('main#roster').waitFor();
  await page.route('**/api/roster', route => route.fulfill({ json: {
    projectionContext, items: [{ profileRef: 'preview-' + '1'.repeat(64), nickname: 'SyntheticReplacement', role: 'Member' }],
  } }));
  await page.goBack();
  const facesPanel = page.getByRole('region', { name: 'Лица MAD', exact: true });
  await facesPanel.getByRole('button', { name: 'SyntheticReplacement' }).waitFor({ timeout: 5000 });
  assert.equal(await facesPanel.locator('.home-face-link').count(), 1, 'a roster shorter than eight shows every active member once');
  const rosterLink = facesPanel.getByRole('link', { name: 'Открыть ростер' });
  await page.waitForFunction(() => document.activeElement?.matches('main#home a[href="#roster"]'), undefined, { timeout: 5000 });
  assert.equal(await rosterLink.evaluate(link => document.activeElement === link), true,
    'Back focuses the roster link when a different member occupies the same slot');
});
