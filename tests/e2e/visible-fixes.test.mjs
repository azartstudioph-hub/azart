// Видимі помилки: «Сповіщення» без вічного завантаження, форма на вузькому телефоні, сторінка «Ціни»,
// англійська мова (завантажується лише вона), підтвердження небезпечних дій.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, launchBrowser, newPage } from './helpers.mjs';

let app, browser;
test.before(async () => { app = await startApp(); browser = await launchBrowser(); });
test.after(async () => { await browser.close(); await app.close(); });

let seq = 0;
function member() {
  seq++;
  const d = app.gas.post({ action: 'userRegister', profile: { name: 'Нова Мама' + seq, phone: '09311100' + String(10 + seq), email: '', kindergarten: 'Сад 7', groupName: '1' }, password: 'member-pass-1' }).data;
  return { token: d.token, expiresAt: d.expiresAt, user: d.user, checkedAt: Date.now() };
}

test('«Сповіщення» без жодного сповіщення: замість вічного завантаження — «Поки що порожньо»', async () => {
  const s = member();
  const page = await newPage(browser);
  await page.addInitScript((x) => localStorage.setItem('azart_user', JSON.stringify(x)), s);
  await page.goto(`${app.url}/index.html`);
  await page.click('.hdr-bell');
  await page.waitForSelector('.inbox-empty b', { timeout: 10000 });
  assert.equal(await page.locator('.inbox-list .spin').count(), 0);
  assert.deepEqual(page.errors.filter((e) => !/401|403/.test(e)), []);
});

test('форма на телефоні 360 px: без прокрутки вбік і без вкладеної прокрутки списку фото', async () => {
  const a1 = app.seeded.albums.a1.id;
  const page = await newPage(browser, { width: 360, height: 740, mobile: true });
  await page.goto(`${app.url}/form.html?album=${a1}&group=DEMO_G1&groupName=${encodeURIComponent('Група 1')}`);
  await page.waitForSelector('.rrows');
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(over <= 0, 'переповнення ' + over);
  const scroll = await page.evaluate(() => getComputedStyle(document.querySelector('.rscroll')).overflowY);
  assert.equal(scroll, 'visible', 'список фото гортається разом зі сторінкою');
  // поля на сенсорному екрані — 16 px (інакше Safari збільшує сторінку при тапі)
  const fs = await page.evaluate(() => getComputedStyle(document.querySelector('#customerName')).fontSize);
  assert.equal(fs, '16px');
});

test('«Ціни»: заголовок одразу в розмітці; на телефоні — підказка гортати й закріплена колонка; повна фотосесія', async () => {
  const raw = await (await fetch(`${app.url}/prices.html`)).text();
  assert.match(raw, /<h1[^>]*>Ціни<\/h1>/, 'пошуковики бачать заголовок без JS');
  const page = await newPage(browser, { width: 360, height: 740, mobile: true });
  await page.goto(`${app.url}/prices.html`);
  await page.waitForSelector('.ptable');
  assert.equal(await page.locator('h1').count(), 1, 'заголовок не дублюється');
  assert.ok(await page.locator('.ptable-hint').isVisible());
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.ptable .ptype')).position), 'sticky');
  assert.match(await page.locator('body').innerText(), /Портретна фотосесія повністю — 1000 грн/);
  assert.match(await page.locator('.ptable tbody').innerText(), /Репортаж\t/, '«Репортаж», як у формі');
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(over <= 0, 'переповнення ' + over);
});

test('англійська: словник підвантажується лише для англійської, сторінки без сирих ключів', async () => {
  const uk = await newPage(browser);
  const ukReq = [];
  uk.on('request', (r) => ukReq.push(r.url()));
  await uk.goto(`${app.url}/prices.html`);
  await uk.waitForSelector('.ptable');
  assert.ok(!ukReq.some((u) => /lang\/en\.js/.test(u)), 'українською англійський словник не завантажується');

  const en = await newPage(browser, { lang: 'en' });
  await en.goto(`${app.url}/prices.html`);
  await en.waitForSelector('.ptable');
  const txt = await en.locator('body').innerText();
  assert.match(txt, /Prices/);
  assert.ok(!/\bprices\.[a-z]/i.test(txt), txt.slice(0, 200));
  assert.deepEqual(en.errors, []);
});

test('ціни в адмінці: порожнє поле не стає 0 грн, нульову ціну перепитують; Esc із незбереженими змінами питає', async () => {
  const page = await newPage(browser, { admin: app.seeded.token });
  await page.goto(`${app.url}/admin.html`);
  await page.waitForSelector('.adm-card');
  await page.click('.adm-top-btn >> nth=0');
  await page.waitForSelector('#pe-background10X15Print');
  const before = app.gas.post({ action: 'getPrices' }).data.prices;
  await page.fill('#pe-background10X15Print', '');
  await page.fill('#pe-reportage10X15Print', '0');
  assert.ok(await page.locator('#pe-background10X15Print.is-invalid').count());
  await page.keyboard.press('Escape');
  await page.waitForSelector('.modal-title:has-text("Є незбережені зміни")');
  await page.click('.modal .btn-ghost:has-text("Повернутися до змін")');
  await page.click('.pe-save');
  await page.waitForSelector('.modal-title:has-text("Нульові ціни")');
  await page.waitForFunction(() => document.activeElement && document.activeElement.textContent === 'Скасувати', null, { timeout: 3000 });
  await page.click('.modal .btn-ghost:has-text("Скасувати")');
  assert.equal(app.gas.post({ action: 'getPrices' }).data.prices.reportage10X15Print, before.reportage10X15Print, 'нічого не збережено');
  await page.click('.pe-save');
  await page.click('.modal .btn-danger:has-text("зберегти з 0 грн")');
  await page.waitForSelector('.pe-msg.is-error');
  assert.match(await page.locator('.pe-msg').textContent(), /Порожніх полів: 1/);
  await page.fill('#pe-background10X15Print', String(before.background10X15Print));
  await page.click('.pe-save');
  await page.click('.modal .btn-danger:has-text("зберегти з 0 грн")');
  await page.waitForSelector('.pe-msg:has-text("Ціни збережено")');
  const after = app.gas.post({ action: 'getPrices' }).data.prices;
  assert.equal(after.background10X15Print, before.background10X15Print);
  assert.equal(after.reportage10X15Print, 0);
  // повертаємо як було
  app.gas.post({ action: 'savePrices', token: app.seeded.token, prices: { reportage10X15Print: before.reportage10X15Print } });
});
