import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';
import { createCloudflareApiWorker, createD1SteamAccessComposition } from '../apps/api/src/index.ts';
import { createD1SteamCommunityReaders } from '../modules/community/src/persistence/d1-steam-readers.ts';
import { resolveChromiumExecutablePath } from './support/chromium-executable.mjs';

const NOW = Date.parse('2026-12-27T12:00:00Z');
const options = { publicOrigin: 'https://mad.example', startPath: '/auth/steam/start', callbackPath: '/auth/steam/callback', successPath: '/', sessionCookieName: '__Host-mad_session', now: () => NOW };
function sqliteD1(db) {
  const statement = (sql, values = []) => ({ sql, bind: (...next) => statement(sql, next), async first() { return db.prepare(sql).get(...values) ?? null; }, async all() { return { success: true, results: db.prepare(sql).all(...values) }; }, async run() { const result = db.prepare(sql).run(...values); return { success: true, meta: { changes: Number(result.changes) } }; } });
  return { prepare: sql => statement(sql), async batch(statements) { db.exec('BEGIN IMMEDIATE'); try { const out = []; for (const item of statements) out.push(/^\s*SELECT\b/i.test(item.sql) ? await item.all() : await item.run()); db.exec('COMMIT'); return out; } catch (error) { db.exec('ROLLBACK'); throw error; } } };
}

test('PM-14 authenticated browser flows, semantic headings, and mobile layout', { timeout: 60_000 }, async () => {
  const raw = new DatabaseSync(':memory:');
  let server; let browser;
  try {
    const migrations = (await readdir(new URL('../migrations/', import.meta.url))).filter(name => /^\d{4}_.*\.sql$/.test(name)).sort();
    assert.equal(migrations.length, 23);
    for (const migration of migrations) raw.exec(await readFile(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'));
    const people = [
      ['person-dad','r-dad','MAD DAD','76561198000001901'],
      ['person-member-a','r-member-a','MAD Member A','76561198000001902'],
      ['person-member-b','r-member-b','MAD Member B','76561198000001903'],
      ['person-member-c','r-member-c','MAD Member C','76561198000001904'],
    ];
    const member = raw.prepare(`INSERT INTO community_roster_members (person_ref,revision,identity_status,membership_status,role_status,role_value) VALUES (?,?, 'confirmed','active','confirmed',?)`);
    const link = raw.prepare(`INSERT INTO community_external_account_links (account_link_id,provider,subject,person_ref,status,evidence_ref,confirmed_by,valid_from,valid_until) VALUES (?,'steam',?,?,'confirmed',?,'person-dad',NULL,NULL)`);
    const nickname = raw.prepare(`INSERT INTO community_nickname_periods (nickname_period_id,person_ref,nickname,status,source_kind,start_status,effective_from,effective_from_evidence_ref,end_status,effective_until,end_evidence_ref,evidence_ref,identity_link_evidence_ref,confirmed_by,confirmed_at) VALUES (?,?,?,'confirmed','roster-entry','unknown',NULL,NULL,'open',NULL,NULL,?,?,?,'2026-12-01T00:00:00Z')`);
    for (const [index,[person,revision,name,subject]] of people.entries()) {
      member.run(person, revision, index === 0 ? 'MAD DAD' : 'Member');
      link.run(`link-${index}`, subject, person, `ev-${index}`);
      nickname.run(`np-${index}`, person, name, `ev-${index}`, `link-${index}`, 'person-dad');
    }
    const d1 = sqliteD1(raw);
    const composition = createD1SteamAccessComposition(d1, options);
    const readers = createD1SteamCommunityReaders(d1);
    const identity = await readers.accountLinks.resolveConfirmed({ provider: 'steam', subject: people[0][3], at: NOW });
    assert.equal(identity.status, 'confirmed');
    const issued = await composition.access.binding.sessions.issueSession({ personRef: people[0][0], provider: 'steam', subject: people[0][3], authenticationMethod: 'steam-openid-2.0', identityRevision: identity.identityRevision, expectedCommunityRevision: 'r-dad', notAfter: NOW + 60_000 });
    assert.equal(issued.status, 'issued');
    const cookie = `__Host-mad_session=${issued.token}`;
    const worker = createCloudflareApiWorker(() => composition.dependencies);
    const distDir = resolve(fileURLToPath(new URL('../apps/web/dist', import.meta.url)));
    const mime = { '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.png':'image/png','.json':'application/json','.svg':'image/svg+xml' };
    server = createServer(async (req,res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (url.pathname.startsWith('/api/')) {
        const chunks = [];
        if (req.method !== 'GET' && req.method !== 'HEAD') for await (const chunk of req) chunks.push(chunk);
        const response = await worker.fetch(new Request(`https://mad.example${url.pathname}${url.search}`, { method:req.method, headers:{ cookie, accept:req.headers.accept ?? 'application/json', ...(req.headers['content-type'] ? {'content-type':req.headers['content-type']} : {}), ...(req.headers['idempotency-key'] ? {'idempotency-key':req.headers['idempotency-key']} : {}) }, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }), { DB:d1 });
        res.writeHead(response.status,Object.fromEntries(response.headers.entries())); res.end(Buffer.from(await response.arrayBuffer())); return;
      }
      const target = join(distDir, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
      try { const data = await readFile(target); res.writeHead(200,{'content-type':mime[extname(target)] ?? 'application/octet-stream'}); res.end(data); }
      catch { res.writeHead(404); res.end('Not found'); }
    });
    await new Promise(resolveListen => server.listen(0,'127.0.0.1',resolveListen));
    const { port } = server.address();
    browser = await chromium.launch({ executablePath: resolveChromiumExecutablePath(), headless:true });
    const page = await browser.newPage({ viewport:{width:1366,height:900} });
    const pageErrors=[]; const consoleErrors=[];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
    const base = `http://127.0.0.1:${port}/`;
    const assertHeading = async route => {
      await page.goto(`${base}#${route}`,{waitUntil:'networkidle'});
      const heading = await page.locator('h1').first().innerText();
      assert.ok(heading.trim(), `${route} has a non-empty h1`);
    };
    const assertNoOverflow = async route => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),true,`${route} has no horizontal overflow at ${page.viewportSize().width}px`);
    for (const viewport of [{width:1366,height:900},{width:393,height:852}]) {
      await page.setViewportSize(viewport);
      for (const route of ['chemistry','achievements','history/wrapped']) { await assertHeading(route); if(viewport.width===393) await assertNoOverflow(route); }
      await page.goto(`${base}#assembly/charter`,{waitUntil:'networkidle'});
      const details=page.locator('.charter-publish-panel'); await details.locator('summary').click();
      const draft={revisionId:`pm14-${viewport.width}`,versionLabel:viewport.width===1366?'v3.0':'v3.1',effectiveAt:'2026-12-28T00:00:00Z'};
      for(const [name,value] of Object.entries(draft)) await details.locator(`[name="${name}"]`).fill(value);
      await details.locator('[name="title-ru"]').fill(`PM-14 Charter RU ${viewport.width}`);
      await page.evaluate(() => { window.dispatchEvent(new Event('blur')); document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); });
      for(const [name,value] of Object.entries(draft)) assert.equal(await details.locator(`[name="${name}"]`).inputValue(),value);
      await details.locator('[name="title-ru"]').fill(`PM-14 Charter RU ${viewport.width}`);
      for(const lang of ['uk','en']) await details.locator(`[name="title-${lang}"]`).fill(`PM-14 Charter ${lang} ${viewport.width}`);
      for(const lang of ['ru','uk','en']) { await details.locator(`[name="summary-${lang}"]`).fill(`Summary ${lang} ${viewport.width}`); await details.locator(`[name="sectionTitle-${lang}"]`).fill(`Principles ${lang}`); await details.locator(`[name="sectionParagraph-${lang}"]`).fill(`Published clause ${lang}`); }
      await details.locator('[name="sectionKey"]').fill('pm14-section'); await details.locator('[name="confirmCritical"]').check();
      await details.locator('button[type="submit"]').click();
      await page.getByText(`PM-14 Charter RU ${viewport.width}`,{exact:true}).first().waitFor();
      if(viewport.width===393) await assertNoOverflow('charter publish form');

      await page.goto(`${base}#admin`,{waitUntil:'networkidle'});
      await page.getByRole('button',{name:/администратор|administrator/i}).click();
      await page.getByRole('tab',{name:/Техдоступ|Technical Access/}).click();
      if(viewport.width===1366) {
        const grantForm=page.locator('form.cl-form-card');
        const select=grantForm.locator('select');
        const optionTexts=await select.locator('option').allTextContents();
        const targetLabel=optionTexts.find(value=>value.includes('MAD Member A'));
        await select.selectOption({label:targetLabel});
        await grantForm.locator('input[type="checkbox"]').check(); await grantForm.getByRole('button',{name:/Назначить Site Administrator|Grant Site Administrator/}).click();
        await page.getByText(/назначено и записано|granted and recorded/).waitFor();
        const secondGrant=page.locator('form.cl-form-card');
        const secondSelect=secondGrant.locator('select');
        const secondLabels=await secondSelect.locator('option').allTextContents();
        await secondSelect.selectOption({label:secondLabels.find(value=>value.includes('MAD Member B'))});
        await secondGrant.locator('input[type="checkbox"]').check(); await secondGrant.getByRole('button',{name:/Назначить Site Administrator|Grant Site Administrator/}).click();
        await page.getByText(/назначено и записано|granted and recorded/).waitFor();
        const targetCard=page.locator('.cl-item-card').filter({hasText:'MAD Member A'}).first();
        const anotherCard=page.locator('.cl-item-card').filter({hasText:'MAD Member B'}).first();
        const reason=targetCard.locator('input[type="text"]');
        await reason.fill('PM-14 revocation reason');
        const otherReason=anotherCard.locator('input[type="text"]');
        assert.equal(await otherReason.inputValue(),'','another member has an isolated empty reason field');
        await targetCard.locator('input[type="checkbox"]').check();
        await targetCard.getByRole('button',{name:/Отозвать Site Administrator|Revoke Site Administrator/}).click();
        await page.getByText(/отозвано и записано|revoked and recorded/).waitFor();
        await page.getByRole('tab',{name:/Журнал аудита|Audit Log/}).click();
        await page.getByText('PM-14 revocation reason',{exact:false}).waitFor();
      } else {
        const grantForm=page.locator('form.cl-form-card');
        const select=grantForm.locator('select');
        const labels=await select.locator('option').allTextContents();
        await select.selectOption({label:labels.find(value=>value.includes('MAD Member C'))});
        await grantForm.locator('input[type="checkbox"]').check();
        await grantForm.getByRole('button',{name:/Назначить Site Administrator|Grant Site Administrator/}).click();
        await page.getByText(/назначено и записано|granted and recorded/).waitFor();
        const targetCard=page.locator('.cl-item-card').filter({hasText:'MAD Member C'}).first();
        const otherCard=page.locator('.cl-item-card').filter({hasText:'MAD Member B'}).first();
        await targetCard.locator('input[type="text"]').fill('PM-14 mobile revocation reason');
        assert.equal(await otherCard.locator('input[type="text"]').inputValue(),'','another member has an isolated empty reason field');
        await targetCard.locator('input[type="checkbox"]').check();
        await targetCard.getByRole('button',{name:/Отозвать Site Administrator|Revoke Site Administrator/}).click();
        await page.getByText(/отозвано и записано|revoked and recorded/).waitFor();
      }
      if(viewport.width===393) await assertNoOverflow('admin grant/revoke');

      await page.goto(`${base}#calendar`,{waitUntil:'networkidle'});
      await page.locator('#calendar-create-heading').waitFor();
      const audience=page.locator('#calendar-create-heading').locator('..').locator('..').locator('select');
      const audienceLabels=await audience.locator('option').allTextContents();
      assert.ok(audienceLabels.some(label=>/обуч|трен|training/i.test(label)),'training audience is localized');
      assert.equal(audienceLabels.some(label=>/^(community|training)$/i.test(label)),false,'raw audience values do not leak in Russian');
      const form=page.locator('#calendar-create-heading').locator('..').locator('..').locator('form');
      await form.locator('input').nth(0).fill(`PM-14 training ${viewport.width}`); await form.locator('textarea').fill('Authenticated training event');
      await form.locator('input[type="datetime-local"]').fill('2026-12-29T18:00');
      await audience.selectOption({label:audienceLabels.find(label=>/обуч|трен|training/i.test(label))});
      await form.getByRole('button',{name:/Сохранить событие|Save event/}).click();
      await page.getByText(`PM-14 training ${viewport.width}`,{exact:true}).first().waitFor();
      if(viewport.width===393) await assertNoOverflow('calendar create form');

      await page.goto(`${base}#home`,{waitUntil:'networkidle'});
      if(viewport.width===1366) {
        const playButton=page.getByRole('button',{name:/Хочу играть|I want to play/});
        await playButton.waitFor();
        await playButton.click();
      }
      await page.getByText(/Ваше намерение активно|Your intent is active/).waitFor();
      if(viewport.width===393) await assertNoOverflow('home & lobby');
    }
    assert.deepEqual(pageErrors,[],'no pageErrors'); assert.deepEqual(consoleErrors,[],'no consoleErrors');
  } finally { if(browser) await browser.close(); if(server) await new Promise(done=>server.close(done)); raw.close(); }
});
