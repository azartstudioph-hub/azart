// Форма замовлення: введене й вибрані фото не губляться (перезавантаження, закриття браузера),
// замовлення не створюється до натискання кнопки й не дублюється після перезавантаження чи обриву зв'язку.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, launchBrowser, newPage } from './helpers.mjs';

let app, browser;
test.before(async () => { app = await startApp(); browser = await launchBrowser(); });
test.after(async () => { await browser.close(); await app.close(); });

const a1 = () => app.seeded.albums.a1.id;
const q = () => `album=${a1()}&group=DEMO_G1&groupName=${encodeURIComponent('Група 1')}`;
const count = (name) => app.gas.post({ action: 'listOrdersFull', token: app.seeded.token, albumId: a1() }).data.orders.filter((o) => o.clientName === name).length;

/** Вибрати n фото в галереї й повернутися у форму. */
async function pickPhotos(page, n) {
  await page.goto(`${app.url}/gallery.html?${q()}`);
  await page.waitForSelector('.gtile');
  for (let i = 0; i < n; i++) await page.locator('.gsel-btn:not(.is-on)').first().click();
  await page.click('#confirm');
  await page.waitForSelector('.rrow, .rempty-pick');
}
/** Заповнити розмір і формат у рядках (те, що доступне). */
async function fillRows(page) {
  const rows = page.locator('.rrow');
  for (let r = 0; r < await rows.count(); r++) {
    for (const f of ['size', 'format']) {
      const sel = rows.nth(r).locator(`select[data-field="${f}"]`);
      if (await sel.count() && await sel.isEnabled() && !(await sel.inputValue())) await sel.selectOption({ index: 1 });
    }
  }
}
async function fillCustomer(page, name) {
  await page.fill('#customerName', name);
  await page.fill('#customerPhone', '050 123 45 67');
  await page.fill('#orderComment', 'матовий папір');
}
/** createOrder доходить до сервера й виконується, а відповідь до сторінки не повертається. */
async function loseReply(page, how = 'hang') {
  let n = 0;
  await page.route('**/exec**', async (r) => {
    if (!(r.request().postData() || '').includes('"createOrder"')) return r.continue();
    if (n++) return how === 'abort' ? r.abort('internetdisconnected') : r.continue();   // зв'язку так і немає
    await r.fetch();
    if (how === 'abort') return r.abort('connectionreset');
    await new Promise(() => {});
  });
}
/** «Минув час»: зсуваємо час останнього збереження чернетки (з іншої сторінки сайту, не з форми). */
async function ageDraft(ctx, ms) {
  const p = await ctx.newPage();
  await p.goto(`${app.url}/index.html`);
  await p.evaluate((ms) => {
    for (const k of Object.keys(localStorage)) if (k.startsWith('photoSelection_')) {
      const d = JSON.parse(localStorage.getItem(k)); d.timestamp -= ms; localStorage.setItem(k, JSON.stringify(d));
    }
  }, ms);
  await p.close();
}

test('перезавантаження одразу після введення: дані клієнта, рядки й вибрані фото на місці', async () => {
  const page = await newPage(browser);
  await page.goto(`${app.url}/gallery.html?${q()}`);
  await page.waitForSelector('.gtile');
  await page.locator('.gsel-btn').nth(0).click();
  await page.locator('.gsel-btn').nth(1).click();
  await page.reload();                                         // одразу, без паузи
  await page.waitForSelector('.gtile');
  assert.equal(await page.locator('#n').textContent(), '2', 'вибір у галереї зберігся');
  await page.click('#confirm');
  await page.waitForSelector('.rrow, .rempty-pick');
  await fillRows(page);
  await page.locator('.rrow').first().locator('select[data-field="count"]').selectOption('3');
  await fillCustomer(page, 'Чернетка Ціла');
  await page.reload();                                         // одразу після останнього символу
  await page.waitForSelector('.rrow, .rempty-pick');
  assert.equal(await page.inputValue('#customerName'), 'Чернетка Ціла');
  assert.equal(await page.inputValue('#customerPhone'), '050 123 45 67');
  assert.equal(await page.inputValue('#orderComment'), 'матовий папір');
  assert.equal(await page.locator('.rrow').count(), 2);
  assert.equal(await page.locator('.rrow').first().locator('select[data-field="count"]').inputValue(), '3');
  assert.equal(count('Чернетка Ціла'), 0, 'до натискання кнопки нічого не створено');
  assert.deepEqual(page.errors, []);
});

test('раптово закрили браузер і повернулися за кілька годин — усе на місці; за тиждень — чернетка зникає', async () => {
  const page = await newPage(browser);
  await pickPhotos(page, 1);
  await fillCustomer(page, 'Повернулась Пізніше');
  const ctx = page.context();
  await page.close({ runBeforeUnload: false });               // без жодних подій закриття сторінки
  await ageDraft(ctx, 5 * 3600 * 1000);                        // минуло 5 годин
  const p2 = await ctx.newPage();
  await p2.goto(`${app.url}/form.html?${q()}`);
  await p2.waitForSelector('.rrow, .rempty-pick');
  assert.equal(await p2.inputValue('#customerName'), 'Повернулась Пізніше');
  assert.match(await p2.locator('.rrow-name').first().textContent(), /\.JPG/i);
  await p2.close();
  await ageDraft(ctx, 8 * 24 * 3600 * 1000);                   // минуло 8 днів — чернетка прострочена
  const p3 = await ctx.newPage();
  await p3.goto(`${app.url}/form.html?${q()}`);
  await p3.waitForSelector('.rrow, .rempty-pick');
  assert.equal(await p3.inputValue('#customerName'), '');
});

test('Enter у полях не оформлює замовлення', async () => {
  const page = await newPage(browser);
  await pickPhotos(page, 1);
  await fillRows(page);
  await fillCustomer(page, 'Ентер Тест');
  await page.press('#customerName', 'Enter');
  await page.press('#customerPhone', 'Enter');
  await page.waitForTimeout(600);
  assert.equal(await page.locator('.osuccess').count(), 0);
  assert.equal(count('Ентер Тест'), 0);
});

test('перезавантаження під час відправки: друге замовлення не створюється, показуємо вже оформлене', async () => {
  const page = await newPage(browser);
  await pickPhotos(page, 1);
  await fillRows(page);
  await fillCustomer(page, 'Без Дубля');
  await loseReply(page);
  await page.click('.fsubmit');
  await page.waitForFunction(() => document.querySelector('.fsubmit .spin'));
  await page.waitForTimeout(500);
  assert.equal(count('Без Дубля'), 1, 'сервер уже створив замовлення');
  await page.reload();                                         // відповідь так і не дійшла
  await page.waitForSelector('.osuccess');
  assert.match(await page.locator('.toast').first().textContent(), /вже було оформлено раніше/);
  assert.equal(count('Без Дубля'), 1);
  // посилання «Переглянути замовлення» веде саме на нього
  const href = await page.locator('.osuccess a.btn-primary, .osuccess .paychoice').first().evaluate((el) => el.getAttribute('href') || '');
  if (href) assert.match(href, /order\.html\?id=/);

  // знову на форму (наприклад, «Назад»): форма порожня, а зверху — нагадування з посиланням
  await page.goto(`${app.url}/form.html?${q()}`);
  await page.waitForSelector('.rrow, .rempty-pick');
  assert.equal(await page.inputValue('#customerName'), '');
  const note = page.locator('.frecent');
  assert.match(await note.textContent(), /Ви вже оформили замовлення в цій групі сьогодні о \d\d:\d\d/);
  assert.match(await note.textContent(), /Без Дубля/);
  assert.match(await note.locator('a').getAttribute('href'), /order\.html\?id=.+&key=/);
  assert.deepEqual(page.errors.filter((e) => !/Failed to fetch|NetworkError|net::/.test(e)), []);
});

test('обрив зв’язку під час відправки, потім зміни й повторне натискання — без другого замовлення', async () => {
  const page = await newPage(browser);
  await pickPhotos(page, 1);
  await fillRows(page);
  await fillCustomer(page, 'Обрив Звʼязку');
  await loseReply(page, 'abort');
  await page.click('.fsubmit');
  await page.waitForSelector('.toast-error', { timeout: 20000 });
  assert.equal(count('Обрив Звʼязку'), 1);
  await page.unroute('**/exec**');                             // зв'язок повернувся
  await page.fill('#orderComment', 'глянцевий');               // щось поправили
  await page.click('.fsubmit');
  await page.waitForSelector('.osuccess');
  await page.waitForSelector('.toast:has-text("вже було оформлено раніше")');
  assert.equal(count('Обрив Звʼязку'), 1);
});

test('звичайне оформлення: після успіху перезавантаження не повертає форму й не відправляє вдруге', async () => {
  const page = await newPage(browser);
  await pickPhotos(page, 1);
  await fillRows(page);
  await fillCustomer(page, 'Звичайне Оформлення');
  await page.click('.fsubmit');
  await page.waitForSelector('.osuccess');
  assert.equal(count('Звичайне Оформлення'), 1);
  await page.reload();
  await page.waitForSelector('.rrow, .rempty-pick');
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.osuccess').count(), 0);
  assert.equal(await page.inputValue('#customerName'), '');
  assert.equal(count('Звичайне Оформлення'), 1);
  assert.deepEqual(page.errors, []);
});
