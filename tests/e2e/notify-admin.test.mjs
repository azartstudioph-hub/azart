// Сповіщення, частина 2: шапка без теми й мови, смужка «Увімкніть сповіщення», push після реєстрації,
// вкладки налаштувань і фільтр типів, приховування замовлень, повідомлення від адміністратора.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, launchBrowser, newPage } from './helpers.mjs';

const pushes = [];
function fetchStub(url, o) {
  const resp = (status, obj) => ({ getResponseCode: () => status, getContentText: () => JSON.stringify(obj || {}) });
  if (url.startsWith('https://fcm.googleapis.com/')) { pushes.push(url); return resp(201); }
  if (url.includes('api.telegram.org')) return resp(200, { ok: true, result: [] });
  throw new Error('unexpected fetch ' + url);
}

let app, browser;
test.before(async () => { app = await startApp({ gasOptions: { fetch: fetchStub } }); browser = await launchBrowser(); });
test.after(async () => { await browser.close(); await app.close(); });

const noErrors = (page) => page.errors.filter((e) => !/401|403|UNAUTH/.test(e));
let seq = 0;
function member(extra = {}) {
  seq++;
  const d = app.gas.post({ action: 'userRegister', profile: { name: 'Тато Тест' + seq, phone: '09700000' + String(10 + seq), email: '', kindergarten: 'Сад 7', groupName: '2', ...extra }, password: 'member-pass-1' }).data;
  return { token: d.token, expiresAt: d.expiresAt, user: d.user, checkedAt: Date.now() };
}
async function asMember(s, opts = {}) {
  const page = await newPage(browser, opts);
  if (s) await page.addInitScript((x) => localStorage.setItem('azart_user', JSON.stringify(x)), s);
  return page;
}
/** Справжня підписка потребує сервісу Google — підміняємо лише її. */
async function fakePush(page) {
  await page.context().grantPermissions(['notifications'], { origin: app.url });
  await page.addInitScript(() => {
    // як у справжньому браузері: підписка переживає перезавантаження сторінки
    const make = (endpoint) => ({ endpoint, options: {}, toJSON() { return { endpoint, keys: { p256dh: 'p', auth: 'a' } }; }, unsubscribe: async () => { localStorage.removeItem('fake_push'); return true; } });
    PushManager.prototype.subscribe = async function () {
      const ep = 'https://fcm.googleapis.com/fcm/send/dev-' + Math.random().toString(36).slice(2);
      localStorage.setItem('fake_push', ep);
      return make(ep);
    };
    PushManager.prototype.getSubscription = async function () { const ep = localStorage.getItem('fake_push'); return ep ? make(ep) : null; };
  });
}
const devices = (s) => app.gas.post({ action: 'notifSettings', utoken: s.token }).data.settings.push.devices;

test('шапка: без кнопок теми й мови; ⚙ є всюди, зокрема в адмінці', async () => {
  for (const [url, opts] of [['index.html', {}], ['form.html?album=' + app.seeded.albums.a1.id, {}], ['admin.html', { admin: app.seeded.token }]]) {
    const page = await newPage(browser, opts);
    await page.goto(`${app.url}/${url}`);
    await page.waitForSelector('.hdr-settings');
    assert.equal(await page.locator('.lang, .lang-btn').count(), 0, url);
    assert.equal(await page.locator('.theme-btn:not(.hdr-settings):not(.hdr-bell)').count(), 0, url);
    await page.context().close();
  }
});

test('смужка «Увімкніть сповіщення»: є, поки нічого не підключено; ✕ ховає назавжди', async () => {
  const s = member();
  const page = await asMember(s);
  await page.goto(`${app.url}/index.html`);
  await page.waitForSelector('.ntf-prompt');
  assert.match(await page.locator('.ntf-prompt').textContent(), /Увімкніть сповіщення/);
  await page.click('.ntf-prompt-x');
  assert.equal(await page.locator('.ntf-prompt').count(), 0);
  await page.goto(`${app.url}/prices.html`);
  await page.waitForSelector('.hdr-bell');
  await page.waitForTimeout(1200);
  assert.equal(await page.locator('.ntf-prompt').count(), 0, 'після ✕ не повертається');
  await page.context().close();

  // гостям і на сторінці налаштувань — немає
  const guest = await newPage(browser);
  await guest.goto(`${app.url}/index.html`);
  await guest.waitForTimeout(1000);
  assert.equal(await guest.locator('.ntf-prompt').count(), 0);
  await guest.context().close();
});

test('смужка: «Увімкнути» підписує пристрій і зникає', async () => {
  const s = member();
  const page = await asMember(s);
  await fakePush(page);
  await page.goto(`${app.url}/orders.html`);
  await page.waitForSelector('.ntf-prompt button:has-text("Увімкнути")');
  await page.click('.ntf-prompt button:has-text("Увімкнути")');
  await page.waitForSelector('.ntf-prompt', { state: 'detached' });
  assert.equal(devices(s), 1);
  await page.reload();
  await page.waitForSelector('.hdr-bell');
  await page.waitForTimeout(1200);
  assert.equal(await page.locator('.ntf-prompt').count(), 0, 'вже підключено — не пропонує');
  assert.deepEqual(noErrors(page), []);
  await page.context().close();
});

test('після реєстрації сповіщення в браузері вмикаються самі', async () => {
  const page = await newPage(browser);
  await fakePush(page);
  await page.goto(`${app.url}/login.html?next=orders.html#register`);
  await page.waitForSelector('select[name=group]');
  await page.fill('input[name=name]', 'Автоматична Підписка');
  await page.fill('input[name=tel]', '0975550001');
  await page.selectOption('select[name=kindergarten]', 'Сад 7');
  await page.selectOption('select[name=group]', '4');
  await page.click('.acc-gen');
  await page.click('form button[type=submit]');
  await page.waitForURL(/orders\.html/);
  await page.waitForSelector('.ord-tile');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('azart_user')));
  assert.equal(devices(saved), 1, 'пристрій підписано');
  await page.waitForTimeout(1000);
  assert.equal(await page.locator('.ntf-prompt').count(), 0, 'смужка не потрібна');
  assert.deepEqual(noErrors(page), []);
  await page.context().close();
});

test('налаштування: вкладки; фільтр типів; приховати свої замовлення', async () => {
  const guest = await newPage(browser);
  await guest.goto(`${app.url}/settings.html`);
  await guest.waitForSelector('.stg-tab.is-active');
  assert.match(await guest.locator('.stg-tab.is-active').textContent(), /Система/, 'гостю — одразу тема й мова');
  await guest.context().close();

  const s = member({ groupName: '3' });
  const page = await asMember(s);
  await page.goto(`${app.url}/settings.html`);
  await page.waitForSelector('.stg-tab.is-active');
  assert.match(await page.locator('.stg-tab.is-active').textContent(), /Сповіщення/);
  const blankRow = page.locator('.ntf-type', { hasText: 'Нові свята' });
  await blankRow.waitFor();
  await blankRow.locator('.ntf-switch').click();
  await page.waitForFunction(() => {
    const sw = [...document.querySelectorAll('.ntf-type')].find((x) => x.textContent.includes('Нові свята')).querySelector('.ntf-switch');
    return !sw.disabled && !sw.checked;
  });
  assert.deepEqual(app.gas.post({ action: 'notifSettings', utoken: s.token }).data.settings.types.off, ['blank']);

  // приховати замовлення
  await page.click('.stg-tab:has-text("Конфіденційність")');
  await page.waitForURL(/#privacy$/);
  // саме перемикач конфіденційності (панель сповіщень могла ще не зникнути)
  const sw = page.getByRole('switch', { name: 'Приховати мої замовлення' });
  assert.equal(await sw.isChecked(), false, 'за замовчуванням вимкнено');
  await sw.click();
  await page.locator('text=Увімкнено: замовлення бачите лише ви й фотограф').waitFor();
  assert.equal(app.gas.post({ action: 'userMe', utoken: s.token }).data.user.hideOrders, true);

  // замовлення з цього акаунта: інші його не бачать, власник — з позначкою
  const albumId = app.seeded.albums.a2.id;
  const o = app.gas.post({ action: 'createOrder', utoken: s.token, requestId: 'hide' + Date.now(), order: { albumId, clientName: 'Прихована Мама', phone: '0970000013', items: [{ photoNumber: '6040.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 1 }] } });
  assert.ok(o.ok, JSON.stringify(o.error));
  await page.goto(`${app.url}/album-orders.html?album=${albumId}`);
  await page.waitForSelector('.aord-card');
  const mine = page.locator('.aord-card', { hasText: 'Прихована Мама' });
  await mine.locator('.aord-hidden').waitFor();
  const other = await newPage(browser);
  await other.goto(`${app.url}/album-orders.html?album=${albumId}`);
  await other.waitForSelector('.aord-card');
  assert.equal(await other.locator('.aord-card', { hasText: 'Прихована Мама' }).count(), 0);
  await other.context().close();
  assert.deepEqual(noErrors(page), []);
  await page.context().close();
});

test('адміністратор: «Сповіщення» — групі, історія, типи; «Написати» з «Користувачів»', async () => {
  const target = member({ groupName: '6', name: 'Цільова Мама' });
  const outsider = member({ groupName: '7' });
  const page = await newPage(browser, { admin: app.seeded.token });
  await page.goto(`${app.url}/admin.html`);
  await page.click('button.adm-link:has-text("Сповіщення")');
  await page.waitForSelector('.anf-form');
  await page.click('.anf-seg .stg-opt:has-text("Групі")');
  await page.selectOption('.anf-who select >> nth=0', 'Сад 7');
  await page.selectOption('.anf-who select >> nth=1', '6');
  await page.locator('.anf-count', { hasText: 'Отримають: 1' }).waitFor();
  await page.fill('.anf-form input[maxlength="120"]', 'Збори в групі 6');
  await page.fill('.anf-body', 'У п’ятницю о 17:00.');
  await page.click('.anf-bar button:has-text("Надіслати")');
  await page.click('.modal:not(.anf-modal) button.btn-primary:has-text("Надіслати")');
  await page.waitForSelector('.anf-item');
  assert.match(await page.locator('.anf-item').first().textContent(), /Збори в групі 6.*Садочок 7, група 6.*прочитали 0 з 1/s);
  const inbox = (s) => app.gas.post({ action: 'notifList', utoken: s.token }).data.items.map((x) => x.title);
  assert.ok(inbox(target).includes('Збори в групі 6'));
  assert.ok(!inbox(outsider).includes('Збори в групі 6'));

  // типи: вимкнути нові бланки для всіх
  await page.click('.anf-tabs .stg-tab:has-text("Типи")');
  const row = page.locator('.anf-types .ntf-type', { hasText: 'Нові свята' });
  await row.waitFor();
  await row.locator('.ntf-switch').click();
  await page.waitForFunction(() => {
    const r = [...document.querySelectorAll('.anf-types .ntf-type')].find((x) => x.textContent.includes('Нові свята'));
    return r && !r.querySelector('.ntf-switch').checked && !r.querySelector('.ntf-switch').disabled;
  });
  assert.deepEqual(app.gas.post({ action: 'adminNotifyConfig', token: app.seeded.token }).data.config.off, ['blank']);
  await page.keyboard.press('Escape');

  // «Написати» в «Користувачах» — одразу «Одній людині» з цією людиною
  await page.click('button.adm-link:has-text("Користувачі")');
  await page.fill('.usr-top input', 'Цільова');
  await page.waitForFunction(() => document.querySelectorAll('.usr-row').length === 1);
  await page.click('.usr-row button:has-text("Написати")');
  await page.waitForSelector('.anf-picked');
  assert.match(await page.locator('.anf-picked').textContent(), /Цільова Мама/);
  assert.match(await page.locator('.anf-seg .stg-opt.is-active').textContent(), /Одній людині/);
  await page.locator('.anf-count', { hasText: 'Отримають: 1' }).waitFor();
  assert.deepEqual(noErrors(page), []);
  await page.context().close();
  app.gas.post({ action: 'adminSetNotifyConfig', token: app.seeded.token, off: [] });
});
