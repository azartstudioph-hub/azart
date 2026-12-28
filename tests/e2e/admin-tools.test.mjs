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

test('готівку отримано → клієнт збільшив замовлення → у списку «Доплата» й кнопка на різницю; видане клієнт не змінює', async () => {
  const a1 = app.seeded.albums.a1.id;
  const q = `album=${a1}&group=DEMO_G2&groupName=${encodeURIComponent('Група 2')}`;
  const o = app.gas.post({ action: 'createOrder', requestId: 'cashedit1xxx', order: { albumId: a1, groupFolderId: 'DEMO_G2', groupName: 'Група 2', clientName: 'Готівка Зміна', phone: '0635550011', items: [{ photoNumber: 'IMG_5701.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 2 }] } }).data;
  assert.equal(o.totalPrice, 120);
  assert.ok(post({ action: 'adminOrderMark', id: o.id, cash: true }).ok);

  // клієнт: сторінка замовлення каже, що готівку отримано; платити карткою нема чого
  const page = await newPage(browser, { width: 390, height: 844, mobile: true });
  await page.goto(`${app.url}/order.html?id=${o.id}&key=${o.secret}`);
  await page.waitForSelector('.ord-pay-cash');
  assert.match(await page.locator('.ord-pay-cash').textContent(), /Оплачено готівкою:\s*120\sгрн/);
  // змінює кількість: форма рахує доплату від уже отриманої суми
  await page.click('.ord-edit-btn');
  await page.waitForSelector('.rrow');
  assert.match(await page.locator('.fedit-banner').textContent(), /Ви вже оплатили 120 грн\./);
  await page.locator('.rrow').first().locator('select[data-field="count"]').selectOption('5');
  const sum = await page.locator('.fsum').first().textContent();
  assert.match(sum.replace(/\s/g, ''), /Доплата180грн/);
  await page.click('.fsubmit');
  await page.waitForSelector('.osuccess');
  assert.match(await page.locator('.osuccess').textContent(), /Вже оплачено: 120 грн/);
  assert.match(await page.locator('.osuccess').textContent(), /180 грн внесете готівкою/);

  // фотограф: доплату видно в картці, у підсумку й у фільтрі «З доплатою»
  const adm = await adminPage({ width: 390, height: 844, mobile: true });
  await adm.goto(`${app.url}/album-orders.html?${q}`);
  const card = adm.locator('.aord-card-admin', { hasText: 'Готівка Зміна' });
  await card.waitFor();
  assert.match(await card.locator('.due-tag').textContent(), /Доплата 180\sгрн/);
  assert.match(await card.locator('.mk-chip.is-cash').textContent(), /Отримано 120\sгрн/);
  assert.match(await card.locator('.mk-cash').textContent(), /Отримано готівку 180\sгрн/);
  await adm.click('.aord-filter:has-text("З доплатою")');
  assert.equal(await card.count(), 1);
  await adm.click('.aord-filter:has-text("Усі")');
  if (process.env.SHOT) { await card.scrollIntoViewIfNeeded(); await adm.screenshot({ path: process.env.SHOT + '-before.png' }); }
  await card.locator('.mk-cash').click();
  await card.locator('.mk-chip.is-cash').nth(1).waitFor();
  assert.equal(await card.locator('.due-tag').count(), 0, '«Доплата» зникла одразу');
  assert.equal(await card.locator('.mk-cash').count(), 0);
  assert.equal(await card.locator('.is-cash .mk-undo').count(), 1, 'скасувати можна лише останню відмітку');
  await card.locator('.mk-issue').click();
  await card.locator('.mk-chip.is-issued').waitFor();
  if (process.env.SHOT) await adm.screenshot({ path: process.env.SHOT + '-after.png' });
  // скасування останньої відмітки повертає доплату
  await card.locator('.is-cash .mk-undo').click();
  await adm.click('.modal .btn:has-text("Скасувати відмітку")');
  await card.locator('.due-tag').waitFor();

  // видано — клієнт змінити вже не може, навіть за старим посиланням
  await page.goto(`${app.url}/order.html?id=${o.id}&key=${o.secret}`);
  await page.waitForSelector('.ord-pay-cash');
  assert.equal(await page.locator('.ord-edit-btn').count(), 0);
  await page.goto(`${app.url}/form.html?${q}&edit=${o.id}&key=${o.secret}`);
  await page.waitForSelector('.fedit-closed');
  assert.match(await page.locator('.fedit-closed').textContent(), /уже видано/);
  assert.deepEqual(page.errors, []);
  assert.deepEqual(adm.errors, []);
});

test('фотограф тисне «Отримано готівку», а клієнт щойно змінив замовлення: нова сума замість старої відмітки', async () => {
  const a1 = app.seeded.albums.a1.id;
  const item = (count) => ({ photoNumber: 'IMG_5702.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count });
  const base = { albumId: a1, groupFolderId: 'DEMO_G2', groupName: 'Група 2', clientName: 'Стара Сума', phone: '0635550012' };
  const o = app.gas.post({ action: 'createOrder', requestId: 'stalecash1xx', order: { ...base, items: [item(1)] } }).data;
  const page = await adminPage();
  await page.goto(`${app.url}/order.html?id=${o.id}`);
  await page.waitForSelector('.mk-cash');
  assert.match(await page.locator('.mk-cash').textContent(), /60\sгрн/);
  assert.ok(app.gas.post({ action: 'updateOrder', id: o.id, key: o.secret, order: { ...base, items: [item(3)] } }).ok);
  await page.click('.mk-cash');
  await page.waitForSelector('.toast:has-text("щойно змінив")');
  assert.match(await page.locator('.mk-cash').textContent(), /180\sгрн/);
  assert.equal(await page.locator('.mk-chip.is-cash').count(), 0);
});

test('попередження про збої: відкрили «Звіти» — плашка зникає й після перезавантаження не повертається', async () => {
  app.gas.advance ? app.gas.advance(3000) : null;
  app.gas.run('logEvent_', 'error', 'api', 'Перевірка плашки', '', '');
  const page = await adminPage();
  await page.goto(`${app.url}/admin.html`);
  await page.waitForSelector('.adm-warn-errors');
  await page.click('.adm-warn-errors .btn');
  await page.waitForSelector('.modal :text("Перевірка плашки")');
  assert.equal(await page.locator('.adm-warn-errors').count(), 0);
  await page.reload();
  await page.waitForSelector('.adm-card');
  assert.equal(await page.locator('.adm-warn-errors').count(), 0);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  assert.deepEqual(page.errors, []);
});
