import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, launchBrowser, newPage } from './helpers.mjs';

let app, browser;
test.before(async () => { app = await startApp(); browser = await launchBrowser(); });
test.after(async () => { await browser.close(); await app.close(); });

test('сортувальник: із токеном підключається автоматично, показує бланки й групи', async () => {
  const page = await newPage(browser, { admin: app.seeded.token });
  const a1 = app.seeded.albums.a1.id;
  await page.goto(`${app.url}/sorter/index.html?albumId=${a1}`);
  await page.waitForFunction(() => document.querySelectorAll('#album option').length >= 3);
  assert.equal(await page.locator('#loginRow').isHidden(), true);
  assert.equal(await page.inputValue('#album'), a1, 'бланк вибрано з параметра albumId');
  await page.click('#loadOrders');
  await page.waitForSelector('#groups .g');
  assert.ok((await page.locator('#groups .g').count()) >= 2, 'групи з замовленнями');
  assert.match(await page.locator('#m2').textContent(), /Замовників: \d+/);
  assert.deepEqual(page.errors, []);
});

test('сортувальник: без входу просить увійти через Google; чужий акаунт — відмова; ваш — підключає', async () => {
  const page = await newPage(browser);
  await page.goto(`${app.url}/sorter/index.html`);
  await page.waitForSelector('#loginRow:not([hidden]) .dev-gsi-btn');
  assert.equal(await page.locator('#pw').count(), 0, 'пароля більше немає');
  assert.match(await page.locator('#m1').textContent(), /Увійдіть акаунтом Google/);

  await page.evaluate(() => localStorage.setItem('dev_google_email', 'stranger@example.com'));
  await page.click('.dev-gsi-btn');
  await page.waitForSelector('.gsi-msg:not([hidden])');
  assert.equal(await page.locator('#album option').count(), 0);

  await page.evaluate(() => localStorage.setItem('dev_google_email', 'azartstudioph@gmail.com'));
  await page.click('.dev-gsi-btn');
  await page.waitForFunction(() => document.querySelectorAll('#album option').length >= 3);
  assert.equal(await page.locator('#loginRow').isHidden(), true);
  assert.deepEqual(page.errors.filter((e) => !/401|403|UNAUTHORIZED|FORBIDDEN/.test(e)), []);
});
