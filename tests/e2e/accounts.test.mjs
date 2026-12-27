// Акаунти батьків у браузері: реєстрація з генератором пароля, вхід «назавжди», Google, кабінет, адмінка.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, launchBrowser, newPage } from './helpers.mjs';

let app, browser;
test.before(async () => { app = await startApp(); browser = await launchBrowser(); });
test.after(async () => { await browser.close(); await app.close(); });

const tok = () => app.seeded.token;
const noErrors = (page) => page.errors.filter((e) => !/401|403|UNAUTH/.test(e));

async function fillProfile(page, { name, phone, email, kg = 'Сад 7', group = '12' }) {
  if (name !== undefined) await page.fill('input[name=name]', name);
  if (phone !== undefined) await page.fill('input[name=tel]', phone);
  if (email !== undefined) await page.fill('input[name=email]', email);
  await page.selectOption('select[name=kindergarten]', kg);
  await page.selectOption('select[name=group]', group);
}

test('реєстрація з кнопкою «Згенерувати» → кабінет; вхід лишається після перезапуску; вихід і вхід за телефоном', async () => {
  const page = await newPage(browser);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(`${app.url}/index.html`);
  await page.click('.acct-btn');
  await page.waitForSelector('.acc-card');
  assert.match(page.url(), /login\.html\?next=index\.html/);
  await page.click('.acc-tab:has-text("Реєстрація")');
  await page.waitForSelector('select[name=group]');

  // номер групи — спадним списком: без садочка неактивний, Сад 1 — 1…13, Сад 7 — 1…16
  assert.equal(await page.locator('select[name=group]').isDisabled(), true);
  await page.selectOption('select[name=kindergarten]', 'Сад 1');
  assert.equal(await page.locator('select[name=group] option').count(), 14);
  await page.selectOption('select[name=group]', '13');
  await page.selectOption('select[name=kindergarten]', 'Сад 7');
  assert.equal(await page.locator('select[name=group] option').count(), 17);
  assert.equal(await page.inputValue('select[name=group]'), '13', 'обраний номер лишається, якщо він є в новому садочку');
  await page.selectOption('select[name=group]', '');
  assert.doesNotMatch(await page.locator('.acc-card').textContent(), /Лінь вигадувати/);

  // порожня форма — помилки на полях
  await page.click('form button[type=submit]');
  assert.ok(await page.locator('.field-error:not([hidden])').count() >= 4);

  await fillProfile(page, { name: 'Олена Коваленко', phone: '063 555 44 33', email: 'olena.e2e@example.com' });
  await page.click('.acc-gen');
  const pass = await page.inputValue('input[name=new-password]');
  assert.match(pass, /^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/);
  assert.equal(await page.getAttribute('input[name=new-password]', 'type'), 'text', 'згенерований пароль видно');
  await page.waitForSelector('.acc-gen-info:not([hidden])');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), pass, 'пароль скопійовано');

  await page.click('form button[type=submit]');
  await page.waitForURL(/index\.html/);
  await page.waitForSelector('.acct-name');
  assert.equal(await page.locator('.acct-name').first().textContent(), 'Олена');

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('azart_user')));
  assert.ok(saved.token.startsWith('u.'));
  assert.ok(saved.expiresAt - Date.now() > 399 * 24 * 3600e3, 'вхід на 400 днів');

  // новий запуск браузера з тим самим сховищем — вхід на місці
  await page.goto(`${app.url}/cabinet.html`);
  await page.waitForSelector('.acc-box');
  assert.match(await page.locator('h1').textContent(), /Вітаємо, Олена!/);
  assert.match(await page.locator('.acc-cab-grid .acc-box').first().textContent(), /063 555 44 33/);

  // вихід
  await page.click('button:has-text("Вийти"):not(.acc-danger)');
  await page.waitForURL(/index\.html/);
  await page.waitForSelector('.acct-btn');
  assert.match(await page.locator('.acct-btn').first().textContent(), /Увійти/);
  assert.equal(await page.evaluate(() => localStorage.getItem('azart_user')), null);

  // вхід за телефоном в іншому записі, з поверненням на потрібну сторінку
  await page.goto(`${app.url}/login.html?next=prices.html`);
  await page.fill('input[name=username]', '+38 (063) 555-44-33');
  await page.fill('input[name=password]', 'wrong-password');
  await page.click('form button[type=submit]');
  await page.waitForSelector('.acc-msg:not([hidden])');
  assert.match(await page.locator('.acc-msg').textContent(), /Невірний телефон, пошта або пароль/);
  await page.fill('input[name=password]', pass);
  await page.click('form button[type=submit]');
  await page.waitForURL(/prices\.html/);
  await page.waitForSelector('.acct-name');
  assert.deepEqual(noErrors(page), []);
  await page.context().close();
});

test('Google: новий акаунт — дозаповнити телефон, садочок, групу; далі кабінет', async () => {
  const page = await newPage(browser);
  await page.addInitScript(() => { localStorage.setItem('dev_google_email', 'mama.g@gmail.com'); localStorage.setItem('dev_google_name', 'Ірина Мельник'); });
  await page.goto(`${app.url}/login.html`);
  await page.waitForSelector('.dev-gsi-btn');
  await page.click('.dev-gsi-btn');
  await page.waitForSelector('text=Завершіть профіль');
  assert.equal(await page.inputValue('input[name=name]'), 'Ірина Мельник');
  assert.equal(await page.inputValue('input[name=email]'), 'mama.g@gmail.com');
  assert.equal(await page.locator('input[name=email]').isDisabled(), true);
  await fillProfile(page, { phone: '0671112233', kg: 'Сад 1', group: '13' });
  await page.click('form button[type=submit]');
  await page.waitForURL(/cabinet\.html/);
  await page.waitForSelector('.acc-box');
  assert.match(await page.locator('body').textContent(), /Вхід через Google підключено/);
  assert.match(await page.locator('body').textContent(), /Задати пароль/);
  assert.doesNotMatch(await page.locator('body').textContent(), /Вхід подовжується/);
  assert.deepEqual(noErrors(page), []);
  await page.context().close();
});

test('забули пароль: код із листа → новий пароль → кабінет', async () => {
  const page = await newPage(browser);
  const reg = app.gas.post({ action: 'userRegister', profile: { name: 'Тест Відновлення', phone: '0931112233', email: 'reset.e2e@example.com', kindergarten: 'Сад 1', groupName: '3' }, password: 'old-password-1' });
  assert.ok(reg.ok);
  await page.goto(`${app.url}/login.html#forgot`);
  await page.fill('input[type=email]', 'reset.e2e@example.com');
  await page.click('form button[type=submit]');
  await page.waitForSelector('text=Введіть код');
  const mail = app.gas.mails.filter((m) => m.to === 'reset.e2e@example.com').at(-1);
  const code = /\b(\d{6})\b/.exec(mail.body)[1];
  await page.fill('input[autocomplete=one-time-code]', code);
  await page.fill('input[name=new-password]', 'new-password-2');
  await page.click('form button[type=submit]');
  await page.waitForURL(/cabinet\.html/);
  await page.waitForSelector('.acc-box');
  assert.equal(app.gas.post({ action: 'userLogin', login: '0931112233', password: 'new-password-2' }).ok, true);
  assert.deepEqual(noErrors(page), []);
  await page.context().close();
});

test('бланк замовлення підставляє ім\'я й телефон з акаунта', async () => {
  const d = app.gas.post({ action: 'userRegister', profile: { name: 'Марія Шевченко', phone: '0661234567', email: '', kindergarten: 'Сад 1', groupName: '4' }, password: 'maria-pass-1' }).data;
  const page = await newPage(browser);
  await page.addInitScript((s) => localStorage.setItem('azart_user', JSON.stringify(s)), { token: d.token, expiresAt: d.expiresAt, user: d.user, checkedAt: Date.now() });
  const albumId = app.seeded.albums.a1.id;
  await page.goto(`${app.url}/form.html?album=${albumId}&group=DEMO_G1&groupName=${encodeURIComponent('Група 1')}`);
  await page.waitForSelector('#f-name, input[autocomplete=name]');
  const name = await page.locator('#f-name, input[autocomplete=name]').first().inputValue();
  const phone = await page.locator('input[type=tel]').first().inputValue();
  assert.equal(name, 'Марія Шевченко');
  assert.equal(phone, '066 123 45 67');
  await page.context().close();
});

test('адмінка: «Користувачі» — пошук і тимчасовий пароль', async () => {
  app.gas.post({ action: 'userRegister', profile: { name: 'Адмін Тест', phone: '0951234567', email: '', kindergarten: 'Сад 7', groupName: '15' }, password: 'admin-test-1' });
  const page = await newPage(browser, { admin: tok() });
  await page.goto(`${app.url}/admin.html`);
  await page.waitForSelector('.adm-card');
  await page.click('button.adm-link:has-text("Користувачі")');
  await page.waitForSelector('.usr-row');
  await page.fill('.usr-top input', '095 123');
  await page.waitForFunction(() => document.querySelectorAll('.usr-row').length === 1);
  assert.match(await page.locator('.usr-row').textContent(), /Адмін Тест.*095 123 45 67/s);
  await page.click('.usr-row button:has-text("Скинути пароль")');
  await page.click('.modal button.btn-primary:has-text("Скинути")');
  await page.waitForSelector('.usr-pass');
  const temp = (await page.locator('.usr-pass').textContent()).trim();
  assert.equal(app.gas.post({ action: 'userLogin', login: '0951234567', password: temp }).ok, true);
  assert.deepEqual(noErrors(page), []);
  await page.context().close();
});

test('вхід і кабінет: без помилок і горизонтальної прокрутки на телефоні, світла й темна теми', async () => {
  const d = app.gas.post({ action: 'userRegister', profile: { name: 'Мобільна Перевірка', phone: '0681234567', email: 'mob@example.com', kindergarten: 'Сад 7', groupName: '9' }, password: 'mobile-pass-1' }).data;
  for (const dark of [false, true]) {
    for (const [w, mobile] of [[1280, false], [375, true]]) {
      for (const [url, sel, session] of [['login.html#register', 'select[name=group]', null], ['cabinet.html', '.acc-box', d]]) {
        const page = await newPage(browser, { width: w, height: 800, mobile, dark });
        if (session) await page.addInitScript((s) => localStorage.setItem('azart_user', JSON.stringify(s)), { token: session.token, expiresAt: session.expiresAt, user: session.user, checkedAt: Date.now() });
        await page.goto(`${app.url}/${url}`);
        await page.waitForSelector(sel);
        await page.waitForTimeout(200);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(over <= 0, `${url} @${w}: overflow ${over}`);
        assert.deepEqual(noErrors(page), [], url);
        await page.context().close();
      }
    }
  }
});

test('кабінет без входу веде на сторінку входу', async () => {
  const page = await newPage(browser);
  await page.goto(`${app.url}/cabinet.html`);
  await page.waitForURL(/login\.html\?next=cabinet\.html/);
  await page.waitForSelector('.acc-card');
  await page.context().close();
});
