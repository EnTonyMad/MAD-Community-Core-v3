import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';

const webRoot = resolve('apps/web/dist');
const mime = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
]);

const localeCopy = {
  ru: { current: 'Действующая редакция', selected: 'Просматриваемая редакция', restricted: 'Доступ к Хартии ограничен для текущей сессии.' },
  uk: { current: 'Чинна редакція', selected: 'Редакція, яку переглядають', restricted: 'Доступ до Хартії обмежено для поточної сесії.' },
  en: { current: 'Current revision', selected: 'Selected revision', restricted: 'Charter access is restricted for the current session.' },
};

function charterFixture(locale) {
  const text = (ru, uk, en) => ({ ru, uk, en });
  const makeRevision = (revisionId, versionLabel, effectiveAt, paragraph) => ({
    revisionId,
    versionLabel,
    effectiveAt,
    publishedAt: effectiveAt,
    sourceRef: `synthetic-source-${revisionId}`,
    title: text('Тестовая Хартия', 'Тестова Хартія', 'Synthetic Charter'),
    summary: text('Тестовое резюме', 'Тестовий виклад', 'Synthetic summary'),
    sections: [{
      sectionId: `section-${revisionId}`,
      number: '1',
      heading: text('Синтетический раздел', 'Синтетичний розділ', 'Synthetic section'),
      paragraphs: [text(paragraph.ru, paragraph.uk, paragraph.en)],
    }],
  });
  return {
    status: 'ready',
    currentRevisionId: 'synthetic-current',
    revisions: [
      makeRevision('synthetic-current', 'Synthetic current v2', '2026-06-01T00:00:00Z', {
        ru: 'Текущее синтетическое правило', uk: 'Чинне синтетичне правило', en: 'Current synthetic rule',
      }),
      makeRevision('synthetic-old', 'Synthetic historical v1', '2025-01-01T00:00:00Z', {
        ru: 'Историческое условие для теста', uk: 'Історична умова для тесту', en: 'Historical test clause',
      }),
    ],
  };
}

test('Charter labels keep current and selected revisions distinct and clear stale state after focus revalidation denial', { timeout: 60000 }, async t => {
  let denied = false;
  let charterRequests = 0;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/api/community-life/charter') {
      charterRequests += 1;
      if (denied) {
        response.writeHead(403, { 'content-type': 'application/json' }).end('{"error":"restricted"}');
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(charterFixture()));
      return;
    }
    const filename = resolve(webRoot, url.pathname === '/' ? 'index.html' : `.${decodeURIComponent(url.pathname)}`);
    if (!filename.startsWith(`${webRoot}/`) && filename !== join(webRoot, 'index.html')) {
      response.writeHead(404).end();
      return;
    }
    try {
      if ((await stat(filename)).isDirectory()) {
        response.writeHead(200, { 'content-type': mime.get('.html') }).end(await readFile(join(filename, 'index.html')));
      } else {
        response.writeHead(200, { 'content-type': mime.get(extname(filename)) ?? 'application/octet-stream' }).end(await readFile(filename));
      }
    } catch {
      response.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const browser = await chromium.launch({ headless: true, ...(resolveChromiumExecutablePath(chromium) ? { executablePath: resolveChromiumExecutablePath(chromium) } : {}) });
  t.after(async () => {
    await browser.close();
    await new Promise(done => server.close(done));
  });

  for (const locale of ['ru', 'uk', 'en']) {
    const page = await browser.newPage();
    await page.addInitScript(value => localStorage.setItem('mad.ui.locale', value), locale);
    await page.goto(`http://127.0.0.1:${address.port}/#assembly/charter`, { waitUntil: 'domcontentloaded' });
    await page.locator('#charter-heading').waitFor();
    await page.getByRole('button', { name: /Synthetic historical v1/ }).click();
    const currentCell = page.locator('.info-cell').filter({ has: page.locator('dt', { hasText: localeCopy[locale].current }) });
    await assert.doesNotReject(() => currentCell.getByText('Synthetic current v2').waitFor());
    const selectedCell = page.locator('.info-cell').filter({ has: page.locator('dt', { hasText: localeCopy[locale].selected }) });
    await assert.doesNotReject(() => selectedCell.getByText('Synthetic historical v1').waitFor());
    await page.close();
  }

  const page = await browser.newPage();
  await page.addInitScript(() => localStorage.setItem('mad.ui.locale', 'en'));
  await page.goto(`http://127.0.0.1:${address.port}/#assembly/charter`, { waitUntil: 'domcontentloaded' });
  await page.locator('#charter-heading').waitFor();
  await page.getByRole('button', { name: 'Compare revisions' }).click();
  await page.getByRole('heading', { name: 'Revision comparison' }).waitFor();
  await page.getByLabel('Base revision').selectOption('synthetic-old');
  await page.getByLabel('Target revision').selectOption('synthetic-current');
  await page.getByText('Historical test clause').waitFor();
  await page.getByRole('button', { name: 'Read revision' }).click();
  await page.getByRole('button', { name: /Synthetic historical v1/ }).click();
  await page.getByLabel('Search Charter sections').fill('Historical test clause');
  await page.getByText('Historical test clause').waitFor();

  denied = true;
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.getByRole('status').filter({ hasText: localeCopy.en.restricted }).waitFor();
  assert.equal(charterRequests, 5, 'focus performs exactly one revalidation request');
  assert.equal(await page.getByText(/Synthetic historical v1|Historical test clause|synthetic-source-synthetic-old/).count(), 0, 'old private revision text and source are cleared');
  assert.equal(await page.getByRole('searchbox', { name: 'Search Charter sections' }).count(), 0, 'search state is no longer rendered');
  assert.equal(await page.getByRole('heading', { name: 'Revision comparison' }).count(), 0, 'comparison state is no longer rendered');
  assert.equal(await page.getByLabel('Base revision').count(), 0, 'comparison references are cleared');
  assert.equal(await page.locator('.info-cell').filter({ has: page.locator('dt', { hasText: 'Current revision' }) }).getByText('Synthetic current v2').count(), 0, 'current revision value is cleared too');
});
