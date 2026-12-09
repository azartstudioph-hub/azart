// Адмінка: індикатор заповненості бази, попередження, архів старих бланків і повернення.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, launchBrowser, newPage } from './helpers.mjs';

const DAY = 86400000;
let app, browser;
test.before(async () => {
  app = await startApp();
  browser = await launchBrowser();
  app.gas.advance(40 * DAY);    // бланки «Випускний» і «Осінній ранок» закриті понад місяць
});
test.after(async () => { await browser.close(); await app.close(); });

test('індикатор заповненості, архів: перенесення й повернення, замовлення з архіву', async () => {
  const page = await newPage(browser, { admin: app.seeded.token, width: 1280, height: 900 });
  await page.goto(`${app.url}/admin.html`);
  await page.waitForSelector('.adm-card');
  assert.match(await page.locator('.adm-db').textContent(), /база заповнена на \d/);
  assert.equal(await page.locator('.adm-db-warn').isVisible(), false);
  const cards = async () => (await page.locator('.adm-card-title').allTextContents()).map((s) => s.replace(/ \(.*\)$/, '')).sort();
  assert.equal((await cards()).length, 4);

  await page.click('.adm-archive');
  await page.waitForSelector('.arc-modal .arc-usage');
  await page.waitForSelector('.arc-modal .arc-sec h3:has-text("В архіві")');
  assert.match(await page.locator('.arc-modal .arc-empty').last().textContent(), /Архів порожній/);
  // понад 6 місяців — нічого; понад 1 місяць — два бланки
  assert.match(await page.locator('.arc-modal .arc-empty').first().textContent(), /Таких старих бланків немає/);
  await page.selectOption('.arc-months', '1');
  const items = page.locator('.arc-modal label.arc-item');
  assert.equal(await items.count(), 2);
  assert.match(await page.locator('.arc-move').textContent(), /Перенести \(2\)/);
  await page.click('.arc-move');
  await page.click('.modal-sm .btn-primary');
  await page.waitForSelector('.toast-success');
  assert.match(await page.locator('.toast-success').last().textContent(), /2 бланки/);
  await page.waitForSelector('.arc-modal div.arc-item');
  assert.equal(await page.locator('.arc-modal div.arc-item').count(), 2);
  assert.ok(await page.locator('.arc-file').count() >= 1);
  assert.deepEqual(await cards(), ['Новорічне свято', 'Портрети']);

  // адміністратор відкриває замовлення з архіву: позначка, без видалення
  const arch = app.gas.spreadsheets.get(JSON.parse(app.gas.props.ARCHIVE_FILES)[0]);
  const id = app.gas.run('inDb_', arch, () => app.gas.run('readAll_', 'Orders'))[0].id;
  const p2 = await newPage(browser, { admin: app.seeded.token });
  await p2.goto(`${app.url}/order.html?id=${id}`);
  await p2.waitForSelector('.ord-grid');
  assert.equal(await p2.locator('.ord-archived').count(), 1);
  assert.equal(await p2.locator('.ord-delete').count(), 0);
  assert.equal(await p2.locator('.ord-name').textContent(), 'Ткаченко Іван');
  await p2.context().close();

  // повернення
  await page.locator('.arc-modal div.arc-item', { hasText: 'Випускний' }).locator('.arc-restore').click();
  await page.waitForSelector('.toast-success:has-text("повернуто")');
  await page.waitForFunction(() => document.querySelectorAll('.arc-modal div.arc-item').length === 1);
  assert.deepEqual(await cards(), ['Випускний', 'Новорічне свято', 'Портрети']);
  await page.keyboard.press('Escape');
  await page.context().close();
});

test('таблиця заповнюється — попередження з кнопкою архіву; на телефоні без переповнення', async () => {
  app.gas.ctx.STORE.CELL_LIMIT = Math.round(app.gas.run('dbUsage_', true).cells / 0.82);   // зайнято 82%
  app.gas.run('forgetUsage_');
  const page = await newPage(browser, { admin: app.seeded.token, width: 390, height: 844, mobile: true });
  await page.goto(`${app.url}/admin.html`);
  await page.waitForSelector('.adm-db-warn:not([hidden])');
  assert.match(await page.locator('.adm-db-warn').textContent(), /заповнена на 82%/);
  assert.equal(await page.locator('.adm-db.is-warn').count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.click('.adm-db-warn .btn');
  await page.waitForSelector('.arc-modal .arc-usage.is-full');
  await page.waitForSelector('.arc-modal .arc-sec h3:has-text("В архіві")');
  assert.equal(await page.evaluate(() => { const m = document.querySelector('.arc-modal'); return m.scrollWidth <= m.clientWidth + 1; }), true);
  await page.screenshot({ path: '/tmp/arc-mobile.png' });
  await page.context().close();
  app.gas.ctx.STORE.CELL_LIMIT = 20000000;
  app.gas.run('forgetUsage_');
});
