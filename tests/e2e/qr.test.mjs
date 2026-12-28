// QR-коди: кабінет (код клієнта + історія), картка клієнта, бланки, замовлення,
// перегляд на весь екран, PNG/PDF (код у файлах справді читається), сканер з фото.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { startApp, launchBrowser, newPage } from './helpers.mjs';
import jsQR from '../../assets/js/vendor/jsqr.js';

let app, browser, olena, order;
const session = (d) => ({ token: d.token, expiresAt: d.expiresAt, user: d.user, checkedAt: Date.now() });
async function userPage(opts = {}) {
  const p = await newPage(browser, opts);
  await p.addInitScript((s) => localStorage.setItem('azart_user', JSON.stringify(s)), session(olena));
  return p;
}

test.before(async () => {
  app = await startApp();
  browser = await launchBrowser();
  olena = app.gas.post({ action: 'userRegister', profile: { name: 'Коваленко Олена', phone: '0681234500', email: '', kindergarten: 'Сад 7', groupName: '1' }, password: 'member-pass-1' }).data;
  order = app.gas.post({ action: 'createOrder', utoken: olena.token, requestId: 'qr-' + crypto.randomUUID(), order: { albumId: app.seeded.albums.a1.id, groupFolderId: 'DEMO_G1', groupName: 'Група 1', clientName: 'Коваленко Олена', phone: '0681234500', comment: '', items: [{ photoNumber: 'IMG_5301.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 2 }] } }).data;
});
test.after(async () => { await browser.close(); await app.close(); });

/** Розпізнає QR на PNG (у браузері, тим самим jsQR, що й сканер сайту). */
async function decodePng(page, file) {
  const b64 = fs.readFileSync(file).toString('base64');
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const { default: decode } = await import('./assets/js/vendor/jsqr.js');
    const px = ctx.getImageData(0, 0, c.width, c.height);
    const r = decode(px.data, px.width, px.height);
    return { text: r ? r.data : '', w: c.width, h: c.height };
  }, b64);
}

/** PDF: дістає картинку сторінки (deflate, RGB) і розпізнає QR. */
function decodePdf(file) {
  const buf = fs.readFileSync(file);
  assert.equal(buf.subarray(0, 8).toString('latin1'), '%PDF-1.4');
  const head = buf.toString('latin1');
  const m = /\/Width (\d+) \/Height (\d+) \/ColorSpace \/DeviceRGB \/BitsPerComponent 8 \/Filter \/FlateDecode \/Length (\d+) >>\nstream\n/.exec(head);
  assert.ok(m, 'у PDF є картинка сторінки');
  const [w, h, len] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const start = m.index + m[0].length;
  const rgb = zlib.inflateSync(buf.subarray(start, start + len));
  assert.equal(rgb.length, w * h * 3);
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0, j = 0; j < rgb.length; i += 4, j += 3) { rgba[i] = rgb[j]; rgba[i + 1] = rgb[j + 1]; rgba[i + 2] = rgb[j + 2]; rgba[i + 3] = 255; }
  assert.match(head, /\/MediaBox \[0 0 419\.53 595\.28\]/);
  assert.match(head, /startxref\n\d+\n%%EOF\n$/);
  const r = jsQR(rgba, w, h);
  return r ? r.data : '';
}

test('кабінет: QR-код клієнта, перегляд на весь екран, PNG і PDF читаються, «Назад» закриває', async () => {
  const page = await userPage({ width: 1300, height: 950 });
  await page.goto(`${app.url}/cabinet.html`);
  await page.waitForSelector('.acc-qr .qr-tile svg');
  // під заголовком і над іншими блоками
  const order_ = await page.evaluate(() => {
    const kids = [...document.querySelector('.acc-cab').children].map((e) => e.className);
    return kids;
  });
  assert.equal(order_[0], 'acc-cab-head');
  assert.equal(order_[1], 'acc-box acc-orders', 'замовлення — одразу під привітанням');
  assert.equal(order_[2], 'acc-qr');
  // історія замовлень
  await page.waitForSelector('.acc-order');
  assert.equal(await page.locator('.acc-order').count(), 1);
  assert.match(await page.locator('.acc-order').textContent(), /Новорічне свято.*2 фото.*грн/);
  assert.match(await page.locator('.acc-order a.btn-primary').getAttribute('href'), new RegExp(`order\\.html\\?id=${order.id}&key=${order.secret}`));

  await page.click('.acc-qr .qr-tile');
  await page.waitForSelector('.qr-ov.is-open .qr-ov-card svg');
  assert.equal(await page.locator('.qr-ov-title').textContent(), 'Коваленко Олена');
  assert.equal(await page.locator('.qr-act').count(), 5);
  const bg = await page.evaluate(() => getComputedStyle(document.querySelector('.qr-ov')).backgroundColor);
  assert.match(bg, /rgba\(6, 10, 24, 0\.74\)/);
  // підписи кнопок не налазять один на один
  const boxes = await page.locator('.qr-act-l').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.right]; }));
  for (let i = 1; i < boxes.length; i++) assert.ok(boxes[i][0] >= boxes[i - 1][1] - 0.5, JSON.stringify(boxes));

  const want = `${app.url}/client.html?c=${olena.user.id}`;
  let dl = page.waitForEvent('download');
  await page.click('.qr-act-png');
  const png = await (await dl).path();
  const decoded = await decodePng(page, png);
  assert.equal(decoded.text, want);
  assert.deepEqual([decoded.w, decoded.h], [1240, 1754]);
  dl = page.waitForEvent('download');
  await page.click('.qr-act-pdf');
  assert.equal(decodePdf(await (await dl).path()), want);

  // поділитися без Web Share API — посилання копіюється
  await page.click('.qr-act-share');
  await page.waitForSelector('.toast:has-text("Посилання скопійовано")');

  // «Назад» у браузері закриває перегляд, а не сторінку
  await page.goBack();
  await page.waitForSelector('.qr-ov', { state: 'detached' });
  assert.match(page.url(), /cabinet\.html$/);
  await page.click('.acc-qr .qr-tile');
  await page.waitForSelector('.qr-ov.is-open');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.qr-ov', { state: 'detached' });
  assert.match(page.url(), /cabinet\.html$/);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('сканер: без камери — вибір фото; фото з QR клієнта відкриває картку клієнта (фотограф)', async () => {
  // спершу PNG коду клієнта
  const page0 = await userPage();
  await page0.goto(`${app.url}/cabinet.html`);
  await page0.click('.acc-qr .qr-tile');
  const dl = page0.waitForEvent('download');
  await page0.click('.qr-act-png');
  const png = await (await dl).path();
  const file = '/tmp/azart-client-qr.png';
  fs.copyFileSync(png, file);
  await page0.context().close();

  const page = await newPage(browser, { admin: app.seeded.token });
  await page.goto(`${app.url}/admin.html`);
  await page.click('.adm-scan');
  await page.waitForSelector('.qr-scan.no-camera');
  assert.match(await page.locator('.qr-scan-hint').textContent(), /Камера недоступна|Немає доступу/);
  await page.setInputFiles('.qr-scan input[type=file]', file);
  await page.waitForURL(/client\.html\?c=/);
  await page.waitForSelector('.cl-head');
  assert.equal(await page.locator('.cl-head .page-title').textContent(), 'Коваленко Олена');
  assert.equal(await page.locator('.cl-stat b').first().textContent(), '1');
  assert.equal(await page.locator('.acc-order').count(), 1);
  await page.context().close();
});

test('картка клієнта: стороннім нічого не видно, власник потрапляє в кабінет', async () => {
  const stranger = await newPage(browser);
  await stranger.goto(`${app.url}/client.html?c=${olena.user.id}`);
  await stranger.waitForSelector('.cl-private');
  assert.doesNotMatch(await stranger.locator('#app').textContent(), /Коваленко|0681234500|068 123/);
  await stranger.context().close();
  const owner = await userPage();
  await owner.goto(`${app.url}/client.html?c=${olena.user.id}`);
  await owner.waitForURL(/cabinet\.html#orders$/);
  await owner.context().close();
});

test('бланки: компактний QR на кожній картці; QR веде одразу в бланк', async () => {
  const page = await newPage(browser);
  await page.goto(`${app.url}/blanks.html?sad=${encodeURIComponent('Сад 7')}`);
  await page.waitForSelector('.bcard .bcard-qr');
  const cards = await page.locator('.bcard').count();
  assert.equal(await page.locator('.bcard-qr').count(), cards);
  await page.locator('.bcard', { hasText: 'Новорічне свято' }).locator('.bcard-qr').click();
  await page.waitForSelector('.qr-ov.is-open');
  assert.equal(await page.locator('.qr-ov-title').textContent(), 'Новорічне свято');
  assert.match(await page.locator('.qr-ov-sub').textContent(), /Садочок 7/);
  await page.keyboard.press('Escape');
  await page.context().close();

  const go = await newPage(browser);
  await go.goto(`${app.url}/blanks.html?album=${app.seeded.albums.a1.id}`);
  await go.waitForURL(/(groups|form)\.html\?album=/);
  await go.context().close();
});

test('замовлення: QR у картці з даними; на телефоні — без переповнення', async () => {
  const page = await userPage({ width: 390, height: 844, mobile: true });
  await page.goto(`${app.url}/order.html?id=${order.id}&key=${order.secret}`);
  await page.waitForSelector('.ord-card .ord-qr .qr-tile');
  await page.click('.ord-qr .qr-tile');
  await page.waitForSelector('.qr-ov.is-open');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  const card = await page.locator('.qr-ov-card').boundingBox();
  assert.ok(card.width >= 280 && card.x >= 0 && card.x + card.width <= 390, JSON.stringify(card));
  const acts = await page.locator('.qr-ov-acts').boundingBox();
  assert.ok(acts.x >= 0 && acts.x + acts.width <= 390);
  await page.keyboard.press('Escape');
  await page.context().close();

  // без ключа (публічний перегляд) коду немає
  const pub = await newPage(browser);
  await pub.goto(`${app.url}/order.html?id=${order.id}`);
  await pub.waitForSelector('.ord-card');
  assert.equal(await pub.locator('.ord-qr').count(), 0);
  await pub.context().close();
});
