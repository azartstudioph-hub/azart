// Окремі дати прийому для груп: екран у бланку адмінки і що бачать батьки (бланки, групи, форма).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startApp, launchBrowser, newPage } from './helpers.mjs';

let app, browser;
test.before(async () => { app = await startApp(); browser = await launchBrowser(); });
test.after(async () => { await browser.close(); await app.close(); });

const DAY = 86400000;
const ymd = (ms) => new Date(ms + 2 * 3600 * 1000).toISOString().slice(0, 10);
const day = (n) => ymd(Date.now() + n * DAY);
const post = (action, p) => { const r = app.gas.post({ action, token: app.seeded.token, ...p }); assert.ok(r.ok, JSON.stringify(r)); return r.data; };
const albumBase = (title, deadline) => ({ title, kindergarten: 'Сад 7', types: ['Репортаж'], sizes: ['10x15'], formats: ['Друковані'], deadline, driveFolderId: 'DEMO_GROUPS', typeRanges: [], discountEnabled: false });
const MONTHS = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
const uk = (d) => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;

function parent(groupName) {
  const r = app.gas.post({ action: 'userRegister', profile: { name: 'Мама Групи ' + groupName, phone: '0663' + String(Math.floor(Math.random() * 1e6)).padStart(6, '0'), email: '', kindergarten: 'Сад 7', groupName }, password: 'pass-word-1' });
  assert.ok(r.ok, JSON.stringify(r));
  return r.data;
}
async function asParent(u) {
  const p = await newPage(browser);
  await p.addInitScript((s) => localStorage.setItem('azart_user', JSON.stringify(s)), { token: u.token, expiresAt: u.expiresAt, user: u.user, checkedAt: Date.now() });
  return p;
}

test('адмінка: «Окремі дати для груп» — групи з Drive, дата для 5 і 6, збереження', async () => {
  const a = post('saveAlbum', { album: albumBase('Свято груп ' + crypto.randomUUID().slice(0, 4), day(5)) }).album;
  const page = await newPage(browser, { admin: app.seeded.token });
  await page.goto(`${app.url}/admin.html`);
  const card = page.locator('.adm-card', { hasText: a.title });
  await card.locator('.adm-ib-edit').click();
  await page.waitForSelector('.bm-card');
  assert.match(await page.locator('.bm-gdl-btn').textContent(), /^Окремі дати для груп$/);
  await page.click('.bm-gdl-btn');
  await page.waitForSelector('.bm-gdl-item');
  assert.equal(await page.locator('.modal-title').textContent(), 'Дати прийому для окремих груп');
  assert.match(await page.locator('.bm-screen:not([hidden]) .bm-hint').first().textContent(), new RegExp(`до загальної дати бланка \\(${uk(day(5))}`));
  const names = await page.locator('.bm-gdl-name b').allTextContents();
  assert.deepEqual(names, ['Група 1', 'Група 2', 'Група 3', 'Група 4', 'Група 5', 'Група 6']);
  await page.locator('.bm-gdl-item', { hasText: 'Група 5' }).locator('input[type=date]').fill(day(15));
  await page.locator('.bm-gdl-item', { hasText: 'Група 6' }).locator('input[type=date]').fill(day(15));
  // група, якої немає в папці, — вручну
  await page.click('text=Додати групу вручну');
  await page.locator('.bm-gdl-item').last().locator('input[type=text]').fill('Група 9');
  await page.click('.bm-screen:not([hidden]) .bm-ranges-actions .btn-outline');      // «Зберегти» без дати
  assert.match(await page.locator('.bm-screen:not([hidden]) .field-error').textContent(), /Вкажіть дату для групи «Група 9»/);
  await page.locator('.bm-gdl-item').last().locator('.bm-gdl-clear').click();
  await page.click('.bm-screen:not([hidden]) .bm-ranges-actions .btn-outline');
  await page.waitForSelector('.bm-card');
  assert.match(await page.locator('.bm-gdl-btn').textContent(), /Окремі дати для груп: 2/);
  await page.click('.bm-bar .btn-primary');
  await page.waitForSelector('.modal', { state: 'detached' });
  const saved = post('getAlbum', { id: a.id }).album;
  assert.deepEqual(saved.groupDeadlines.map((g) => [g.group, g.deadline]), [['Група 5', day(15)], ['Група 6', day(15)]]);
  // у списку бланків адмінки — і загальна дата, і окрема
  assert.match(await card.locator('.adm-dls').textContent(), new RegExp(`Прийом до ${uk(day(5))}.*Групи 5, 6 — до ${uk(day(15))}`));

  // повторне відкриття — дати на місці
  await card.locator('.adm-ib-edit').click();
  await page.click('.bm-gdl-btn');
  await page.waitForSelector('.bm-gdl-item');
  assert.equal(await page.locator('.bm-gdl-item', { hasText: 'Група 5' }).locator('input[type=date]').inputValue(), day(15));
  assert.equal(await page.locator('.bm-gdl-item', { hasText: 'Група 1' }).locator('input[type=date]').inputValue(), '');
  assert.ok(await page.locator('#bm-gdl-notify').isChecked(), 'сповістити батьків — за замовчуванням');
  assert.deepEqual(page.errors, []);
});

test('батьки: дата своєї групи; загальна дата минула — група 5 ще приймає, група 1 — ні', async () => {
  const title = 'Пізні групи ' + crypto.randomUUID().slice(0, 4);
  const a = post('saveAlbum', { album: { ...albumBase(title, day(-1)), groupDeadlines: [{ group: 'Група 5', deadline: day(10) }, { group: 'Група 6', deadline: day(10) }] } }).album;
  assert.equal(a.open, true);

  // без входу: загальна дата + окремі дати груп
  const guest = await newPage(browser);
  await guest.goto(`${app.url}/blanks.html?sad=${encodeURIComponent('Сад 7')}`);
  const gcard = guest.locator('.bcard', { hasText: title });
  await gcard.waitFor();
  assert.match(await gcard.locator('.bcard-deadline > .bcard-dl-text > span').textContent(), new RegExp(`Прийом замовлень завершено ${uk(day(-1))}`));
  assert.match(await gcard.locator('.bcard-groups-dl li.is-open').textContent(), new RegExp(`^Групи 5, 6 — до ${uk(day(10))}`));
  assert.equal(await gcard.locator('.bcard-open').isDisabled(), false, 'бланк ще відкритий для груп 5–6');

  // мама з групи 5 бачить лише свою дату
  const p5 = await asParent(parent('5'));
  await p5.goto(`${app.url}/blanks.html?sad=${encodeURIComponent('Сад 7')}`);
  const c5 = p5.locator('.bcard', { hasText: title });
  await c5.waitFor();
  assert.match(await c5.locator('.bcard-dl-text > span').textContent(), new RegExp(`^Прийом замовлень до ${uk(day(10))}`));
  assert.equal(await c5.locator('.bcard-groups-dl').count(), 0);
  assert.equal(await c5.locator('.bdot.is-open').count(), 1);
  // і на сторінці «Замовлення» — серед відкритих
  await p5.goto(`${app.url}/orders.html`);
  const row = p5.locator('.ord-blank', { hasText: title });
  await row.waitFor();
  assert.match(await row.textContent(), new RegExp(`до ${uk(day(10))}`));

  // мама з групи 1 — прийом завершено
  const p1 = await asParent(parent('1'));
  await p1.goto(`${app.url}/blanks.html?sad=${encodeURIComponent('Сад 7')}`);
  const c1 = p1.locator('.bcard', { hasText: title });
  await c1.waitFor();
  assert.match(await c1.locator('.bcard-dl-text > span').textContent(), new RegExp(`^Прийом замовлень завершено ${uk(day(-1))}`));
  assert.equal(await c1.locator('.bdot.is-closed').count(), 1);

  // сторінка груп: група 1 закрита, група 5 — з датою
  await guest.goto(`${app.url}/groups.html?album=${a.id}&intent=create`);
  await guest.waitForSelector('.gcard');
  const g1 = guest.locator('.gcard', { hasText: 'Група 1' });
  const g5 = guest.locator('.gcard', { hasText: 'Група 5' });
  assert.equal(await g1.locator('.gcard-open').isDisabled(), true);
  assert.equal(await g1.locator('.gcard-open').textContent(), 'Прийом завершено');
  assert.match(await g5.locator('.gcard-dl').textContent(), new RegExp(`Прийом замовлень до ${uk(day(10))}`));

  // форма групи 5 — відкрита з датою групи; групи 1 — закрита
  await g5.locator('.gcard-open').click();
  await guest.waitForSelector('.fchip');
  assert.match(await guest.locator('.fchip:has(.ico)').last().textContent(), new RegExp(`до ${uk(day(10))}`));
  assert.equal(await guest.locator('.fsubmit').isDisabled(), false);
  await guest.goto(`${app.url}/form.html?album=${a.id}&group=DEMO_G1&groupName=${encodeURIComponent('Група 1')}`);
  // прийом завершено — одразу вгорі, а не лише біля неактивної кнопки; у галерею не пускаємо
  await guest.waitForSelector('.fclosed');
  assert.match(await guest.locator('.fclosed').textContent(), /Прийом замовлень завершено/);
  assert.match(await guest.locator('.fchip.is-closed').textContent(), /завершено/);
  assert.equal(await guest.locator('.fsubmit').isDisabled(), true);
  assert.equal(await guest.locator('button:has-text("Перейти до перегляду фотографій")').isVisible(), false);
  await guest.goto(`${app.url}/gallery.html?album=${a.id}&group=DEMO_G1&groupName=${encodeURIComponent('Група 1')}`);
  await guest.waitForSelector('.state h2:has-text("Прийом замовлень завершено")');
  assert.deepEqual([...guest.errors, ...p5.errors, ...p1.errors], []);
});
