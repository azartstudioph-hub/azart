// «Замовлення» за профілем: гість → вхід/реєстрація; батьки — без вибору садочка й групи; адміністратор — як раніше.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, launchBrowser, newPage } from './helpers.mjs';

let app, browser;
test.before(async () => { app = await startApp(); browser = await launchBrowser(); });
test.after(async () => { await browser.close(); await app.close(); });

const noErrors = (page) => page.errors.filter((e) => !/401|403|UNAUTH/.test(e));
let seq = 0;
function member(kg = 'Сад 7', group = '2', extra = {}) {
  seq++;
  const d = app.gas.post({ action: 'userRegister', profile: { name: 'Батько Тестовий' + seq, phone: '06700000' + String(10 + seq), email: '', kindergarten: kg, groupName: group, ...extra }, password: 'member-pass-1' }).data;
  return { token: d.token, expiresAt: d.expiresAt, user: d.user, checkedAt: Date.now() };
}
async function asMember(session, opts = {}) {
  const page = await newPage(browser, opts);
  await page.addInitScript((s) => localStorage.setItem('azart_user', JSON.stringify(s)), session);
  return page;
}

test('гість: на «Замовленнях» — пропозиція зареєструватися; після реєстрації — назад, уже з садочком і групою', async () => {
  const page = await newPage(browser);
  await page.goto(`${app.url}/orders.html`);
  await page.waitForSelector('.ord-promo');
  // можна й без реєстрації: окремий блок із садочками
  assert.equal(await page.locator('.ord-guest .ocard-row').count(), 2, 'без входу — «Продовжити без реєстрації»');
  assert.match(await page.locator('.ord-guest .ocard-row').first().getAttribute('href'), /^blanks\.html\?sad=/);
  await page.click('.ord-promo a:has-text("Зареєструватися")');
  await page.waitForSelector('select[name=group]');
  assert.match(page.url(), /login\.html\?next=orders\.html#register/);
  await page.fill('input[name=name]', 'Ірина Нова');
  await page.fill('input[name=tel]', '0991230000');
  await page.selectOption('select[name=kindergarten]', 'Сад 7');
  await page.selectOption('select[name=group]', '1');
  await page.click('.acc-gen');
  await page.click('form button[type=submit]');
  await page.waitForURL(/orders\.html/);
  await page.waitForSelector('.ord-tile');
  assert.match(await page.locator('.ord-who').textContent(), /Садочок 7 · група 1/);
  assert.deepEqual(noErrors(page), []);
  await page.context().close();
});

test('батьки: «Замовити» відкриває бланк своєї групи з ім\'ям і телефоном; без вибору садочка й групи', async () => {
  const s = member('Сад 7', '2');
  const page = await asMember(s);
  await page.goto(`${app.url}/orders.html`);
  await page.waitForSelector('.ord-blank');
  const titles = await page.locator('.ord-blank b').allTextContents();
  assert.ok(titles.length >= 1, 'відкриті бланки свого садочка');
  // плитка «Оформити замовлення» — бланки свого садочка, «Відкрити» — одразу форма своєї групи
  await page.click('.ord-tile.is-primary');
  await page.waitForURL(/blanks\.html/);
  const bu = new URL(page.url());
  assert.deepEqual([bu.searchParams.get('sad'), bu.searchParams.get('intent')], ['Сад 7', 'create']);
  const a1 = app.seeded.albums.a1;
  await page.locator('.bcard', { hasText: a1.title }).locator('.bcard-open').click();
  await page.waitForURL(/form\.html/);
  const url = new URL(page.url());
  assert.equal(url.searchParams.get('group'), 'DEMO_G2');
  assert.equal(url.searchParams.get('groupName'), 'Група 2');
  await page.waitForSelector('#customerName');
  assert.equal(await page.inputValue('#customerName'), s.user.name);
  assert.equal(await page.inputValue('#customerPhone'), s.user.phone.replace(/^\+38(\d{3})(\d{3})(\d{2})(\d{2})$/, '$1 $2 $3 $4'));
  // поля можна змінити власноруч
  await page.fill('#customerName', 'Інше Ім\'я');
  assert.equal(await page.inputValue('#customerName'), 'Інше Ім\'я');
  // «Переглянути замовлення» → одразу замовлення своєї групи
  await page.goto(`${app.url}/orders.html`);
  await page.click('.ord-tile:not(.is-primary)');
  await page.waitForURL(/blanks\.html/);
  await page.locator('.bcard', { hasText: a1.title }).locator('.bcard-open').click();
  await page.waitForURL(/album-orders\.html/);
  assert.equal(new URL(page.url()).searchParams.get('group'), 'DEMO_G2');
  assert.deepEqual(noErrors(page), []);
  await page.context().close();
});

test('батьки: групи немає в бланку — показується вибір групи', async () => {
  const page = await asMember(member('Сад 7', '13'));
  await page.goto(`${app.url}/blanks.html?intent=create`);
  await page.locator('.bcard', { hasText: app.seeded.albums.a1.title }).locator('.bcard-open').click();
  await page.waitForURL(/groups\.html/);
  await page.context().close();
});

test('адміністратор: садочки й вибір групи, як раніше (навіть якщо увійшов і як батьки)', async () => {
  const page = await asMember(member('Сад 7', '2'), { admin: app.seeded.token });
  await page.goto(`${app.url}/orders.html`);
  await page.waitForSelector('.ocard-row');
  assert.equal(await page.locator('.ocard-row').count(), 4);
  await page.click('.ocard.is-primary .ocard-row:has-text("Сад 7")');
  await page.waitForURL(/blanks\.html/);
  await page.locator('.bcard', { hasText: app.seeded.albums.a1.title }).locator('.bcard-open').click();
  await page.waitForURL(/groups\.html/);
  await page.context().close();
});

test('неповний профіль (Google без садочка) — пропозиція заповнити профіль', async () => {
  const d = app.gas.post({ action: 'userGoogle', credential: 'dev.' + Buffer.from(JSON.stringify({ email: 'nokg@gmail.com', aud: 'dev-client-id', email_verified: 'true', iss: 'accounts.google.com', sub: 'g-nokg' })).toString('base64url') });
  assert.ok(d.ok, JSON.stringify(d.error));
  const page = await asMember({ token: d.data.token, expiresAt: d.data.expiresAt, user: d.data.user, checkedAt: Date.now() });
  await page.goto(`${app.url}/orders.html`);
  await page.waitForSelector('.ord-promo a[href="cabinet.html"]');
  await page.context().close();
});

test('шапка: «Налаштування» — тема й мова', async () => {
  const page = await newPage(browser);
  await page.goto(`${app.url}/index.html`);
  await page.click('.hdr-settings');
  await page.waitForURL(/settings\.html/);
  await page.waitForSelector('.stg-card');
  assert.equal(await page.locator('.hdr-settings').getAttribute('class'), 'theme-btn hdr-settings is-active');
  await page.click('.stg-opt:has-text("Темна")');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.equal(await page.locator('.site-header .lang, .site-header .theme-btn:not(.hdr-settings):not(.hdr-bell)').count(), 0, 'тема й мова — лише в налаштуваннях');
  await page.reload();
  await page.waitForSelector('.stg-opt.is-active');
  assert.match(await page.locator('.stg-opt.is-active').first().textContent(), /Темна/);
  // вибір мови перезавантажує сторінку (тестова сторінка щоразу повертає українську, тож перевіряємо саме перезавантаження)
  await Promise.all([page.waitForNavigation(), page.click('.stg-opt:has-text("English")')]);
  assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation')[0].type), 'reload');
  assert.deepEqual(noErrors(page), []);
  await page.context().close();
  const en = await newPage(browser, { lang: 'en' });
  await en.goto(`${app.url}/settings.html`);
  await en.waitForSelector('.stg-card');
  assert.equal(await en.locator('h1').textContent(), 'Settings');
  assert.match(await en.locator('.stg-opt.is-active').last().textContent(), /English/);
  await en.context().close();
});
