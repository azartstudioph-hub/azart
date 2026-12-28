// Зручність для батьків: форма (свято й група вгорі, порожній стан, «Повернути», підказка знижки,
// «Вся фотосесія»), галерея (номери, вибрані, пошук кількох номерів, порівняння, «Назад» закриває фото,
// поділитися вибором), кабінет (оплата, готівка, кілька дітей), «Продовжити без реєстрації».
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, launchBrowser, newPage } from './helpers.mjs';

let app, browser;
test.before(async () => { app = await startApp(); browser = await launchBrowser(); });
test.after(async () => { await browser.close(); await app.close(); });

const a1 = () => app.seeded.albums.a1.id;
const g2 = () => `album=${a1()}&group=DEMO_G2&groupName=${encodeURIComponent('Група 2')}`;

test('форма: свято й група вгорі, «Назад» — до груп; без фото — підказка «Обрати фото»', async () => {
  const page = await newPage(browser);
  await page.goto(`${app.url}/form.html?${g2()}`);
  await page.waitForSelector('.rempty-pick');
  const where = await page.locator('.fwhere').textContent();
  assert.match(where, /Новорічне свято/);
  assert.match(where, /Група 2/);
  assert.match(await page.locator('.bare-back, .back-link').first().getAttribute('href'), /^groups\.html\?album=/);
  assert.equal(await page.locator('.rrow').count(), 0, 'без порожньої картки «Немає фото · 0 грн»');
  assert.equal(await page.locator('.rtool .rbtn:not(.rbtn-help)').isDisabled(), true, '«Видалити фото» неактивна');
  await page.click('.rempty-pick .btn-primary');
  await page.waitForSelector('.gtile');
  assert.deepEqual(page.errors, []);
});

test('галерея: свято й група, номери замість назв файлів, великий кружок, пошук кількох номерів, «лише вибрані», прибрати з вибраних', async () => {
  const page = await newPage(browser, { width: 1300, height: 900 });
  await page.goto(`${app.url}/gallery.html?${g2()}`);
  await page.waitForSelector('.gtile');
  assert.match(await page.locator('.gtitle').textContent(), /Новорічне свято.*Група 2/);
  const label = await page.locator('.gtile-name').first().textContent();
  assert.match(label, /^\d+$/, 'номер фото: ' + label);
  const box = await page.locator('.gsel-btn').first().boundingBox();
  assert.ok(box.width >= 36, 'кружок ' + box.width);

  await page.locator('.gsel-btn').nth(0).click();
  await page.locator('.gsel-btn').nth(2).click();
  await page.locator('.gsel-btn').nth(4).click();
  assert.equal(await page.locator('#n').textContent(), '3');
  // пошук кількох номерів одразу
  const nums = await page.locator('.gtile-name').evaluateAll((els) => els.slice(0, 4).map((e) => e.textContent));
  await page.fill('.gsearch', `${nums[0]}, ${nums[3]}`);
  await page.waitForFunction(() => document.querySelectorAll('.gtile').length === 2);
  await page.fill('.gsearch', `${nums[0]}-${nums[3]}`);
  await page.waitForFunction(() => document.querySelectorAll('.gtile').length === 4);
  await page.fill('.gsearch', '');
  // лише вибрані
  await page.check('#onlySel');
  await page.waitForFunction(() => document.querySelectorAll('.gtile').length === 3);
  // прибрати з вибраних хрестиком у списку
  await page.locator('.gsel-rm').first().click();
  assert.equal(await page.locator('#n').textContent(), '2');
  await page.waitForFunction(() => document.querySelectorAll('.gtile').length === 2);
  // «Скинути вибір» → «Повернути»
  await page.uncheck('#onlySel');
  await page.click('#reset');
  assert.equal(await page.locator('#n').textContent(), '0');
  await page.click('.toast-action');
  assert.equal(await page.locator('#n').textContent(), '2');
  assert.deepEqual(page.errors, []);
});

test('галерея: «Порівняти два фото»; системна «Назад» закриває фото й порівняння, а не сторінку', async () => {
  const page = await newPage(browser, { width: 1300, height: 900 });
  await page.goto(`${app.url}/form.html?${g2()}`);
  await page.waitForSelector('.rempty-pick');
  await page.goto(`${app.url}/gallery.html?${g2()}`);
  await page.waitForSelector('.gtile');
  await page.locator('.gtile img').first().click();
  await page.waitForSelector('.pv');
  await page.goBack();
  await page.waitForSelector('.pv', { state: 'detached' });
  assert.match(page.url(), /gallery\.html/, 'лишились у галереї');
  await page.locator('.gsel-btn').nth(0).click();
  await page.locator('.gsel-btn').nth(1).click();
  await page.click('.gextra .gbtn:has-text("Порівняти")');
  await page.waitForSelector('.cmp');
  assert.equal(await page.locator('.cmp-pane').count(), 2);
  const n0 = await page.locator('.cmp-name').nth(0).textContent();
  await page.locator('.cmp-pane').nth(0).locator('.cmp-nav').nth(1).click();
  assert.notEqual(await page.locator('.cmp-name').nth(0).textContent(), n0, 'кожне фото гортається окремо');
  await page.goBack();
  await page.waitForSelector('.cmp', { state: 'detached' });
  assert.match(page.url(), /gallery\.html/);
  // «Підтвердити» повертає у форму кроком назад (без зайвого запису в історії)
  await page.click('#confirm');
  await page.waitForSelector('.rrow');
  assert.equal(await page.locator('.rrow').count(), 2);
  assert.deepEqual(page.errors, []);
});

test('форма: видалена картка повертається кнопкою в тості; підказка «Ще N грн — і електронні в подарунок»', async () => {
  const page = await newPage(browser);
  await page.goto(`${app.url}/gallery.html?${g2()}`);
  await page.waitForSelector('.gtile');
  await page.locator('.gsel-btn').nth(0).click();
  await page.locator('.gsel-btn').nth(1).click();
  await page.click('#confirm');
  await page.waitForSelector('.rrow');
  // без розміру — «—», а не «0 грн»
  assert.equal((await page.locator('.rrow-price').first().textContent()).trim(), '—');
  for (const i of [0, 1]) {
    const row = page.locator('.rrow').nth(i);
    await row.locator('select[data-field="size"]').selectOption('30x45');
    await row.locator('select[data-field="format"]').selectOption('Друковані');
    const type = row.locator('select[data-field="type"]');
    if (await type.isEnabled()) await type.selectOption('На фоні');
  }
  await page.waitForSelector('.fnext:not([hidden])');
  assert.match(await page.locator('.fnext').textContent(), /Ще \d+ грн — і електронні фото в подарунок/);
  const name = await page.locator('.rrow-name').first().textContent();
  await page.locator('.rrow').first().locator('[data-act="remove"]').click();
  assert.equal(await page.locator('.rrow').count(), 1);
  await page.click('.toast-action:has-text("Повернути")');
  assert.equal(await page.locator('.rrow').count(), 2);
  assert.equal(await page.locator('.rrow-name').first().textContent(), name, 'на тому самому місці');
  assert.deepEqual(page.errors, []);
});

test('«Вся фотосесія»: розмір і формат заповнюються самі — можна одразу оформити', async () => {
  const a3 = app.seeded.albums.a3.id;
  const page = await newPage(browser);
  await page.goto(`${app.url}/gallery.html?album=${a3}&group=DEMO_PG1&groupName=${encodeURIComponent('Група 1')}`);
  await page.waitForSelector('.gtile');
  await page.locator('.gsel-btn').nth(0).click();
  await page.locator('.gsel-btn').nth(1).click();
  await page.click('#confirm');
  await page.waitForSelector('.rrow');
  await page.check('#fullSessionToggle');
  const formats = await page.locator('select[data-field="format"]').evaluateAll((els) => els.map((e) => e.value));
  assert.deepEqual(formats, ['Електронні', 'Електронні']);
  assert.match(await page.locator('.rsession-note').textContent(), /розмір і формат обирати не потрібно/);
  await page.fill('#customerName', 'Сесія Повна');
  await page.fill('#customerPhone', '0501239876');
  await page.click('.fsubmit');
  await page.waitForSelector('.osuccess');
});

test('поділитися вибором: посилання відкриває галерею з тими самими фото в іншому браузері', async () => {
  const page = await newPage(browser);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  await page.goto(`${app.url}/gallery.html?${g2()}`);
  await page.waitForSelector('.gtile');
  await page.locator('.gsel-btn').nth(1).click();
  await page.locator('.gsel-btn').nth(3).click();
  const names = await page.locator('.gsel-name').evaluateAll((els) => els.map((e) => e.getAttribute('title')));
  // посилання таке, як його будує кнопка «Поділитися»
  const url = await page.evaluate(async () => (await import('./assets/js/share.js')).selectionUrl({
    albumId: new URLSearchParams(location.search).get('album'), group: 'DEMO_G2', groupName: 'Група 2',
    names: [...document.querySelectorAll('.gsel-name')].map((e) => e.getAttribute('title'))
  }));
  assert.match(url, /gallery\.html\?.*pick=/);
  const other = await newPage(browser);                 // інший браузер — бабуся
  await other.goto(url);
  await other.waitForSelector('.gtile');
  await other.waitForFunction(() => document.querySelector('#n').textContent === '2');
  assert.deepEqual(await other.locator('.gsel-name').evaluateAll((els) => els.map((e) => e.getAttribute('title'))), names);
  assert.ok(!/pick=/.test(other.url()), 'посилання прибрано з адреси');
  assert.match(await other.locator('.toast').first().textContent(), /Додано фото з посилання: 2/);
  await page.click('.gextra .gbtn:has-text("Поділитися")');
  await page.waitForSelector('.toast');
  assert.deepEqual([...page.errors, ...other.errors], []);
});

test('гість: «Продовжити без реєстрації» — одразу садочок і свята', async () => {
  const page = await newPage(browser);
  await page.goto(`${app.url}/orders.html`);
  await page.waitForSelector('.ord-guest');
  await page.locator('.ord-guest .ocard-row').nth(1).click();
  await page.waitForURL(/blanks\.html\?sad=/);
  assert.match(await page.locator('h1').textContent(), /Садочок/);
});

test('кабінет: замовлення вгорі з «Оплатити карткою» й позначкою готівки; кілька дітей — свій садочок і група', async () => {
  const token = app.seeded.token;
  app.gas.props.LIQPAY_PUBLIC_KEY = 'sandbox_i1'; app.gas.props.LIQPAY_PRIVATE_KEY = 'sandbox_k1';
  assert.ok(app.gas.post({ action: 'saveSettings', token, settings: { cardPayments: 'test' } }).ok);
  const reg = app.gas.post({ action: 'userRegister', profile: { name: 'Мама Двох', phone: '0632220011', email: '', kindergarten: 'Сад 7', groupName: '2' }, password: 'member-pass-1' }).data;
  let n = 0;
  const mk = (name) => app.gas.post({ action: 'createOrder', utoken: reg.token, requestId: 'kid' + (++n) + Date.now() + 'xx', order: { albumId: a1(), groupFolderId: 'DEMO_G2', groupName: 'Група 2', clientName: name, phone: '0632220011', items: [{ photoNumber: 'IMG_5701.JPG', photoType: 'Репортаж', photoSize: '10x15', photoFormat: 'Друковані', count: 1 }] } }).data;
  const card = mk('Мама Двох');
  const cash = mk('Мама Двох Готівка');
  app.gas.post({ action: 'choosePayment', id: cash.id, key: cash.secret, method: 'cash' });
  const page = await newPage(browser);
  await page.addInitScript((x) => { if (!localStorage.getItem('azart_user')) localStorage.setItem('azart_user', JSON.stringify(x)); }, { token: reg.token, expiresAt: reg.expiresAt, user: reg.user, checkedAt: Date.now() });
  await page.goto(`${app.url}/cabinet.html`);
  await page.waitForSelector('.acc-order');
  const kids = await page.evaluate(() => [...document.querySelector('.acc-cab').children].map((e) => e.className));
  assert.equal(kids[1], 'acc-box acc-orders');
  // обрали готівку — позначка видна, але передумати й оплатити карткою можна
  assert.equal(await page.locator('.acc-order-pay').count(), 2);
  assert.equal(await page.locator('.acc-order-tag:has-text("Оплата готівкою при отриманні")').count(), 1);
  void card;

  // друга дитина в іншому садочку
  await page.click('.acc-cab-grid .acc-box .btn-ghost:has-text("Змінити")');
  await page.click('.acc-kid-add');
  await page.locator('.acc-kid select[name=kindergarten]').selectOption('Сад 1');
  await page.locator('.acc-kid select[name=group]').selectOption('5');
  await page.click('.acc-form .btn-primary');
  await page.waitForSelector('.acc-row:has-text("Ще діти")');
  const me = app.gas.post({ action: 'userMe', utoken: reg.token }).data.user;
  assert.deepEqual(me.children, [{ kindergarten: 'Сад 1', groupName: '5' }]);
  // «Замовлення»: перемикач садочків дітей
  await page.goto(`${app.url}/orders.html`);
  await page.waitForSelector('.ord-kids');
  assert.equal(await page.locator('.ord-kid').count(), 2);
  await page.locator('.ord-kid', { hasText: 'Садочок 1' }).click();
  await page.waitForSelector('.ord-who:has-text("Садочок 1")');
  assert.match(await page.locator('.ord-who').textContent(), /група 5/);
  assert.ok(app.gas.post({ action: 'saveSettings', token, settings: { cardPayments: 'off' } }).ok);
});

test('підказка до знижки рахує суму після подарунка: 6 фото, разом 900 — до 1000 лишилось 100, а не 40', async () => {
  const page = await newPage(browser, { width: 390, height: 844, mobile: true });
  await page.goto(`${app.url}/gallery.html?${g2()}`);
  await page.waitForSelector('.gtile');
  for (let i = 0; i < 6; i++) await page.locator('.gsel-btn').nth(i).click();
  await page.click('#confirm');
  await page.waitForSelector('.rrow');
  assert.equal(await page.locator('.rrow').count(), 6);
  for (let i = 0; i < 6; i++) {
    const row = page.locator('.rrow').nth(i);
    const type = row.locator('select[data-field="type"]');
    if (await type.isEnabled()) await type.selectOption('На фоні');
    await row.locator('select[data-field="size"]').selectOption('20x30');
    await row.locator('select[data-field="format"]').selectOption('Друковані + електронні');
  }
  const total = page.locator('.fsum-total');
  assert.match((await total.textContent()).replace(/\s/g, ''), /900грн/);
  assert.match(await page.locator('#app').textContent(), /електронні фото безкоштовно/);
  assert.equal((await page.locator('.fnext').textContent()).trim(), 'Ще 100 грн — і знижка 10%');
  if (process.env.SHOT) { await page.locator('.fnext').scrollIntoViewIfNeeded(); await page.screenshot({ path: process.env.SHOT }); }
  assert.deepEqual(page.errors, []);
});

test('замовлення, оформлене за старим правилом: без змін показує свою суму, після зміни — нову', async () => {
  const call = (p) => { const r = app.gas.post(p); assert.ok(r.ok, JSON.stringify(r.error)); return r.data; };
  const item = (n, size, format) => ({ photoNumber: n, photoType: 'На фоні', photoSize: size, photoFormat: format, count: 1 });
  const both = 'Друковані + електронні';
  const items = [1, 2, 3, 4, 5, 6].map((n) => item(`IMG_90${n}.JPG`, '20x30', both)).concat(item('IMG_907.JPG', '10x15', both));
  const o = call({ action: 'createOrder', requestId: 'oldrule12345', order: { albumId: a1(), groupFolderId: 'DEMO_G2', groupName: 'Група 2', clientName: 'Олена Тест', phone: '0631112233', items } });
  assert.equal(o.totalPrice, 960);
  // як було до зміни правила: база 1030 давала 10% → 864
  app.gas.run('withLock_', () => {
    const row = app.gas.run('readAll_', 'Orders').find((x) => x.id === o.id);
    row.totalPrice = 864;
    app.gas.run('writeRow_', 'Orders', row);
    app.gas.run('readAll_', 'OrderItems').filter((x) => x.orderId === o.id).forEach((x) => { x.price *= 0.9; app.gas.run('writeRow_', 'OrderItems', x); });
  });
  const page = await newPage(browser);
  await page.goto(`${app.url}/form.html?${g2()}&edit=${o.id}&key=${o.secret}`);
  await page.waitForSelector('.rrow');
  const total = () => page.locator('.fsum-total').textContent().then((s) => s.replace(/\s/g, ''));
  assert.match(await total(), /864грн/);
  assert.equal(await page.locator('.fnext').isHidden(), true);
  await page.locator('.rrow').nth(6).locator('select[data-field="size"]').selectOption('15x21');
  assert.match(await total(), /990грн/);
  assert.match(await page.locator('.fnext').textContent(), /Ще 10 грн — і знижка 10%/);
  assert.deepEqual(page.errors, []);
});
