// Електронні фото: адміністратор перевіряє папку Google Диска й надсилає посилання,
// клієнт відкриває сторінку за особистим посиланням, переглядає й завантажує фото.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { startApp, launchBrowser, newPage } from './helpers.mjs';

const require = createRequire(import.meta.url);
const drive = require('../../dev/mock-drive.js');

let app, browser, member, order;
test.before(async () => {
  drive.reset();
  app = await startApp();
  browser = await launchBrowser();
  const d = app.gas.post({ action: 'userRegister', profile: { name: 'Коваленко Олена', phone: '0681234500', email: '', kindergarten: 'Сад 7', groupName: '1' }, password: 'member-pass-1' }).data;
  member = { token: d.token, expiresAt: d.expiresAt, user: d.user, checkedAt: Date.now() };
  order = app.gas.post({
    action: 'createOrder', utoken: member.token, requestId: 'e2e-photos-order-0001',
    order: { albumId: app.seeded.albums.a1.id, groupFolderId: 'DEMO_G1', groupName: 'Група 1', clientName: 'Коваленко Олена', phone: '0681234500', comment: '', items: [{ photoNumber: 'IMG_5301.JPG', photoType: 'На фоні', photoSize: '', photoFormat: 'Електронні', count: 1 }] }
  }).data;
});
test.after(async () => { await browser.close(); await app.close(); });

const asMember = async (opts = {}) => {
  const page = await newPage(browser, opts);
  await page.addInitScript((x) => localStorage.setItem('azart_user', JSON.stringify(x)), member);
  return page;
};

test('адміністратор: перевірка папки, збіги, надсилання, звіт', async () => {
  const page = await newPage(browser, { admin: app.seeded.token });
  await page.goto(`${app.url}/admin.html`);
  const card = page.locator('.adm-card', { hasText: 'Новорічне свято' });
  await card.locator('.adm-ib-photos').click();
  await page.waitForSelector('.dlv-modal');
  await page.fill('.dlv-input', 'https://drive.google.com/drive/folders/DEMO_DIGITAL?usp=drive_link');
  await page.click('.dlv-top .btn');
  await page.waitForSelector('.dlv-item');
  assert.equal(await page.locator('.dlv-item').count(), 5);
  const item = (name) => page.locator('.dlv-item').filter({ has: page.locator('.dlv-folder b', { hasText: name }) });
  const chip = (name) => item(name).locator('.dlv-chip').textContent();
  assert.equal(await chip('Коваленко Олена'), 'Збіг');
  assert.equal(await chip('Петренко Ігор'), 'Замовлення не знайдено');
  assert.equal(await chip('Іваненко Ольга'), 'Немає фото');
  assert.match(await page.locator('.dlv-summary').textContent(), /Папок клієнтів: 5/);
  assert.ok(await page.locator('.note-warn', { hasText: 'поза папками' }).count());
  assert.equal(await page.locator('.modal-actions .btn-primary').textContent(), 'Надіслати (3)');

  // вручну: папку Петренка — нікому (як і було), Шевченка — зняти
  await item('Шевченко Андрій').locator('input[type=checkbox]').uncheck();
  assert.equal(await page.locator('.modal-actions .btn-primary').textContent(), 'Надіслати (2)');

  await page.click('.modal-actions .btn-primary');
  await page.click('.modal:has-text("Надіслати посилання?") .btn-primary');
  await page.waitForSelector('.dlv-report');
  const report = await page.locator('.dlv-report').textContent();
  assert.match(report, /Надіслано сповіщень: 1/);           // акаунт є лише в Олени
  assert.equal(await page.locator('.dlv-noacc li').count(), 2);  // замовлення з seed: Коваленко, Бондаренко
  await page.locator('.modal:has(.dlv-report) .btn-primary').click();
  await page.waitForFunction(() => [...document.querySelectorAll('.dlv-chip')].some((c) => /Надіслано/.test(c.textContent)));
  assert.match(await chip('Коваленко Олена'), /Надіслано/);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('клієнт: сповіщення → сторінка з фото, перегляд, завантаження всіх', async () => {
  const items = app.gas.post({ action: 'notifList', utoken: member.token }).data.items;
  const n = items.find((x) => x.type === 'photos');
  assert.ok(n, 'сповіщення є');
  const page = await asMember();
  await page.goto(`${app.url}/${n.link}`);
  await page.waitForSelector('.ph-tile');
  assert.equal(await page.locator('.ph-tile').count(), 5);
  assert.equal(await page.locator('.ph-name').textContent(), 'Коваленко Олена');
  assert.match(await page.locator('.ph-meta').textContent(), /Новорічне свято/);
  assert.match(await page.locator('.ph-all').textContent(), /ZIP/);

  // перегляд і кнопка завантаження в ньому
  await page.locator('.ph-open').first().click();
  await page.waitForSelector('.pv .pv-dl');
  const one = page.waitForEvent('download');
  await page.click('.pv .pv-dl');
  const oneFile = await one;
  assert.match(oneFile.suggestedFilename(), /^IMG_\d+\.JPG$/, oneFile.url());
  await page.keyboard.press('Escape');

  // усі одним архівом (назву файлу запам'ятовуємо з посилання: Chromium у тестовому оточенні
  // без UTF-8 локалі підміняє кириличні назви на «download», справжні браузери — ні)
  await page.evaluate(() => {
    const c = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { window.__dlName = this.download; return c.call(this); };
  });
  const dl = page.waitForEvent('download');
  await page.click('.ph-all');
  const file = await dl;
  assert.equal(await page.evaluate(() => window.__dlName), 'Коваленко Олена — Новорічне свято.zip');
  const p = await file.path();
  const buf = fs.readFileSync(p);
  assert.equal(buf.readUInt32LE(0), 0x04034b50);                         // підпис ZIP
  assert.equal(buf.readUInt16LE(buf.length - 22 + 10), 5);               // 5 файлів
  assert.deepEqual(page.errors, []);

  // посилання видно і в замовленні
  await page.goto(`${app.url}/order.html?id=${order.id}`);
  await page.waitForSelector('.ord-photos');
  assert.equal(await page.locator('.ord-photos').getAttribute('href'), n.link);
  await page.context().close();
});

test('без посилання або з недійсним — лише пояснення', async () => {
  const page = await newPage(browser);
  await page.goto(`${app.url}/photos.html`);
  await page.waitForSelector('.state-error');
  assert.match(await page.locator('.state-error').textContent(), /особистим посиланням/);
  await page.goto(`${app.url}/photos.html?k=${'a'.repeat(32)}`);
  await page.waitForSelector('.state-error');
  assert.match(await page.locator('.state-error').textContent(), /недійсне/);
  assert.equal(await page.locator('.ph-tile').count(), 0);
  await page.context().close();
});

test('телефон: сітка у два стовпці', async () => {
  const items = app.gas.post({ action: 'notifList', utoken: member.token }).data.items;
  const n = items.find((x) => x.type === 'photos');
  const page = await asMember({ width: 390, height: 800, mobile: true });
  await page.goto(`${app.url}/${n.link}`);
  await page.waitForSelector('.ph-tile');
  const cols = await page.evaluate(() => getComputedStyle(document.querySelector('.ph-grid')).gridTemplateColumns.split(' ').length);
  assert.equal(cols, 2);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  await page.screenshot({ path: '/tmp/photos-mobile.png', fullPage: false });
  await page.context().close();
});

test('папки від сортувальника: фото з підпапок клієнта, без копій для друку', async () => {
  const tok = app.seeded.token, albumId = app.seeded.albums.a1.id;
  const scan = app.gas.post({ action: 'deliveryScan', token: tok, albumId, folder: 'DEMO_SORTED' }).data;
  const f = scan.folders.find((x) => x.name === 'Коваленко Олена');
  assert.equal(f.count, 2);
  const r = app.gas.post({ action: 'deliverySend', token: tok, albumId, resend: true, pairs: [{ folderId: f.id, orderIds: f.orderIds }] }).data;
  const page = await newPage(browser);
  await page.goto(`${app.url}/${r.results[0].link}`);
  await page.waitForSelector('.ph-tile');
  const names = await page.locator('.ph-cap > span').allTextContents();
  assert.deepEqual(names, ['IMG_8100.JPG', 'IMG_8102.JPG'], JSON.stringify(names));
  await page.context().close();
});
