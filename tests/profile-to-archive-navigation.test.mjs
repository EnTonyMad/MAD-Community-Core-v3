import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';
import { isOpaqueCardRef } from '../apps/web/src/match-projection.ts';
import { isRosterProfile } from '../apps/web/src/roster-projection.ts';

const VALID_CTX = '11111111-2222-4333-8444-555555555555';
const PAGE1_CARD_REF = `preview-match-${'1'.repeat(64)}`;
const OFF_PAGE_CARD_REF = `preview-match-${'2'.repeat(64)}`;
const DENIED_CARD_REF = `preview-match-${'3'.repeat(64)}`;
const PROFILE_REF = `preview-${'a'.repeat(64)}`;
const DIST_DIR = resolve('apps/web/dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

test('profile history cardRef validation accepts exact opaque ref and missing ref while denying unsafe/invalid refs', () => {
  assert.equal(isOpaqueCardRef(OFF_PAGE_CARD_REF), true);
  assert.equal(isOpaqueCardRef(''), false);
  assert.equal(isOpaqueCardRef('   '), false);
  assert.equal(isOpaqueCardRef('match:73759741'), false);
  assert.equal(isOpaqueCardRef('../private/path'), false);
  assert.equal(isOpaqueCardRef('a/b/c'), false);
  assert.equal(isOpaqueCardRef('x'.repeat(129)), false);

  assert.equal(isRosterProfile({
    projectionContext: VALID_CTX,
    history: [
      {
        cardRef: OFF_PAGE_CARD_REF,
        date: { status: 'confirmed', precision: 'day', day: '2026-11-23' },
        result: 'win',
        map: { status: 'confirmed', name: 'de_vertigo' },
      },
    ],
  }), true);

  assert.equal(isRosterProfile({
    projectionContext: VALID_CTX,
    history: [
      {
        date: { status: 'confirmed', precision: 'day', day: '2026-11-23' },
        result: 'unknown',
        map: { status: 'unknown' },
      },
    ],
  }), true);

  for (const badRef of ['cstracker:73759741', 'private/match.json', '../escape', 'has space', '']) {
    assert.equal(isRosterProfile({
      projectionContext: VALID_CTX,
      history: [
        {
          cardRef: badRef,
          date: { status: 'confirmed', precision: 'day', day: '2026-11-23' },
          result: 'win',
          map: { status: 'confirmed', name: 'de_vertigo' },
        },
      ],
    }), false);
  }
});

test('roster-to-archive navigation waits for fresh list projection, opens off-page card, and clears stale state on 403', async () => {
  const events = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    if (path === '/api/roster') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        projectionContext: VALID_CTX,
        items: [{ profileRef: PROFILE_REF, nickname: 'PlayerOne', role: 'Member' }],
      }));
      return;
    }
    if (path.startsWith(`/api/roster/profiles/${PROFILE_REF}`)) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        projectionContext: VALID_CTX,
        nickname: 'PlayerOne',
        role: 'Member',
        history: [
          {
            cardRef: OFF_PAGE_CARD_REF,
            date: { status: 'confirmed', precision: 'day', day: '2026-11-23' },
            result: 'win',
            map: { status: 'confirmed', name: 'de_vertigo' },
          },
          {
            cardRef: DENIED_CARD_REF,
            date: { status: 'confirmed', precision: 'day', day: '2026-11-22' },
            result: 'loss',
            map: { status: 'confirmed', name: 'de_mirage' },
          },
          {
            date: { status: 'confirmed', precision: 'day', day: '2026-11-21' },
            result: 'unknown',
            map: { status: 'unknown' },
          },
        ],
      }));
      return;
    }
    if (path === '/api/matches') {
      events.push('list');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        projectionContext: VALID_CTX,
        items: [
          {
            cardRef: PAGE1_CARD_REF,
            revision: 'rev-1',
            result: 'loss',
            completeness: 'incomplete',
            map: { status: 'confirmed', name: 'de_nuke' },
            matchDate: { status: 'confirmed', precision: 'day', day: '2026-11-24' },
            score: { status: 'confirmed', sides: [{ score: 8 }, { score: 13 }] },
          },
        ],
        nextCursor: 'cursor-page-2',
      }));
      return;
    }
    if (path === `/api/matches/${OFF_PAGE_CARD_REF}`) {
      events.push('card:off-page');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        projectionContext: VALID_CTX,
        revision: 'rev-2',
        result: 'win',
        completeness: 'incomplete',
        map: { status: 'confirmed', name: 'de_vertigo' },
        matchDate: { status: 'confirmed', precision: 'day', day: '2026-11-23' },
        score: { status: 'confirmed', sides: [{ score: 13 }, { score: 4 }] },
        participants: [
          { side: null, kind: 'member', matchNickname: 'PlayerOne', profileRef: PROFILE_REF },
        ],
      }));
      return;
    }
    if (path === `/api/matches/${DENIED_CARD_REF}`) {
      events.push('card:denied');
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'restricted' }));
      return;
    }
    if (path.startsWith('/api/')) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unavailable' }));
      return;
    }
    const filePath = path === '/' ? join(DIST_DIR, 'index.html') : join(DIST_DIR, path.slice(1));
    try {
      const content = await readFile(filePath);
      res.writeHead(200, { 'content-type': MIME[extname(filePath)] ?? 'application/octet-stream' });
      res.end(content);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  await new Promise(resolvePromise => server.listen(0, '127.0.0.1', resolvePromise));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ executablePath: resolveChromiumExecutablePath(), headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(`${baseUrl}/#roster`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /Открыть профиль|Open profile|Відкрити профіль/i }).first().click();
    await page.waitForSelector(`[data-history-card-ref="${OFF_PAGE_CARD_REF}"]`);

    // Row without cardRef remains plain noninteractive <li>.
    const buttons = await page.locator('.profile-history-link').count();
    assert.equal(buttons, 2);

    // Click off-page history match: must reload list FIRST, then fetch exact off-page card.
    await page.locator(`[data-history-card-ref="${OFF_PAGE_CARD_REF}"]`).click();
    await page.waitForSelector('#details-direct');
    const directText = await page.locator('#summary-direct').textContent();
    assert.match(directText ?? '', /de_vertigo/i);
    assert.deepEqual(events.slice(0, 2), ['list', 'card:off-page']);

    // Now navigate back to roster and click denied (403) match: stale card details must be cleared.
    await page.goto(`${baseUrl}/#roster`, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: /Открыть профиль|Open profile|Відкрити профіль/i }).first().click();
    await page.waitForSelector(`[data-history-card-ref="${DENIED_CARD_REF}"]`);
    await page.locator(`[data-history-card-ref="${DENIED_CARD_REF}"]`).click();
    await page.waitForSelector('.state-card');
    assert.equal(await page.locator('#details-direct').count(), 0);
    assert.equal(events.includes('card:denied'), true);
  } finally {
    await browser.close();
    server.close();
  }
});
