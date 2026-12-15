import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startConnectedMatchesDemo } from './demo-connected-matches.mjs';

const playwrightModule = process.env.PLAYWRIGHT_MODULE ?? 'playwright';
const require = createRequire(import.meta.url);
const { chromium } = require(playwrightModule);
const artifactDir = path.resolve(process.env.VR01_ARTIFACT_DIR ?? '/tmp/vr01-artifacts');
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const candidateHead = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
await mkdir(artifactDir, { recursive: true });
const demo = await startConnectedMatchesDemo({ port: 0 });
const goodBody = await (await fetch(`${demo.url}/api/community-life/home`)).json();
const restrictedBody = {
  chronicle: { status: 'restricted' }, calendar: { status: 'restricted' },
  assembly: { status: 'restricted' }, lobby: { status: 'unavailable' },
};
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  args: ['--no-sandbox'],
});

const addInstrumentation = async page => page.addInitScript(() => {
  const metrics = { states: [], sizes: [], shifts: [], focus: [], scroll: [], widgetAdds: 0 };
  Object.defineProperty(window, '__vr01', { value: metrics, configurable: false });
  const ids = new WeakMap();
  let nextId = 0;
  let lastSignature = '';
  const observeSizes = new ResizeObserver(entries => {
    for (const entry of entries) {
      const element = entry.target;
      const label = element.id || (element.classList?.contains('community-life__widget') ? element.querySelector('h2')?.innerText : '#root') || 'element';
      const height = Number(entry.contentRect.height.toFixed(2));
      const previous = metrics.sizes.at(-1);
      if (!previous || previous.label !== label || previous.height !== height) metrics.sizes.push({ t: performance.now(), label, height });
    }
  });
  const snapshot = () => {
    const root = document.querySelector('#root');
    if (!root) return;
    observeSizes.observe(root);
    const widgets = Array.from(document.querySelectorAll('.community-life__widget')).map(element => {
      if (!ids.has(element)) { ids.set(element, ++nextId); metrics.widgetAdds++; observeSizes.observe(element); }
      return {
        id: ids.get(element), title: element.querySelector('h2')?.innerText,
        loading: element.innerText.includes('Загрузка…'),
        error: element.innerText.includes('Не удалось загрузить'),
        restricted: element.innerText.includes('Доступ ограничен'),
        height: Number(element.getBoundingClientRect().height.toFixed(2)),
      };
    });
    const state = {
      t: performance.now(), sha: document.body.innerText.match(/[0-9a-f]{40}/)?.[0] ?? null,
      url: location.href, viewport: [innerWidth, innerHeight], scrollY,
      focus: document.activeElement?.tagName + ':' + (document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent?.trim().slice(0, 20)),
      rootHeight: Number(root.getBoundingClientRect().height.toFixed(2)), widgets,
    };
    const signature = JSON.stringify({
      url: state.url, loading: widgets.map(x => x.loading), error: widgets.map(x => x.error), restricted: widgets.map(x => x.restricted),
      ids: widgets.map(x => x.id), heights: widgets.map(x => x.height), rootHeight: state.rootHeight,
      scrollY: state.scrollY, focus: state.focus,
    });
    if (signature !== lastSignature) { metrics.states.push(state); lastSignature = signature; }
  };
  const mutations = new MutationObserver(snapshot);
  mutations.observe(document, { subtree: true, childList: true, characterData: true });
  document.addEventListener('focusin', event => metrics.focus.push({ t: performance.now(), target: event.target?.tagName, text: event.target?.textContent?.trim().slice(0, 30) }), true);
  window.addEventListener('scroll', () => metrics.scroll.push({ t: performance.now(), y: scrollY }), { passive: true });
  try {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (entry.hadRecentInput) continue;
        metrics.shifts.push({ t: entry.startTime, value: entry.value, sources: entry.sources?.map(source => source.node?.className ?? source.node?.nodeName) ?? [] });
      }
    }).observe({ type: 'layout-shift', buffered: true });
  } catch { /* Layout Shift API is optional in Chromium builds. */ }
  snapshot();
});

async function makeScenario(name, { viewport = { width: 1440, height: 900 }, responseFor, summaryResponseFor } = {}) {
  const page = await browser.newPage({ viewport });
  await addInstrumentation(page);
  const started = [];
  const startWaiters = new Map();
  const finishWaiters = new Map();
  const finished = new Map();
  const summaryFinishWaiters = new Map();
  const summaryFinished = new Map();
  let summaryRequests = 0;
  let activeSummaryRequests = 0;
  let maxActiveSummaryRequests = 0;
  let active = 0;
  let maxActive = 0;
  const waitStarted = number => started.length >= number ? Promise.resolve(started[number - 1])
    : new Promise(resolve => { const list = startWaiters.get(number) ?? []; list.push(resolve); startWaiters.set(number, list); });
  const waitFinished = number => finished.has(number) ? Promise.resolve(finished.get(number))
    : new Promise(resolve => { const list = finishWaiters.get(number) ?? []; list.push(resolve); finishWaiters.set(number, list); });
  const waitSummaryStarted = number => summaryRequests >= number ? Promise.resolve()
    : new Promise(resolve => { const list = summaryStartWaiters.get(number) ?? []; list.push(resolve); summaryStartWaiters.set(number, list); });
  const summaryStartWaiters = new Map();
  const summaryStartedAt = [];
  const waitSummaryFinished = number => summaryFinished.has(number) ? Promise.resolve(summaryFinished.get(number))
    : new Promise(resolve => { const list = summaryFinishWaiters.get(number) ?? []; list.push(resolve); summaryFinishWaiters.set(number, list); });
  let requests = 0;
  await page.route('**/api/community-life/home', async route => {
    const number = ++requests;
    const stamp = Date.now();
    started.push(stamp);
    startWaiters.get(number)?.forEach(resolve => resolve(stamp));
    active++; maxActive = Math.max(maxActive, active);
    try {
      if (responseFor) {
        const action = await responseFor({ number, route, demo, goodBody, restrictedBody });
        if (action) return;
      }
      await route.fulfill({ response: await route.fetch() });
    } finally {
      active--;
      finished.set(number, Date.now());
      finishWaiters.get(number)?.forEach(resolve => resolve(finished.get(number)));
      finishWaiters.delete(number);
    }
  });
  await page.route('**/api/matches/summary**', async route => {
    const number = ++summaryRequests;
    summaryStartedAt.push(Date.now());
    summaryStartWaiters.get(number)?.forEach(resolve => resolve());
    activeSummaryRequests++;
    maxActiveSummaryRequests = Math.max(maxActiveSummaryRequests, activeSummaryRequests);
    try {
      if (summaryResponseFor) {
        const action = await summaryResponseFor({ number, route, demo });
        if (action) return;
      }
      await route.fulfill({ response: await route.fetch() });
    } finally {
      activeSummaryRequests--;
      summaryFinished.set(number, Date.now());
      summaryFinishWaiters.get(number)?.forEach(resolve => resolve(summaryFinished.get(number)));
      summaryFinishWaiters.delete(number);
    }
  });
  await page.goto(`${demo.url}/public-preview.html#home`, { waitUntil: 'domcontentloaded' });
  await page.getByText('Синтетическое событие MAD', { exact: true }).waitFor({ timeout: 8000 });
  const initialWidget = await page.locator('.community-life__widget').nth(1).elementHandle();
  return { name, page, started, summaryStartedAt, waitStarted, waitFinished, waitSummaryStarted, waitSummaryFinished, initialWidget, get requests() { return requests; }, get maxActive() { return maxActive; }, get activeRequests() { return active; }, get summaryRequests() { return summaryRequests; }, get maxActiveSummaryRequests() { return maxActiveSummaryRequests; } };
}

const waitForReady = async page => page.getByText('Синтетическое событие MAD', { exact: true }).waitFor({ timeout: 8000 });
const noLoading = async page => assert.equal(await page.locator('.community-life__empty').filter({ hasText: 'Загрузка…' }).count(), 0);
const getMetrics = async page => page.evaluate(() => window.__vr01);
const report = { baseline: '73bf685cb96336d05a55069b7db36f452145513c', candidateHead, localBuild: true, scenarios: {} };

try {
  const normal = await makeScenario('normal');
  const initialWidget = normal.initialWidget;
  const initialMetrics = await getMetrics(normal.page);
  assert.ok(initialMetrics.widgetAdds >= 4, 'widget observer must track rendered UI nodes');
  const renderedSha = initialMetrics.states.find(state => state.sha)?.sha;
  assert.equal(renderedSha, candidateHead, 'local page metadata must match the exact candidate HEAD');
  const initialReadyIndex = initialMetrics.states.findIndex(state => state.widgets.length > 0 && state.widgets.every(widget => !widget.loading && !widget.error && !widget.restricted));
  assert.ok(initialReadyIndex >= 0, 'initial loading must reach a confirmed ready state');
  const initialShiftCount = initialMetrics.shifts.length;
  const beforeHeight = await normal.page.locator('.community-life__widget').nth(1).evaluate(element => element.getBoundingClientRect().height);

  for (const [index, expected, archiveExpected] of [[2, 'Refresh Community Life', 'Refresh'], [1, 'Оновити стрічку MAD', 'Оновити'], [0, 'Обновить ленту MAD', 'Обновить']]) {
    await normal.page.locator('.locale-button').nth(index).click();
    await normal.page.getByRole('button', { name: expected, exact: true }).waitFor();
    await normal.page.locator('.archive-summary .panel-head').getByRole('button', { name: archiveExpected, exact: true }).waitFor();
  }
  const sharedControlStyle = await normal.page.evaluate(() => {
    const nodes = [document.querySelector('.archive-summary .panel-head .button.quiet'), document.querySelector('.home-page button.button.quiet')].filter(Boolean);
    return nodes.slice(0, 2).map(node => {
      const style = getComputedStyle(node);
      return { className: node.className, height: style.height, radius: style.borderRadius, font: style.font, padding: style.padding, shadow: style.boxShadow, background: style.backgroundImage };
    });
  });
  assert.equal(sharedControlStyle.length, 2);
  assert.deepEqual(sharedControlStyle[0], sharedControlStyle[1], 'manual refresh controls reuse the same quiet Button tokens');
  const visibility = async state => normal.page.evaluate(next => {
    if (!Object.prototype.hasOwnProperty.call(document, '__testVisibility')) {
      Object.defineProperty(document, '__testVisibility', { value: 'visible', writable: true, configurable: true });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => document.__testVisibility });
    }
    document.__testVisibility = next;
    document.dispatchEvent(new Event('visibilitychange'));
    if (next === 'visible') window.dispatchEvent(new Event('focus'));
  }, state);
  await visibility('hidden');
  await normal.page.waitForTimeout(100);
  assert.equal(normal.requests, 1, 'hidden visibility does not issue an additional read');
  await visibility('visible');
  await normal.waitStarted(2);
  await normal.waitSummaryStarted(2);
  await waitForReady(normal.page);
  await noLoading(normal.page);
  assert.equal(await initialWidget.evaluate(element => element.isConnected), true, 'background refresh must not remount the confirmed widget');
  const afterHeight = await normal.page.locator('.community-life__widget').nth(1).evaluate(element => element.getBoundingClientRect().height);
  assert.equal(afterHeight, beforeHeight, 'background refresh should preserve widget height');
  assert.equal(normal.maxActive, 1, 'poll requests must stay serialized');
  const normalMetrics = await getMetrics(normal.page);
  assert.equal(normalMetrics.shifts.length, initialShiftCount, 'a ready-state background poll must add no layout shifts');
  assert.ok(normalMetrics.states.slice(initialReadyIndex + 1).every(state => state.widgets.every(widget => !widget.loading)), 'background refresh must not regress ready widgets to loading');
  await normal.page.waitForTimeout(5500);
  assert.equal(normal.requests, 3, 'active Community Life checks protected access on the five-second cadence');
  assert.equal(normal.summaryRequests, 3, 'active archive summary checks protected access on the five-second cadence');
  const communityPollInterval = normal.started[2] - normal.started[1];
  const summaryPollInterval = normal.summaryStartedAt[2] - normal.summaryStartedAt[1];
  assert.ok(communityPollInterval >= 4500 && communityPollInterval < 8000, `Community Life poll should be near five seconds, got ${communityPollInterval}ms`);
  assert.ok(summaryPollInterval >= 4500 && summaryPollInterval < 8000, `archive summary poll should be near five seconds, got ${summaryPollInterval}ms`);
  assert.equal(normal.maxActive, 1, 'Community Life periodic reads stay serialized');
  assert.equal(normal.maxActiveSummaryRequests, 1, 'archive summary periodic reads stay serialized');
  await normal.page.locator('.locale-button').nth(0).click();
  await normal.page.getByRole('button', { name: 'Обновить ленту MAD', exact: true }).click();
  await normal.waitStarted(4);
  await waitForReady(normal.page);
  await normal.page.screenshot({ path: path.join(artifactDir, 'home-1440x900.png') });
  report.scenarios.normal = { requests: normal.requests, archiveSummaryRequests: normal.summaryRequests, maxConcurrentRequests: normal.maxActive, maxConcurrentArchiveSummaryRequests: normal.maxActiveSummaryRequests, communityPollIntervalMs: communityPollInterval, summaryPollIntervalMs: summaryPollInterval, initialWidgetStillConnected: true, heightBefore: beforeHeight, heightAfter: afterHeight, activeProtectedChecksEveryFiveSeconds: true, hiddenTabPaused: true, manualRefreshPassed: true, localizedRefreshLabels: ['ru', 'uk', 'en'], sharedControlStyle, layoutShiftsBeforeRefresh: initialShiftCount, layoutShiftsAfterRefresh: normalMetrics.shifts.length, metrics: normalMetrics };

  let resolveSlowStarted;
  const slowSignal = new Promise(resolve => { resolveSlowStarted = resolve; });
  const slow = await makeScenario('slow', { responseFor: async ({ number, route }) => {
    if (number !== 2) return false;
    resolveSlowStarted();
    await new Promise(resolve => setTimeout(resolve, 1600));
    await route.fulfill({ response: await route.fetch() });
    return true;
  } });
  await slow.page.getByRole('button', { name: 'Обновить ленту MAD', exact: true }).click();
  await slowSignal;
  await slow.page.waitForTimeout(500);
  assert.equal(await slow.page.getByText('Синтетическое событие MAD', { exact: true }).count(), 1, 'last allowed content stays visible while refresh is slow');
  await noLoading(slow.page);
  assert.equal(await slow.initialWidget.evaluate(element => element.isConnected), true);
  await slow.page.locator('.community-life__widget').nth(1).scrollIntoViewIfNeeded();
  await noLoading(slow.page);
  assert.equal(slow.activeRequests, 1, 'the screenshot must capture the pending slow response');
  const slowPendingMetrics = await getMetrics(slow.page);
  assert.ok(slowPendingMetrics.states.at(-1).widgets.every(widget => !widget.loading), 'slow refresh must leave confirmed widgets ready');
  await slow.page.screenshot({ path: path.join(artifactDir, 'home-slow-refresh-1440x900.png') });
  await slow.waitFinished(2);
  await waitForReady(slow.page);
  assert.equal(slow.maxActive, 1);
  report.scenarios.slow = { requests: slow.requests, maxConcurrentRequests: slow.maxActive, retainedDuringPendingRequest: true, states: slowPendingMetrics.states };

  const error = await makeScenario('error-recovery', { responseFor: async ({ number, route }) => {
    if (number === 2) { await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"temporary_unavailable"}' }); return true; }
    return false;
  } });
  await error.page.getByRole('button', { name: 'Обновить ленту MAD', exact: true }).click();
  await error.waitStarted(2);
  await error.waitFinished(2);
  assert.equal(await error.page.getByText('Синтетическое событие MAD', { exact: true }).count(), 1, 'temporary HTTP 503 preserves last allowed content');
  await noLoading(error.page);
  await error.page.getByRole('button', { name: 'Обновить ленту MAD', exact: true }).click();
  await error.waitStarted(3);
  await waitForReady(error.page);
  assert.equal(error.maxActive, 1, 'error retry must not overlap the prior request');
  report.scenarios.errorRecovery = { requests: error.requests, maxConcurrentRequests: error.maxActive, retainedAfter503: true, metrics: await getMetrics(error.page) };

  const summaryError = await makeScenario('summary-error-recovery', { summaryResponseFor: async ({ number, route }) => {
    if (number === 2) { await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"temporary_unavailable"}' }); return true; }
    return false;
  } });
  await summaryError.waitSummaryStarted(2);
  await summaryError.waitSummaryFinished(2);
  assert.ok(await summaryError.page.locator('.archive-summary__grid').count() > 0, 'temporary HTTP 503 preserves the last confirmed protected summary');
  await summaryError.waitSummaryStarted(3);
  await summaryError.waitSummaryFinished(3);
  assert.ok(await summaryError.page.locator('.archive-summary__grid').count() > 0, 'protected summary recovers on the next periodic check');
  assert.equal(summaryError.maxActiveSummaryRequests, 1, 'archive summary checks never overlap');
  report.scenarios.summaryErrorRecovery = { requests: summaryError.summaryRequests, maxConcurrentRequests: summaryError.maxActiveSummaryRequests, retainedAfter503: true, recoveredOnNextCheck: true };

  const revoke = await makeScenario('revocation', { responseFor: async ({ number, route, restrictedBody }) => {
    if (number !== 2) return false;
    await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify(restrictedBody) });
    return true;
  } });
  await revoke.waitStarted(2);
  assert.ok(revoke.started[1] - revoke.started[0] >= 4500, 'idle access revalidation occurs without a user action after the five-second interval');
  await revoke.page.getByText('Доступ ограничен.', { exact: true }).first().waitFor({ timeout: 8000 });
  assert.equal(await revoke.page.getByText('Синтетическое событие MAD', { exact: true }).count(), 0, 'revoked projection is removed immediately');
  await revoke.page.locator('.community-life__widget').nth(1).scrollIntoViewIfNeeded();
  report.scenarios.revocation = { requests: revoke.requests, userActionBeforeDetection: false, httpStatus: 401, staleContentCleared: true, metrics: await getMetrics(revoke.page) };
  await revoke.page.screenshot({ path: path.join(artifactDir, 'home-revoked-1440x900.png') });

  const revoke403 = await makeScenario('forbidden', { responseFor: async ({ number, route }) => {
    if (number !== 2) return false;
    await route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"restricted"}' });
    return true;
  } });
  await revoke403.waitStarted(2);
  assert.ok(revoke403.started[1] - revoke403.started[0] >= 4500, 'idle forbidden response occurs on the protected revalidation cadence');
  await revoke403.page.getByText('Доступ ограничен.', { exact: true }).first().waitFor({ timeout: 8000 });
  assert.equal(await revoke403.page.getByText('Синтетическое событие MAD', { exact: true }).count(), 0, 'HTTP 403 clears the last allowed projection');
  report.scenarios.forbidden = { requests: revoke403.requests, userActionBeforeDetection: false, httpStatus: 403, staleContentCleared: true };

  await normal.page.locator('#main-nav-list a[href="#roster"]').click();
  await normal.page.waitForURL(/#roster$/);
  assert.equal(await initialWidget.evaluate(element => element.isConnected), false, 'normal section navigation unmounts the prior section');
  await normal.page.locator('#main-nav-list a[href="#home"]').click();
  await normal.page.waitForURL(/#home$/);
  await waitForReady(normal.page);
  const afterNavNode = await normal.page.locator('.community-life__widget').nth(1).elementHandle();
  assert.equal(await afterNavNode.evaluate(element => element.isConnected), true);
  await normal.page.reload({ waitUntil: 'domcontentloaded' });
  await waitForReady(normal.page);
  report.navigation = { hashNavigation: 'roster→home passed', fullReload: 'passed', oldSectionNodeDetached: true, focus: await normal.page.evaluate(() => document.activeElement?.tagName), scrollY: await normal.page.evaluate(() => scrollY) };

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await addInstrumentation(mobile);
  await mobile.route('**/api/community-life/home', async route => route.fulfill({ response: await route.fetch() }));
  await mobile.goto(`${demo.url}/public-preview.html#home`, { waitUntil: 'domcontentloaded' });
  await waitForReady(mobile);
  report.mobile = { viewport: [390, 844], scrollWidth: await mobile.evaluate(() => document.documentElement.scrollWidth), clientWidth: await mobile.evaluate(() => document.documentElement.clientWidth), rootHeight: await mobile.locator('#root').evaluate(element => element.getBoundingClientRect().height), metrics: await getMetrics(mobile) };
  await mobile.screenshot({ path: path.join(artifactDir, 'home-390x844.png') });
  assert.equal(report.mobile.scrollWidth, report.mobile.clientWidth, 'mobile home has no horizontal overflow');

  await Promise.all([normal.page.close(), slow.page.close(), error.page.close(), summaryError.page.close(), revoke.page.close(), revoke403.page.close(), mobile.close()]);
  await writeFile(path.join(artifactDir, 'vr01-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ artifactDir, navigation: report.navigation, mobile: { viewport: report.mobile.viewport, scrollWidth: report.mobile.scrollWidth, clientWidth: report.mobile.clientWidth }, scenarios: Object.fromEntries(Object.entries(report.scenarios).map(([key, value]) => [key, { requests: value.requests, archiveSummaryRequests: value.archiveSummaryRequests, maxConcurrentRequests: value.maxConcurrentRequests, maxConcurrentArchiveSummaryRequests: value.maxConcurrentArchiveSummaryRequests, userActionBeforeDetection: value.userActionBeforeDetection, httpStatus: value.httpStatus, staleContentCleared: value.staleContentCleared, retainedDuringPendingRequest: value.retainedDuringPendingRequest, retainedAfter503: value.retainedAfter503, recoveredOnNextCheck: value.recoveredOnNextCheck }])) }, null, 2));
} finally {
  await browser.close();
  await demo.close();
}
