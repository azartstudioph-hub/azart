// Адмінка → «Сповіщення» → «Для мене»: повідомлення адміністратору напередодні кінця прийому по групах.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startApp, launchBrowser, newPage } from './helpers.mjs';

const require = createRequire(import.meta.url);
const drive = require('../../dev/mock-drive.js');

const tg = { sent: [], updates: [] };
function fetchStub(url, o) {
  const resp = (status, obj) => ({ getResponseCode: () => status, getContentText: () => JSON.stringify(obj || {}) });
  if (url.includes('api.telegram.org')) {
    const body = o && o.payload ? JSON.parse(o.payload) : {};
    const method = url.split('/').pop();
    if (method === 'getMe') return resp(200, { ok: true, result: { username: 'AzartTestBot' } });
    if (method === 'getUpdates') return resp(200, { ok: true, result: tg.updates.filter((u) => u.update_id >= (body.offset || 0)) });
    if (method === 'sendMessage') { tg.sent.push(body); return resp(200, { ok: true }); }
  }
  return drive.ownerFetch(url, o);
}

let app, browser;
test.before(async () => {
  app = await startApp({ gasOptions: { fetch: fetchStub, driveNodes: drive.NODES } });
  app.gas.props.TELEGRAM_BOT_TOKEN = '123:TEST';
  // адреса адміністратора — власник скрипта (ADMIN_EMAILS тут не змінюємо: це скасувало б вхід)
  browser = await launchBrowser();
});
test.after(async () => { await browser.close(); await app.close(); });

test('«Для мене»: листи, підключення Telegram, перевірка, вимкнення', async () => {
  const page = await newPage(browser, { admin: app.seeded.token });
  await page.goto(`${app.url}/admin.html`);
  await page.click('.adm-link:has-text("Сповіщення")');
  await page.click('.anf-tabs .stg-tab:has-text("Для мене")');
  await page.waitForSelector('.aal .ntf-rows');
  assert.match(await page.locator('.aal .anf-note').textContent(), /окреме повідомлення для кожної групи/);
  const rows = page.locator('.aal .ntf-row');
  assert.match(await rows.nth(0).textContent(), /Напередодні кінця прийому — для кожної групи/);
  assert.ok(await rows.nth(0).locator('.ntf-switch').isChecked());
  assert.match(await rows.nth(1).textContent(), /Листом на \S+@\S+/);
  assert.match(await rows.nth(2).textContent(), /Не підключено/);

  // Telegram: «Підключити» → посилання на бота → «Start» у боті → підключено
  await rows.nth(2).locator('button:has-text("Підключити")').click();
  const open = page.locator('.aal a:has-text("Відкрити Telegram")');
  await open.waitFor();
  const href = await open.getAttribute('href');
  assert.match(href, /^https:\/\/t\.me\/AzartTestBot\?start=adm[A-Za-z0-9]+$/);
  tg.updates.push({ update_id: 1, message: { chat: { id: 4242 }, from: { username: 'photographer' }, text: '/start ' + href.split('start=')[1] } });
  await page.waitForSelector('.aal .ntf-status:has-text("Підключено: @photographer")', { timeout: 15000 });
  assert.match(tg.sent.at(-1).text, /сповіщення адміністратора AZART/);

  // лише Telegram, без листів
  await rows.nth(1).locator('.ntf-switch').uncheck();
  await page.waitForSelector('.aal .ntf-status:has-text("Листи вимкнено")');
  assert.equal(app.gas.props.ADMIN_ALERT_EMAIL, 'off');

  // перевірка
  await page.click('.aal-test');
  await page.waitForSelector('.toast:has-text("Перевірку надіслано: Telegram")');
  assert.match(tg.sent.at(-1).text, /Перевірка сповіщень адміністратора/);
  assert.equal(String(tg.sent.at(-1).chat_id), '4242');

  // вимкнути зовсім: канали стають неактивними
  await rows.nth(0).locator('.ntf-switch').uncheck();
  await page.waitForSelector('.aal .ntf-rows.is-off');
  assert.equal(app.gas.props.ADMIN_ALERT_DL, 'off');
  assert.deepEqual(page.errors, []);
});
