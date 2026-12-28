// Зміна оформленого замовлення, поки бланк відкритий: форма редагування, галерея, доплата чи повернення,
// позначки на сторінці замовлення, у кабінеті та в бланку для друку.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startApp, launchBrowser, newPage } from './helpers.mjs';

let app, browser;
test.before(async () => { app = await startApp({ payments: 'test' }); browser = await launchBrowser(); });
test.after(async () => { await browser.close(); await app.close(); });

const tok = () => app.seeded.token;
const a3 = () => app.seeded.albums.a3.id;
const G = { groupFolderId: 'DEMO_PG1', groupName: 'Група 1' };
const post = (action, p) => { const r = app.gas.post({ action, ...p }); assert.ok(r.ok, JSON.stringify(r)); return r.data; };
const fullOrder = (id) => post('listOrdersFull', { token: tok(), albumId: a3() }).orders.find((x) => x.id === id);

const PORTRAIT = { photoNumber: '7105.JPG', photoType: 'Портрет', photoSize: '15x21', photoFormat: 'Друковані' };

function createOrder(name, count = 1, { albumId = a3(), item = PORTRAIT, group = G, ...extra } = {}) {
  return post('createOrder', { requestId: 'e2eedit' + Math.random().toString(36).slice(2, 12), ...extra, order: {
    albumId, ...group, clientName: name, phone: '0507654321', items: [{ ...item, count }]
  } });
}

/** Оплата карткою без браузера: повідомлення імітації LiqPay з правильним підписом. */
function payByApi(order) {
  const co = post('choosePayment', { id: order.id, key: order.secret, method: 'card' }).checkout;
  const p = JSON.parse(Buffer.from(co.data, 'base64').toString('utf8'));
  const data = Buffer.from(JSON.stringify({ order_id: p.order_id, status: 'sandbox', amount: p.amount, currency: 'UAH', payment_id: 1 })).toString('base64');
  const signature = crypto.createHash('sha1').update(app.liqpay.PRIVATE_KEY + data + app.liqpay.PRIVATE_KEY).digest('base64');
  assert.equal(app.gas.postForm({ data, signature }), 'ok');
}

const orderUrl = (o) => `${app.url}/order.html?id=${o.id}&key=${o.secret}`;

test('оплачене карткою → «Змінити замовлення» → додали фото → доплата готівкою: позначки на сторінці й у друку', async () => {
  const order = createOrder('Доплата Готівкою');
  const page = await newPage(browser);
  // оплата через сторінку LiqPay (імітація)
  await page.goto(orderUrl(order));
  await page.click('.ord-pay-btn');
  await page.waitForURL(/__liqpay\/api\/3\/checkout/);
  await page.click('button[value=pay]');
  await page.waitForSelector('.ord-pay-result.note-ok');

  // кнопка зміни і підказка про кінцеву дату
  assert.match(await page.locator('.ord-edit-hint').textContent(), /Змінити можна до/);
  await page.click('.ord-edit-btn');
  await page.waitForSelector('.rrow, .rempty-pick');
  assert.match(page.url(), /form\.html\?.*edit=/);
  assert.match(await page.locator('.fedit-banner').textContent(), /Ви вже оплатили/);
  assert.equal(await page.locator('#customerName').inputValue(), 'Доплата Готівкою');
  assert.equal(await page.locator('.rrow').count(), 1);
  assert.match(await page.locator('.rrow-name').first().textContent(), /7105/);
  assert.equal(await page.locator('.fsubmit').textContent(), 'Зберегти зміни');
  assert.equal(await page.locator('.fsum-diff').isVisible(), false, 'поки нічого не змінено — різниці немає');

  await page.locator('.rrow').first().locator('select[data-field="count"]').selectOption('3');
  await page.waitForSelector('.fsum-diff.is-extra');
  assert.match(await page.locator('.fsum-diff').textContent(), /Доплата/);

  await page.click('.fsubmit');
  await page.waitForSelector('.osuccess .paychoice');
  assert.match(await page.locator('.paychoice-q').textContent(), /доплатите різницю/);
  assert.match(await page.locator('.osuccess-extra').textContent(), /До доплати: \d+/);
  await page.click('.paychoice-cash');
  await page.waitForSelector('.osuccess-due');
  assert.match(await page.locator('.osuccess-due').textContent(), /готівкою під час отримання/);

  await page.click('.osuccess .btn-primary');
  await page.waitForSelector('.ord-due');
  assert.equal(await page.locator('.ord-due.is-extra.is-cash').count(), 1);
  assert.match(await page.locator('.ord-pay-line').textContent(), /Оплачено карткою/);
  assert.match(await page.locator('.ord-pay-btn').textContent(), /Доплатити \d+ грн карткою/, 'можна передумати й доплатити карткою');
  assert.match(await page.locator('.ord-facts').textContent(), /Змінено/);

  const o = fullOrder(order.id);
  assert.deepEqual([o.paid, o.paidAmount, o.dueMethod], [false, order.totalPrice, 'cash']);
  assert.ok(o.due > 0);

  // бланк для друку: під сумою — «Оплачено …» і «Доплата … готівкою»
  const admin = await newPage(browser, { admin: tok() });
  await admin.goto(`${app.url}/print.html?albumId=${a3()}&groupFolderId=DEMO_PG1&groupName=${encodeURIComponent('Група 1')}`);
  await admin.waitForSelector('.prt-table');
  const row = admin.locator('tr.is-first', { hasText: 'Доплата Готівкою' });
  assert.match(await row.locator('.prt-paid').textContent(), /Оплачено \d+/);
  assert.match(await row.locator('.prt-due').textContent(), /Доплата \d+ грн готівкою/);
  assert.deepEqual([...page.errors, ...admin.errors], []);
});

test('оплачене → зменшили кількість: повідомлення про повернення різниці; доплата карткою — лише різниця', async () => {
  const order = createOrder('Повернення Різниці', 3);
  payByApi(order);
  const page = await newPage(browser);
  await page.goto(`${app.url}/form.html?album=${a3()}&group=DEMO_PG1&groupName=${encodeURIComponent('Група 1')}&edit=${order.id}&key=${order.secret}`);
  await page.waitForSelector('.rrow, .rempty-pick');
  await page.locator('.rrow').first().locator('select[data-field="count"]').selectOption('1');
  await page.waitForSelector('.fsum-diff.is-refund');
  assert.match(await page.locator('.fsum-diff').textContent(), /Повернемо/);
  await page.click('.fsubmit');
  await page.waitForSelector('.osuccess-due.is-refund');
  assert.match(await page.locator('.osuccess-due').textContent(), /повернемо під час отримання фотографій — на картку або готівкою/);
  assert.equal(await page.locator('.paychoice').count(), 0);
  await page.click('.osuccess .btn-primary');
  await page.waitForSelector('.ord-due.is-refund');
  assert.match(await page.locator('.ord-due').textContent(), /Повернемо: \d+/);
  assert.equal(await page.locator('.ord-pay .paid-badge').count(), 1);
  assert.equal(await page.locator('.ord-pay-btn').count(), 0);

  // знову збільшили — доплата карткою саме на різницю
  await page.click('.ord-edit-btn');
  await page.waitForSelector('.rrow, .rempty-pick');
  await page.locator('.rrow').first().locator('select[data-field="count"]').selectOption('4');
  await page.click('.fsubmit');
  await page.waitForSelector('.osuccess .paychoice-card');
  const due = fullOrder(order.id).due;
  assert.ok(due > 0);
  await page.click('.paychoice-card');
  await page.waitForURL(/__liqpay\/api\/3\/checkout/);
  assert.match(await page.locator('.sum').textContent(), new RegExp(String(due)));
  await page.click('button[value=pay]');
  await page.waitForSelector('.ord-pay-result.note-ok');
  assert.equal(await page.locator('.ord-due').count(), 0);
  const o = fullOrder(order.id);
  assert.deepEqual([o.paid, o.due, o.paidAmount], [true, 0, o.totalPrice]);
  assert.deepEqual(page.errors, []);
});

test('з форми зміни — у галерею й назад: вибрані фото збережені, нове додається', async () => {
  const order = createOrder('Галерея Зміна');
  const page = await newPage(browser);
  await page.goto(orderUrl(order));
  await page.click('.ord-edit-btn');
  await page.waitForSelector('.rrow, .rempty-pick');
  await page.click('text=Перейти до перегляду фотографій');
  await page.waitForSelector('.gtile');
  assert.match(page.url(), /gallery\.html\?.*edit=/);
  assert.equal(await page.locator('#n').textContent(), '1', 'фото із замовлення вже вибране');
  await page.locator('.gsel-btn:not(.is-on)').first().click();
  await page.click('#confirm');
  await page.waitForSelector('.fedit-banner');
  await page.waitForFunction(() => document.querySelectorAll('.rrow').length === 2);
  await page.locator('.rrow').nth(1).locator('select[data-field="format"]').selectOption('Електронні');
  await page.click('.fsubmit');
  await page.waitForSelector('.osuccess .paychoice');                 // ще не оплачене: звичайний вибір оплати
  assert.match(await page.locator('.paychoice-q').textContent(), /Як бажаєте оплатити/);
  await page.click('.paychoice-cash');
  await page.waitForSelector('.osuccess-cash, .osuccess-due');
  const o = post('getOrder', { id: order.id, key: order.secret }).order;
  assert.equal(o.items.length, 2);
  assert.equal(o.payMethod, 'cash');
  assert.deepEqual(page.errors, []);
});

test('прийом закрито: кнопки зміни немає, форма зміни пояснює чому', async () => {
  // фотограф може оформити замовлення й після кінцевої дати — а клієнт змінити його вже не може
  const order = createOrder('Закритий Бланк', 1, { albumId: app.seeded.albums.a4.id, group: {}, token: tok(),
    item: { photoNumber: '6040.JPG', photoType: 'Репортаж', photoSize: '10x15', photoFormat: 'Друковані' } });
  const page = await newPage(browser);
  await page.goto(`${app.url}/order.html?id=${order.id}&key=${order.secret}`);
  await page.waitForSelector('.ord-card');
  assert.equal(await page.locator('.ord-edit-btn').count(), 0);
  await page.goto(`${app.url}/form.html?album=${app.seeded.albums.a4.id}&edit=${order.id}&key=${order.secret}`);
  await page.waitForSelector('.fedit-closed');
  assert.match(await page.locator('.fedit-closed').textContent(), /Змінити замовлення вже не можна/);
  assert.equal(await page.locator('.fsubmit').count(), 0);
  assert.deepEqual(page.errors, []);
});
