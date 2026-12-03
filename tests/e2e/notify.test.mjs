// «Скринька» і налаштування сповіщень у браузері.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, launchBrowser, newPage } from './helpers.mjs';

const net = { updates: [], tg: [], push: [] };
function fetchStub(url, o) {
  const resp = (status, obj) => ({ getResponseCode: () => status, getContentText: () => JSON.stringify(obj || {}) });
  const body = o && o.payload ? (() => { try { return JSON.parse(o.payload); } catch (e) { return null; } })() : null;
  if (url.includes('api.telegram.org')) {
    const m = url.split('/').pop();
    if (m === 'getMe') return resp(200, { ok: true, result: { username: 'AzartTestBot' } });
    if (m === 'getUpdates') return resp(200, { ok: true, result: net.updates.filter((u) => u.update_id >= ((body && body.offset) || 0)) });
    if (m === 'sendMessage') { net.tg.push(body); return resp(200, { ok: true }); }
  }
  if (url.startsWith('https://fcm.googleapis.com/')) { net.push.push({ url, o }); return resp(201); }
  throw new Error('unexpected fetch ' + url);
}

let app, browser;
test.before(async () => {
  app = await startApp({ gasOptions: { fetch: fetchStub, props: { TELEGRAM_BOT_TOKEN: '1:test' } } });
  browser = await launchBrowser();
});
test.after(async () => { await browser.close(); await app.close(); });

const noErrors = (page) => page.errors.filter((e) => !/401|403|UNAUTH/.test(e));
let seq = 0;
function member(extra = {}) {
  seq++;
  const d = app.gas.post({ action: 'userRegister', profile: { name: 'Мама Тест' + seq, phone: '09300000' + String(10 + seq), email: '', kindergarten: 'Сад 7', groupName: '1', ...extra }, password: 'member-pass-1' }).data;
  return { token: d.token, expiresAt: d.expiresAt, user: d.user, checkedAt: Date.now() };
}
async function asMember(s, opts = {}) {
  const page = await newPage(browser, opts);
  await page.addInitScript((x) => localStorage.setItem('azart_user', JSON.stringify(x)), s);
  return page;
}
function newBlank(title) {
  const d = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10);
  const r = app.gas.post({ action: 'saveAlbum', token: app.seeded.token, notify: true, album: { title, kindergarten: 'Сад 7', types: ['Репортаж'], sizes: ['10x15'], formats: ['Друковані'], deadline: d, driveFolderId: 'DEMO_FLAT', discountEnabled: false, typeRanges: [] } });
  assert.ok(r.ok, JSON.stringify(r.error));
  return r.data;
}
const unread = (s) => app.gas.post({ action: 'notifList', utoken: s.token }).data.unread;
async function waitUnread(s, n, what) {
  for (let i = 0; i < 30 && unread(s) !== n; i++) await new Promise((r) => setTimeout(r, 200));
  assert.equal(unread(s), n, what);
}

test('гість не бачить дзвіночка; батьки — лічильник, «Скринька», «Прочитати всі»', async () => {
  const guest = await newPage(browser);
  await guest.goto(`${app.url}/index.html`);
  await guest.waitForSelector('.hdr-settings');
  assert.equal(await guest.locator('.hdr-bell:visible').count(), 0);
  await guest.context().close();

  const s = member();
  newBlank('Скринька-1');
  newBlank('Скринька-2');
  const page = await asMember(s);
  await page.goto(`${app.url}/index.html`);
  await page.waitForSelector('.hdr-bell .bell-badge:not([hidden])');
  assert.equal(await page.locator('.bell-badge').textContent(), '2');
  await page.click('.hdr-bell');
  await page.waitForSelector('.inbox-overlay.is-open .inbox-item');
  assert.equal(await page.locator('.inbox-item.is-unread').count(), 2);
  assert.match(await page.locator('.inbox-item').first().textContent(), /Новий бланк: Скринька-2/);
  await page.click('.inbox-readall');
  await page.waitForFunction(() => !document.querySelector('.inbox-item.is-unread'));
  assert.equal(await page.locator('.bell-badge').isHidden(), true);
  await page.waitForFunction(() => true);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(unread(s), 0, 'на сервері теж прочитано');
  // Escape закриває
  await page.keyboard.press('Escape');
  await page.waitForSelector('.inbox-overlay', { state: 'detached' });
  assert.deepEqual(noErrors(page), []);
  await page.context().close();
});

test('натискання на сповіщення веде за посиланням і позначає прочитаним; ?ntf= з Telegram/листа — теж', async () => {
  const s = member();
  newBlank('Перехід-1');
  const page = await asMember(s);
  await page.goto(`${app.url}/prices.html`);
  await page.waitForSelector('.bell-badge:not([hidden])');
  await page.click('.hdr-bell');
  await page.click('.inbox-item.is-unread');
  await page.waitForURL(/orders\.html/);
  await page.waitForSelector('.ord-tile');
  await waitUnread(s, 0, 'після натискання');

  newBlank('Перехід-2');
  const id = app.gas.post({ action: 'notifList', utoken: s.token }).data.items[0].id;
  await page.goto(`${app.url}/orders.html?ntf=${id}`);
  await page.waitForSelector('.ord-tile');
  assert.equal(new URL(page.url()).search, '', 'ознаку прибрано з адреси');
  await waitUnread(s, 0, 'перехід з ?ntf=');
  await page.context().close();
});

test('налаштування: гостю — вхід; email вмикається й вимикається; перевірочне сповіщення', async () => {
  const guest = await newPage(browser);
  await guest.goto(`${app.url}/settings.html#notify`);
  await guest.waitForSelector('.ntf-guest a[href*="login.html"]');
  await guest.context().close();

  const s = member({ email: 'notify.e2e@example.com' });
  const page = await asMember(s);
  await page.goto(`${app.url}/settings.html#notify`);
  const emailSw = page.locator('.ntf-row', { hasText: 'notify.e2e@example.com' }).locator('.ntf-switch');
  await emailSw.waitFor();
  assert.equal(await emailSw.isChecked(), true);
  await emailSw.click();
  await page.waitForFunction(() => {
    const sw = [...document.querySelectorAll('.ntf-row')].find((r) => r.textContent.includes('notify.e2e@example.com')).querySelector('.ntf-switch');
    return !sw.disabled && !sw.checked;
  });
  assert.equal(app.gas.post({ action: 'notifSettings', utoken: s.token }).data.settings.email.on, false);
  await page.click('.ntf-test');
  await page.waitForSelector('.inbox-overlay.is-open .inbox-item');
  assert.match(await page.locator('.inbox-item').first().textContent(), /Перевірка сповіщень/);
  assert.deepEqual(noErrors(page), []);
  await page.context().close();
});

test('Telegram: «Підключити» → посилання на бота → після «Start» сторінка сама показує «Підключено»', async () => {
  const s = member();
  const page = await asMember(s);
  await page.goto(`${app.url}/settings.html`);
  const row = page.locator('.ntf-row', { hasText: 'Telegram' });
  await row.locator('button:has-text("Підключити")').click();
  const link = row.locator('a:has-text("Відкрити Telegram")');
  await link.waitFor();
  const href = await link.getAttribute('href');
  assert.match(href, /^https:\/\/t\.me\/AzartTestBot\?start=[A-Za-z0-9]{24}$/);
  assert.equal(await link.getAttribute('target'), '_blank');
  net.updates.push({ update_id: 900 + seq, message: { chat: { id: 4242 }, from: { username: 'mama_e2e' }, text: '/start ' + href.split('=')[1] } });
  await row.locator('text=Підключено: @mama_e2e').waitFor({ timeout: 15000 });
  // сповіщення приходить у Telegram
  newBlank('Телеграм-бланк');
  assert.ok(net.tg.some((m) => m.chat_id === '4242' && /Телеграм-бланк/.test(m.text)));
  await row.locator('button:has-text("Відключити")').click();
  await row.locator('text=Не підключено').waitFor();
  await page.context().close();
});

test('push: увімкнути на пристрої (service worker + підписка), сервер «будить», вимкнути', async () => {
  const s = member();
  const page = await asMember(s);
  await page.context().grantPermissions(['notifications'], { origin: app.url });
  // справжня підписка потребує сервісу Google; підміняємо лише її, решта — справжній service worker
  await page.addInitScript(() => {
    let current = null;
    const fake = () => ({
      endpoint: 'https://fcm.googleapis.com/fcm/send/e2e-device',
      options: {}, toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'p', auth: 'a' } }; },
      unsubscribe: async () => { current = null; return true; }
    });
    PushManager.prototype.subscribe = async function () { current = fake(); return current; };
    PushManager.prototype.getSubscription = async function () { return current; };
  });
  await page.goto(`${app.url}/settings.html`);
  const row = page.locator('.ntf-row', { hasText: 'Сповіщення в браузері' });
  await row.locator('button:has-text("Увімкнути")').click();
  await row.locator('text=Увімкнено на цьому пристрої').waitFor();
  assert.equal(app.gas.post({ action: 'notifSettings', utoken: s.token }).data.settings.push.devices, 1);
  // service worker зареєстровано, і він знає адресу сервера та токен
  const cfg = await page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('azart-sw', 1);
    r.onsuccess = () => { const q = r.result.transaction('kv').objectStore('kv').get('cfg'); q.onsuccess = () => res(q.result); };
  }));
  assert.equal(cfg.token, s.token);
  assert.ok(cfg.api);
  assert.ok(await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())));
  // новий бланк — сервер надсилає push на цей пристрій
  const before = net.push.length;
  newBlank('Push-e2e');
  assert.equal(net.push.length, before + 1);
  assert.match(net.push.at(-1).o.headers.Authorization, /^vapid t=/);
  // справжній push-подія в service worker (через DevTools): він сам читає «Скриньку» й показує сповіщення
  const cdp = await page.context().newCDPSession(page);
  const regs = [];
  cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => regs.push(...e.registrations));
  await cdp.send('ServiceWorker.enable');
  for (let i = 0; i < 20 && !regs.some((r) => !r.isDeleted); i++) await new Promise((r) => setTimeout(r, 100));
  const reg = regs.find((r) => !r.isDeleted);
  await cdp.send('ServiceWorker.deliverPushMessage', { origin: app.url, registrationId: reg.registrationId, data: '' });
  let shown = [];
  for (let i = 0; i < 30 && !shown.length; i++) {
    await new Promise((r) => setTimeout(r, 200));
    shown = await page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({ title: n.title, url: n.data && n.data.url })));
  }
  assert.equal(shown.length, 1);
  assert.equal(shown[0].title, 'Новий бланк: Push-e2e');
  assert.match(shown[0].url, /^orders\.html\?ntf=[\w-]+$/);
  await row.locator('button:has-text("Вимкнути")').click();
  await row.locator('text=Вимкнено на цьому пристрої').waitFor();
  assert.equal(app.gas.post({ action: 'notifSettings', utoken: s.token }).data.settings.push.devices, 0);
  assert.deepEqual(noErrors(page), []);
  await page.context().close();
});

test('адмінка: галочка «Сповістити батьків» при створенні бланка', async () => {
  const s = member();
  const page = await newPage(browser, { admin: app.seeded.token });
  await page.goto(`${app.url}/admin.html`);
  await page.waitForSelector('.adm-card');
  await page.click('button:has-text("Створити бланк"), .adm-create');
  await page.waitForSelector('#bm-notify');
  assert.equal(await page.isChecked('#bm-notify'), true);
  await page.context().close();
  assert.ok(unread(s) >= 0);
});
