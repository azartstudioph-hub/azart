// Адмінка в браузері: видача в списку групи й картці клієнта, фільтри й пошук за телефоном,
// нагадати тим, хто не замовив, чернетка бланка й «Опублікувати», звіти, статистика й попередження.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, launchBrowser, newPage } from './helpers.mjs';

let app, browser;
test.before(async () => { app = await startApp(); browser = await launchBrowser(); });
test.after(async () => { await browser.close(); await app.close(); });

const post = (p) => app.gas.post({ token: app.seeded.token, ...p });
const adminPage = (opts) => newPage(browser, { admin: app.seeded.token, ...opts });

test('список групи: телефон, фільтри, пошук за телефоном, «Отримано готівку» і «Видано» оновлюють підсумок', async () => {
  const a1 = app.seeded.albums.a1.id;
  const page = await adminPage();
  await page.goto(`${app.url}/album-orders.html?album=${a1}&group=DEMO_G1&groupName=${encodeURIComponent('Група 1')}`);
  await page.waitForSelector('.aord-card-admin');
  assert.equal(await page.locator('.aord-card-admin').count(), 2);
  assert.match(await page.locator('.aord-phone').first().textContent(), /\d{3} \d{3} \d{2} \d{2}/);
  const collect0 = await page.locator('.aord-chip-collect b').textContent();
  // фільтр «З коментарем» — одне замовлення (демо: «друк на матовому папері»)
  await page.click('.aord-filter:has-text("З коментарем")');
  assert.equal(await page.locator('.aord-card-admin').count(), 1);
  await page.click('.aord-filter:has-text("Усі")');
  // пошук за частиною телефону
  await page.fill('.aord-search-input', '222 33');
  await page.waitForFunction(() => document.querySelectorAll('.aord-card-admin').length === 1);
  await page.fill('.aord-search-input', '');
  await page.waitForFunction(() => document.querySelectorAll('.aord-card-admin').length === 2);
  // видача
  const card = page.locator('.aord-card-admin').first();
  await card.locator('.mk-cash').click();
  await card.locator('.mk-chip.is-cash').waitFor();
  await card.locator('.mk-issue').click();
  await card.locator('.mk-chip.is-issued').waitFor();
  assert.notEqual(await page.locator('.aord-chip-collect b').textContent(), collect0, 'підсумок «зібрати» зменшився');
  assert.match(await page.locator('.aord-chip', { hasText: 'Видано' }).textContent(), /1 \/ 2/);
  // кнопка «Нагадати тим, хто не замовив» на місці (бланк відкритий)
  await page.locator('.aord-remind').waitFor();
  assert.deepEqual(page.errors, []);
});

test('картка клієнта (після QR): «Отримано готівку» прямо в списку, «зібрати готівкою» в підсумку', async () => {
  const reg = app.gas.post({ action: 'userRegister', profile: { name: 'Клієнт Видача', phone: '0634440011', email: '', kindergarten: 'Сад 7', groupName: '2' }, password: 'member-pass-1' }).data;
  const o = app.gas.post({ action: 'createOrder', utoken: reg.token, requestId: 'clmark1xxxxx', order: { albumId: app.seeded.albums.a1.id, groupFolderId: 'DEMO_G2', groupName: 'Група 2', clientName: 'Клієнт Видача', phone: '0634440011', items: [{ photoNumber: 'IMG_5701.JPG', photoType: 'Репортаж', photoSize: '10x15', photoFormat: 'Друковані', count: 1 }] } }).data;
  const page = await adminPage();
  await page.goto(`${app.url}/client.html?c=${reg.user.id}`);
  await page.waitForSelector('.acc-order .mk-cash');
  assert.match(await page.locator('.cl-stat.is-collect').textContent(), new RegExp(`${o.totalPrice}`));
  await page.click('.acc-order .mk-cash');
  await page.waitForSelector('.acc-order .mk-chip.is-cash');
  assert.match(await page.locator('.cl-stats').textContent(), /0 грнзібрати готівкою/);
  assert.equal(post({ action: 'getOrder', id: o.id }).data.order.cashAmount, o.totalPrice);
});

test('чернетка: «Чернетка» на картці, батьки не бачать; «Опублікувати без сповіщення»', async () => {
  const d = new Date(Date.now() + 9 * 864e5).toISOString().slice(0, 10);
  const al = post({ action: 'saveAlbum', album: { title: 'Тиха чернетка', kindergarten: 'Сад 7', types: ['Репортаж'], sizes: ['10x15'], formats: ['Друковані'], deadline: d, driveFolderId: 'DEMO_FLAT', draft: true } }).data.album;
  const guest = await newPage(browser);
  await guest.goto(`${app.url}/blanks.html?sad=${encodeURIComponent('Сад 7')}&intent=create`);
  await guest.waitForSelector('.bcard, .state');
  assert.equal(await guest.locator('text=Тиха чернетка').count(), 0);
  const page = await adminPage();
  await page.goto(`${app.url}/admin.html`);
  const card = page.locator('.adm-card', { hasText: 'Тиха чернетка' });
  await card.locator('.adm-draft-tag').waitFor();
  await card.locator('.adm-draft .btn-primary').click();
  await page.click('.modal .btn-outline:has-text("Без сповіщення")');
  await card.locator('.adm-draft').waitFor({ state: 'detached' });
  assert.equal(post({ action: 'getAlbum', id: al.id }).data.album.draft, false);
});

test('звіти: кнопка в адмінці, швидкі періоди, налаштування частоти й періоду', async () => {
  const page = await adminPage();
  await page.goto(`${app.url}/admin.html`);
  await page.click('.adm-reports');
  await page.waitForSelector('.rep-tile');
  assert.match(await page.locator('.rep-tiles').textContent(), /Нові замовлення/);
  await page.click('.rep-quick .btn:has-text("Сьогодні")');
  await page.waitForSelector('.rep-period');
  assert.ok(Number(await page.locator('.rep-tile').first().locator('b').textContent()) >= 6);
  await page.locator('.rep-cfg select').first().selectOption('monthly');
  await page.locator('.rep-cfg select').nth(1).selectOption('30');
  await page.click('.rep-cfg .btn');
  await page.waitForSelector('.toast:has-text("Налаштування звітів збережено")');
  assert.deepEqual(post({ action: 'adminReports' }).data.settings, { every: 'monthly', days: '30' });
  assert.deepEqual(page.errors, []);
});

test('статистика на картці бланка; попередження «оплату карткою ввімкнено, а дані ФОП не заповнені»', async () => {
  app.gas.props.LIQPAY_PUBLIC_KEY = 'p'; app.gas.props.LIQPAY_PRIVATE_KEY = 'k';
  assert.ok(post({ action: 'saveSettings', settings: { cardPayments: 'test' } }).ok);
  const page = await adminPage();
  await page.goto(`${app.url}/admin.html`);
  await page.waitForSelector('.adm-card');
  assert.match(await page.locator('.adm-card', { hasText: 'Новорічне свято' }).locator('.adm-stats').textContent(), /Сума/);
  await page.locator('.adm-warns .note-warn', { hasText: 'дані ФОП' }).waitFor();
  await page.click('.adm-warns .btn:has-text("Заповнити")');
  await page.waitForSelector('#set-fopName');
  assert.ok(post({ action: 'saveSettings', settings: { cardPayments: 'off' } }).ok);
});

test('сервер не оновлено після сайту — адмінка нагадує оновити Apps Script', async () => {
  const page = await adminPage();
  await page.goto(`${app.url}/admin.html`);
  await page.waitForSelector('.adm-card');
  assert.equal(await page.locator('.adm-warns :text("Оновіть файли сервера")').count(), 0, 'версії збігаються — тихо');
  const was = app.gas.ctx.AZART.VERSION;
  app.gas.ctx.AZART.VERSION = '1.0.0';
  try {
    await page.reload();
    await page.waitForSelector('.adm-warns :text("Оновіть файли сервера")');
    assert.match(await page.locator('.adm-warns').textContent(), /версія 1\.0\.0/);
  } finally { app.gas.ctx.AZART.VERSION = was; }
  assert.deepEqual(page.errors, []);
});
