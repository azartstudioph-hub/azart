// Випадкове видалення в адмінці: «Повернути» одразу, «Нещодавно видалені» з кнопкою «Відновити» протягом доби.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, launchBrowser, newPage } from './helpers.mjs';

let app, browser;
test.before(async () => { app = await startApp(); browser = await launchBrowser(); });
test.after(async () => { await browser.close(); await app.close(); });

const post = (p) => app.gas.post({ token: app.seeded.token, ...p });
const adminPage = (opts) => newPage(browser, { admin: app.seeded.token, ...opts });
const cardOf = (page, title) => page.locator('.adm-card', { hasText: title });

test('видалили бланк → «Нещодавно видалені» біля бланків → «Відновити» повертає його з замовленнями', async () => {
  const { a1 } = app.seeded.albums;
  const page = await adminPage({ width: 390, height: 844, mobile: true });
  await page.goto(`${app.url}/admin.html`);
  const card = cardOf(page, a1.title);
  await card.waitFor();
  assert.equal(await page.locator('.adm-trash').count(), 0, 'порожнього блока немає');
  const count = await card.locator('.adm-count').textContent();
  const titles = await page.locator('.adm-card-title').allTextContents();

  await card.locator('.adm-ib-del').click();
  assert.match(await page.locator('.modal').textContent(), /Відновити їх можна буде протягом 24 годин/);
  await page.click('.modal .btn-danger, .modal .btn:has-text("Видалити разом")');
  await page.waitForSelector('.adm-trash-row');
  assert.equal(await cardOf(page, a1.title).count(), 0);
  // після перезавантаження сторінки відновлення лишається
  await page.reload();
  const row = page.locator('.adm-trash-row');
  await row.waitFor();
  assert.match(await row.textContent(), new RegExp(`Бланк «${a1.title}».*${count} замовлен.*Відновити можна ще 23 год`));
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-phone.png' });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));

  await row.locator('.adm-trash-btn').click();
  await card.waitFor();
  assert.equal(await card.locator('.adm-count').textContent(), count);
  assert.deepEqual(await page.locator('.adm-card-title').allTextContents(), titles, 'на тому самому місці');
  assert.equal(await page.locator('.adm-trash').count(), 0);
  assert.deepEqual(page.errors, []);
});

test('«Повернути» в повідомленні одразу після видалення бланка', async () => {
  const { a2 } = app.seeded.albums;
  const page = await adminPage();
  await page.goto(`${app.url}/admin.html`);
  await cardOf(page, a2.title).locator('.adm-ib-del').click();
  await page.click('.modal .btn:has-text("Видалити")');
  await page.click('.toast-action:has-text("Повернути")');
  await cardOf(page, a2.title).waitFor();
  assert.equal(post({ action: 'getAlbum', id: a2.id }).ok, true);
  assert.deepEqual(page.errors, []);
});

test('видалили замовлення → у списку «Повернути»; або пізніше — з адмінки', async () => {
  const { a1 } = app.seeded.albums;
  const mk = (n, name) => app.gas.post({ action: 'createOrder', requestId: 'trashe2e' + n, order: { albumId: a1.id, groupFolderId: 'DEMO_G2', groupName: 'Група 2', clientName: name, phone: '0635550099', items: [{ photoNumber: 'IMG_5701.JPG', photoType: 'Репортаж', photoSize: '10x15', photoFormat: 'Друковані', count: 1 }] } }).data;
  const o1 = mk(1, 'Випадкова Перша'), o2 = mk(2, 'Випадкова Друга');
  const page = await adminPage();
  const del = async (o) => {
    await page.goto(`${app.url}/order.html?id=${o.id}`);
    await page.click('.ord-delete');
    assert.match(await page.locator('.modal').textContent(), /протягом 24 годин/);
    await page.click('.modal .btn:has-text("Видалити")');
    await page.waitForURL(/album-orders\.html/);
    await page.waitForSelector('.toast-action:has-text("Повернути")');
  };
  await del(o1);
  await page.click('.toast-action:has-text("Повернути")');
  await page.locator('.aord-card-admin', { hasText: 'Випадкова Перша' }).waitFor();
  assert.equal(post({ action: 'getOrder', id: o1.id }).ok, true);

  await del(o2);
  await page.goto(`${app.url}/admin.html`);
  const row = page.locator('.adm-trash-row', { hasText: 'Випадкова Друга' });
  await row.waitFor();
  assert.match(await row.textContent(), /Група 2 · 1 фото · 40\sгрн/);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-pc.png' });
  const n = Number(await cardOf(page, a1.title).locator('.adm-count').textContent());
  await row.locator('.adm-trash-btn').click();
  await row.waitFor({ state: 'detached' });
  assert.equal(Number(await cardOf(page, a1.title).locator('.adm-count').textContent()), n + 1);
  assert.equal(post({ action: 'getOrder', id: o2.id }).ok, true);
  assert.deepEqual(page.errors, []);
});
