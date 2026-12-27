import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { completedWrappedRange } from '../apps/web/src/navigation.ts';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';

const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.woff2', 'font/woff2'],
]);

function makeSummary({ period, from, to, eligible, wins, draws, losses }) {
  const unknownOutcomeMatches = eligible - (wins + draws + losses);
  const knownOutcomeMatches = wins + draws + losses;
  return {
    period,
    ...(period === 'custom' ? { from, to } : {}),
    dateUncertainMatches: 0,
    eligibleMatches: eligible,
    knownOutcomeMatches,
    unknownOutcomeMatches,
    confirmedOutcomes: { wins, draws, losses },
    winPercent: knownOutcomeMatches > 0 ? (100 * wins) / knownOutcomeMatches : null,
    metrics: { kd: 'unknown', adr: 'unknown', headshotPercent: 'unknown', rating: 'unknown' },
    coverage: 'unknown',
    maximumKills: { status: 'unknown' },
    chemistry: [],
  };
}

async function startWrappedServer() {
  const webRoot = resolve(fileURLToPath(new URL('../apps/web/dist/', import.meta.url)));
  const summaryQueries = [];
  let releaseDelayedHistorical = null;

  const server = createServer(async (incoming, outgoing) => {
    const url = new URL(incoming.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/api/matches/summary') {
      const period = url.searchParams.get('period') ?? 'all';
      const from = url.searchParams.get('from') ?? '';
      const to = url.searchParams.get('to') ?? '';
      const scope = url.searchParams.get('scope');
      summaryQueries.push({ period, from, to, scope });

      if (scope === 'historical' && releaseDelayedHistorical) {
        const gate = releaseDelayedHistorical;
        releaseDelayedHistorical = null;
        await gate;
      }

      const counts = scope === 'strict'
        ? { eligible: 0, wins: 0, draws: 0, losses: 0 }
        : scope === 'historical'
          ? { eligible: 12, wins: 7, draws: 1, losses: 2 }
          : { eligible: 15, wins: 7, draws: 1, losses: 2 };

      outgoing.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      outgoing.end(JSON.stringify(makeSummary({ period, from, to, ...counts })));
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      outgoing.writeHead(503, { 'content-type': 'application/json' });
      outgoing.end('{"error":"unavailable"}');
      return;
    }
    const requested = decodeURIComponent(url.pathname === '/' ? '/public-preview.html' : url.pathname);
    let filename = resolve(webRoot, `.${requested}`);
    if (!filename.startsWith(`${webRoot}${process.platform === 'win32' ? '\\' : '/'}`)) {
      outgoing.writeHead(404);
      outgoing.end();
      return;
    }
    try {
      if ((await stat(filename)).isDirectory()) filename = join(filename, 'public-preview.html');
    } catch {
      filename = join(webRoot, 'public-preview.html');
    }
    outgoing.writeHead(200, {
      'content-type': contentTypes.get(extname(filename)) ?? 'application/octet-stream',
      'x-content-type-options': 'nosniff',
    });
    outgoing.end(await readFile(filename));
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Static server did not bind');
  return {
    url: `http://127.0.0.1:${address.port}`,
    summaryQueries,
    delayNextHistorical: () => {
      let resolveDelay;
      releaseDelayedHistorical = new Promise(res => { resolveDelay = res; });
      return () => resolveDelay?.();
    },
    close: () => new Promise(res => server.close(() => res())),
  };
}

test('PD-08D F22 Collective MAD Wrapped: preview-only scope selector, completed period range, strict 0/null WIN%, stale response isolation', { timeout: 60000 }, async t => {
  const server = await startWrappedServer();
  let browser;
  t.after(async () => {
    await browser?.close();
    await server.close();
  });

  const chromiumPath = resolveChromiumExecutablePath(chromium);
  browser = await chromium.launch({ headless: true, ...(chromiumPath ? { executablePath: chromiumPath } : {}) });
  const page = await browser.newPage({ viewport: { width: 393, height: 852 } });

  // 1. Public Preview #history/wrapped renders scope selector (default all).
  await page.goto(`${server.url}/#history/wrapped`, { waitUntil: 'domcontentloaded' });
  await page.locator('.public-preview-banner').waitFor();
  await page.locator('#archive-summary-scope').waitFor();
  assert.equal(await page.locator('#archive-summary-scope').inputValue(), 'all');

  // 2. Select completed previous month -> exact [from, to) + scope=all.
  const expectedRange = completedWrappedRange('previous-month');
  const allMonthRes = page.waitForResponse(res => {
    const u = new URL(res.url());
    return u.pathname === '/api/matches/summary'
      && u.searchParams.get('period') === 'custom'
      && u.searchParams.get('from') === expectedRange.from
      && u.searchParams.get('to') === expectedRange.to
      && u.searchParams.get('scope') === 'all';
  });
  await page.locator('#archive-summary-period').selectOption('previous-month');
  assert.equal((await allMonthRes).status(), 200);
  await page.locator('.archive-summary__grid').waitFor();
  const allText = await page.locator('.archive-summary__grid').innerText();
  assert.match(allText, /Доступные матчи архива/);
  assert.doesNotMatch(allText, /Пригодные MAD-матчи/);
  assert.match(allText, /15/);

  // 3. Switch to historical (delayed), then immediately switch to strict before historical resolves.
  const releaseHistorical = server.delayNextHistorical();
  const strictRes = page.waitForResponse(res => {
    const u = new URL(res.url());
    return u.pathname === '/api/matches/summary'
      && u.searchParams.get('scope') === 'strict'
      && u.searchParams.get('from') === expectedRange.from
      && u.searchParams.get('to') === expectedRange.to;
  });
  await page.locator('#archive-summary-scope').selectOption('historical');
  await page.waitForTimeout(80);
  await page.locator('#archive-summary-scope').selectOption('strict');
  assert.equal((await strictRes).status(), 200);
  await page.locator('.archive-summary__grid').waitFor();
  const strictText = await page.locator('.archive-summary__grid').innerText();
  assert.match(strictText, /Подтверждённые CS2 5×5/);
  assert.doesNotMatch(strictText, /Пригодные MAD-матчи/);
  assert.match(strictText, /\b0\b/);
  assert.doesNotMatch(strictText, /0%/);
  assert.doesNotMatch(strictText, /12/);

  // Release delayed historical response and confirm it cannot overwrite strict 0 / —.
  releaseHistorical();
  await page.waitForTimeout(200);
  const afterLateText = await page.locator('.archive-summary__grid').innerText();
  assert.doesNotMatch(afterLateText, /12/);
  assert.match(afterLateText, /—/);

  // Verify historical label explicitly when historical resolves cleanly.
  const histRes = page.waitForResponse(res => new URL(res.url()).searchParams.get('scope') === 'historical');
  await page.locator('#archive-summary-scope').selectOption('historical');
  assert.equal((await histRes).status(), 200);
  await page.locator('.archive-summary__grid').waitFor();
  const histText = await page.locator('.archive-summary__grid').innerText();
  assert.match(histText, /Исторические матчи MAD 2\.2/);
  assert.doesNotMatch(histText, /Пригодные MAD-матчи/);
  assert.match(histText, /12/);

  // 4. Connected shell (index.html without .public-preview-banner) now exposes PM-04 scope parity while keeping default query backward-compatible.
  server.summaryQueries.length = 0;
  const connectedRes = page.waitForResponse(res => new URL(res.url()).pathname === '/api/matches/summary');
  await page.goto(`${server.url}/index.html#history/wrapped`, { waitUntil: 'domcontentloaded' });
  assert.equal((await connectedRes).status(), 200);
  assert.equal(await page.locator('#archive-summary-scope').count(), 1);
  assert.equal(server.summaryQueries.every(q => q.scope === null), true);
  const connectedHist = page.waitForResponse(res => new URL(res.url()).searchParams.get('scope') === 'historical');
  await page.locator('#archive-summary-scope').selectOption('historical');
  assert.equal((await connectedHist).status(), 200);
  assert.match(await page.locator('.archive-summary__grid').innerText(), /Исторические матчи MAD 2\.2/);
});
