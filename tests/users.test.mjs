// Акаунти батьків: реєстрація, вхід «назавжди», Google, відновлення пароля, адміністратор.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGas, devCredential } = require('../dev/gas-emulator.js');
const { seed } = require('../dev/seed.js');

const DAY = 24 * 3600 * 1000;
const PROFILE = { name: 'Олена Коваленко', phone: '063 123 45 67', email: 'Olena@Example.com', kindergarten: 'Сад 1', groupName: '5' };

function gas() {
  const g = createGas({ props: { GOOGLE_CLIENT_ID: 'dev-client-id' } });
  g.run('setup');
  const call = (action, p = {}) => g.post({ action, ...p });
  const reg = (profile = {}, password = 'secret-pass-1') => call('userRegister', { profile: { ...PROFILE, ...profile }, password });
  const google = (email, extra) => call('userGoogle', { credential: devCredential(email, 'dev-client-id', extra) });
  return { g, call, reg, google };
}
const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r.error)); return r.data; };
const code = (r) => (r.ok ? 'OK' : r.error.code);
const values = (g, name) => { const sh = g.ss.getSheetByName(name); return sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues(); };

test('реєстрація: нормалізація, без пароля в таблиці, повторний телефон/пошта', () => {
  const { g, reg } = gas();
  const d = ok(reg());
  assert.ok(d.token.startsWith('u.'));
  assert.deepEqual(
    { name: d.user.name, phone: d.user.phone, email: d.user.email, complete: d.user.complete, hasPassword: d.user.hasPassword, google: d.user.google },
    { name: 'Олена Коваленко', phone: '+380631234567', email: 'olena@example.com', complete: true, hasPassword: true, google: false });
  assert.equal(d.created, true);
  const dump = JSON.stringify(values(g, 'Users'));
  assert.ok(!dump.includes('secret-pass-1'), 'пароль не зберігається відкритим текстом');
  assert.match(dump, /p1\$600\$/);
  assert.equal(code(reg({ email: 'other@example.com', phone: '+380 63 123-45-67' })), 'PHONE_TAKEN');
  assert.equal(code(reg({ phone: '0501112233', email: 'OLENA@example.com' })), 'EMAIL_TAKEN');
  ok(reg({ phone: '0501112233', email: '' }));   // пошта необов'язкова
});

test('реєстрація: перевірка полів і пароля', () => {
  const { reg } = gas();
  assert.equal(code(reg({ name: 'О' })), 'BAD_NAME');
  assert.equal(code(reg({ phone: '12345' })), 'BAD_PHONE');
  assert.equal(code(reg({ email: 'not-an-email' })), 'BAD_EMAIL');
  assert.equal(code(reg({ kindergarten: ' ' })), 'BAD_KINDERGARTEN');
  assert.equal(code(reg({ groupName: '' })), 'BAD_GROUP');
  // номер групи: Сад 1 — 1…13, Сад 7 — 1…16, інший — 1…20
  assert.equal(code(reg({ groupName: 'Сонечко' })), 'BAD_GROUP');
  assert.equal(code(reg({ groupName: '0' })), 'BAD_GROUP');
  assert.equal(code(reg({ groupName: '14' })), 'BAD_GROUP');
  assert.equal(code(reg({ kindergarten: 'Сад 7', groupName: '17' })), 'BAD_GROUP');
  assert.equal(code(reg({ kindergarten: 'Сад 12', groupName: '21' })), 'BAD_GROUP');
  assert.equal(code(reg({}, 'short')), 'WEAK_PASSWORD');
});

test('вхід за телефоном у будь-якому записі та за поштою; невірний пароль', () => {
  const { call, reg } = gas();
  ok(reg());
  for (const login of ['0631234567', '+380631234567', '063 123 45 67', '(063) 123-45-67', 'olena@example.com', ' OLENA@EXAMPLE.COM ']) {
    const d = ok(call('userLogin', { login, password: 'secret-pass-1' }));
    assert.equal(d.user.name, 'Олена Коваленко', login);
  }
  assert.equal(code(call('userLogin', { login: '0631234567', password: 'wrong-pass' })), 'BAD_LOGIN');
  assert.equal(code(call('userLogin', { login: '0999999999', password: 'secret-pass-1' })), 'BAD_LOGIN');
});

test('після 10 невдалих спроб для одного номера — пауза 15 хвилин', () => {
  const { g, call, reg } = gas();
  ok(reg());
  for (let i = 0; i < 10; i++) assert.equal(code(call('userLogin', { login: '0631234567', password: 'nope-' + i })), 'BAD_LOGIN');
  assert.equal(code(call('userLogin', { login: '0631234567', password: 'secret-pass-1' })), 'TOO_MANY');
  g.advance(16 * 60 * 1000);
  ok(call('userLogin', { login: '0631234567', password: 'secret-pass-1' }));
});

test('вхід «назавжди»: діє понад рік і сам подовжується, коли людина заходить', () => {
  const { g, call, reg } = gas();
  const d = ok(reg());
  assert.ok(d.expiresAt - Date.now() > 399 * DAY, 'токен на 400 днів');
  // свіжий токен не перевидається на кожен запит
  const r0 = call('userMe', { utoken: d.token });
  assert.equal(r0.urenew, undefined);
  // за 300 днів без заходів — ще діє, і сервер видає подовжений
  g.advance(300 * DAY);
  const r1 = call('userMe', { utoken: d.token });
  ok(r1);
  assert.ok(r1.urenew && r1.urenew.token, 'подовження');
  assert.ok(r1.urenew.expiresAt - g.clock.t > 399 * DAY);
  // подовження приходить і з будь-якою іншою дією сайту
  assert.ok(call('siteInfo', { utoken: d.token }).urenew);
  // ще через 200 днів старий токен прострочений, а подовжений — діє
  g.advance(200 * DAY);
  assert.equal(code(call('userMe', { utoken: d.token })), 'UNAUTHORIZED_USER');
  ok(call('userMe', { utoken: r1.urenew.token }));
});

test('підроблений або чужий токен не приймається', () => {
  const { call, reg } = gas();
  const d = ok(reg());
  const [p, payload, sig] = d.token.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), u: 'someone-else' })).toString('base64url');
  assert.equal(code(call('userMe', { utoken: [p, forged, sig].join('.') })), 'UNAUTHORIZED_USER');
  assert.equal(code(call('userMe', { utoken: 'garbage' })), 'UNAUTHORIZED_USER');
  assert.equal(code(call('userMe', {})), 'UNAUTHORIZED_USER');
});

test('зміна пароля і «Вийти на всіх пристроях» скасовують старі входи', () => {
  const { call, reg } = gas();
  const d = ok(reg());
  const phone2 = ok(call('userLogin', { login: '0631234567', password: 'secret-pass-1' })).token;
  assert.equal(code(call('userPassword', { utoken: d.token, current: 'bad-current', password: 'new-pass-123' })), 'BAD_PASSWORD');
  const np = ok(call('userPassword', { utoken: d.token, current: 'secret-pass-1', password: 'new-pass-123' }));
  assert.equal(code(call('userMe', { utoken: phone2 })), 'UNAUTHORIZED_USER', 'інший пристрій вийшов');
  ok(call('userMe', { utoken: np.token }));   // цей пристрій отримав новий вхід
  assert.equal(code(call('userLogin', { login: 'olena@example.com', password: 'secret-pass-1' })), 'BAD_LOGIN');
  const again = ok(call('userLogin', { login: 'olena@example.com', password: 'new-pass-123' })).token;
  ok(call('userLogoutAll', { utoken: again }));
  assert.equal(code(call('userMe', { utoken: again })), 'UNAUTHORIZED_USER');
  assert.equal(code(call('userMe', { utoken: np.token })), 'UNAUTHORIZED_USER');
});

test('профіль: часткова зміна, зайнятий телефон', () => {
  const { call, reg } = gas();
  const a = ok(reg());
  ok(reg({ phone: '0501112233', email: 'b@example.com' }));
  const u = ok(call('userUpdate', { utoken: a.token, profile: { groupName: ' 07 ' } })).user;
  assert.equal(u.groupName, '7');
  assert.equal(u.name, 'Олена Коваленко');
  assert.equal(code(call('userUpdate', { utoken: a.token, profile: { phone: '050 111 22 33' } })), 'PHONE_TAKEN');
  assert.equal(code(call('userUpdate', { utoken: a.token, profile: { name: '' } })), 'BAD_NAME');
});

test('Google: новий акаунт неповний, після заповнення — повний; повторний вхід — той самий', () => {
  const { call, google } = gas();
  const d = ok(google('mama@gmail.com', { name: 'Ірина Мельник', sub: 'g-111' }));
  assert.equal(d.created, true);
  assert.deepEqual({ email: d.user.email, google: d.user.google, complete: d.user.complete, hasPassword: d.user.hasPassword },
    { email: 'mama@gmail.com', google: true, complete: false, hasPassword: false });
  const u = ok(call('userUpdate', { utoken: d.token, profile: { phone: '0671234567', kindergarten: 'Сад 7', groupName: '16', email: '' } })).user;
  assert.equal(u.complete, true);
  assert.equal(u.email, 'mama@gmail.com', 'пошту Google не прибрати');
  const again = ok(google('mama@gmail.com', { sub: 'g-111' }));
  assert.equal(again.user.id, d.user.id);
  assert.equal(again.created, undefined);
  // пароль за телефоном ще не задано — підказка про Google
  assert.equal(code(call('userLogin', { login: '0671234567', password: 'whatever-1' })), 'USE_GOOGLE');
  // задати пароль без поточного
  const p = ok(call('userPassword', { utoken: again.token, password: 'my-own-pass' }));
  assert.equal(p.user.hasPassword, true);
  ok(call('userLogin', { login: '0671234567', password: 'my-own-pass' }));
});

test('Google з поштою, з якою вже зареєструвались, входить у той самий акаунт', () => {
  const { call, reg, google } = gas();
  const a = ok(reg({ email: 'mama@gmail.com' }));
  const d = ok(google('mama@gmail.com', { sub: 'g-222' }));
  assert.equal(d.user.id, a.user.id);
  assert.equal(d.user.google, true);
  // пошту при реєстрації ніхто не перевіряв, тож пароль міг задати не власник: він і старі входи скасовані
  assert.equal(d.user.hasPassword, false);
  assert.equal(code(call('userMe', { utoken: a.token })), 'UNAUTHORIZED_USER');
  ok(call('userMe', { utoken: d.token }));
});

test('Google: підтверджену пошту (кодом із листа) пароль не скидає', () => {
  const { g, call, reg, google } = gas();
  ok(reg({ email: 'mama@gmail.com' }));
  ok(call('userResetRequest', { email: 'mama@gmail.com' }));
  const c = /\b(\d{6})\b/.exec(g.mails.at(-1).body)[1];
  ok(call('userResetConfirm', { email: 'mama@gmail.com', code: c, password: 'verified-pass' }));
  const d = ok(google('mama@gmail.com', { sub: 'g-333' }));
  assert.equal(d.user.hasPassword, true);
  ok(call('userLogin', { login: 'mama@gmail.com', password: 'verified-pass' }));
});

test('Google: чужий Client ID і непідтверджена пошта не пускають', () => {
  const { call, google } = gas();
  assert.equal(code(call('userGoogle', { credential: devCredential('x@gmail.com', 'other-app') })), 'BAD_CREDENTIAL');
  assert.notEqual(code(google('x@gmail.com', { email_verified: 'false' })), 'OK');
});

test('відновлення пароля кодом із листа', () => {
  const { g, call, reg } = gas();
  const a = ok(reg());
  // невідома пошта — відповідь така сама, але листа немає
  assert.deepEqual(ok(call('userResetRequest', { email: 'nobody@example.com' })), { sent: true });
  assert.equal(g.mails.length, 0);
  assert.deepEqual(ok(call('userResetRequest', { email: 'OLENA@example.com' })), { sent: true });
  assert.equal(g.mails.length, 1);
  const mail = g.mails[0];
  assert.equal(mail.to, 'olena@example.com');
  const c = /\b(\d{6})\b/.exec(mail.body)[1];
  const wrong = c === '000000' ? '111111' : '000000';
  assert.equal(code(call('userResetConfirm', { email: 'olena@example.com', code: wrong, password: 'brand-new-1' })), 'BAD_CODE');
  const d = ok(call('userResetConfirm', { email: 'olena@example.com', code: c, password: 'brand-new-1' }));
  assert.equal(d.user.id, a.user.id);
  assert.equal(code(call('userMe', { utoken: a.token })), 'UNAUTHORIZED_USER', 'старі входи скасовано');
  ok(call('userLogin', { login: '0631234567', password: 'brand-new-1' }));
  // код одноразовий
  assert.equal(code(call('userResetConfirm', { email: 'olena@example.com', code: c, password: 'again-pass-1' })), 'BAD_CODE');
});

test('відновлення: 5 невірних кодів або 30 хвилин — код більше не діє', () => {
  const { g, call, reg } = gas();
  ok(reg());
  ok(call('userResetRequest', { email: 'olena@example.com' }));
  const c = /\b(\d{6})\b/.exec(g.mails.at(-1).body)[1];
  const wrong = c === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) call('userResetConfirm', { email: 'olena@example.com', code: wrong, password: 'brand-new-1' });
  assert.equal(code(call('userResetConfirm', { email: 'olena@example.com', code: c, password: 'brand-new-1' })), 'BAD_CODE');
  g.advance(61 * 60 * 1000);
  ok(call('userResetRequest', { email: 'olena@example.com' }));
  const c2 = /\b(\d{6})\b/.exec(g.mails.at(-1).body)[1];
  g.advance(31 * 60 * 1000);
  assert.equal(code(call('userResetConfirm', { email: 'olena@example.com', code: c2, password: 'brand-new-1' })), 'BAD_CODE');
});

test('адміністратор: список із пошуком і тимчасовий пароль', () => {
  const g = createGas({ props: { GOOGLE_CLIENT_ID: 'dev-client-id' } });
  const { token } = seed(g);
  const call = (action, p = {}) => g.post({ action, ...p });
  const a = ok(call('userRegister', { profile: PROFILE, password: 'secret-pass-1' }));
  ok(call('userRegister', { profile: { ...PROFILE, name: 'Петро Іваненко', phone: '0501112233', email: '' }, password: 'secret-pass-1' }));
  assert.equal(code(call('adminListUsers', {})), 'UNAUTHORIZED');
  assert.equal(code(call('adminListUsers', { utoken: a.token })), 'UNAUTHORIZED', 'батьки не адміністратори');
  const all = ok(call('adminListUsers', { token }));
  assert.equal(all.total, 2);
  assert.ok(all.users.every((u) => !('passHash' in u) && !('resetHash' in u)));
  assert.equal(ok(call('adminListUsers', { token, query: '050 111' })).users[0].name, 'Петро Іваненко');
  assert.equal(ok(call('adminListUsers', { token, query: 'олена' })).total, 1);
  const r = ok(call('adminResetUserPassword', { token, id: a.user.id }));
  assert.match(r.password, /^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/);
  assert.equal(code(call('userMe', { utoken: a.token })), 'UNAUTHORIZED_USER');
  ok(call('userLogin', { login: '0631234567', password: r.password }));
});

test('замовлення від залогіненого користувача запам\'ятовує його акаунт', () => {
  const g = createGas({ props: { GOOGLE_CLIENT_ID: 'dev-client-id' } });
  const { token, albums } = seed(g);
  const call = (action, p = {}) => g.post({ action, ...p });
  const a = ok(call('userRegister', { profile: PROFILE, password: 'secret-pass-1' }));
  const item = { photoNumber: '6040.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 1 };
  const mk = (extra) => ok(call('createOrder', { requestId: 'req' + Math.random().toString(36).slice(2, 14), order: { albumId: albums.a2.id, clientName: 'Олена Коваленко', phone: '0631234567', items: [item] }, ...extra }));
  const o1 = mk({ utoken: a.token });
  const o2 = mk({});
  const o3 = mk({ utoken: 'garbage' });   // зіпсований вхід не заважає замовити
  const sheet = values(g, 'Orders');
  const col = sheet[0].indexOf('userId'), idCol = sheet[0].indexOf('id');
  const uid = Object.fromEntries(sheet.slice(1).map((r) => [r[idCol], r[col]]));
  assert.equal(uid[o1.id || o1.orderId], a.user.id);
  assert.equal(uid[o2.id || o2.orderId], '');
  assert.equal(uid[o3.id || o3.orderId], '');
});

test('лист не надіслано (ліміт) — зрозуміла помилка; ім\'я в листі екрановане', () => {
  const g = createGas({ props: { GOOGLE_CLIENT_ID: 'dev-client-id' }, mailFails: true });
  g.run('setup');
  ok(g.post({ action: 'userRegister', profile: { ...PROFILE, name: '<b>Хакер</b>' }, password: 'secret-pass-1' }));
  assert.equal(code(g.post({ action: 'userResetRequest', email: 'olena@example.com' })), 'MAIL_FAILED');
  const g2 = createGas({ props: { GOOGLE_CLIENT_ID: 'dev-client-id' } });
  g2.run('setup');
  ok(g2.post({ action: 'userRegister', profile: { ...PROFILE, name: '<b>Хакер</b>' }, password: 'secret-pass-1' }));
  ok(g2.post({ action: 'userResetRequest', email: 'olena@example.com' }));
  assert.ok(!g2.mails[0].htmlBody.includes('<b>Хакер'), 'HTML у листі екрановано');
  assert.match(g2.mails[0].htmlBody, /&lt;b&gt;Хакер/);
});

test('selfTest перевіряє ключі акаунтів і листи', () => {
  const g = createGas({ props: { GOOGLE_CLIENT_ID: 'dev-client-id' } });
  g.run('setup');
  const out = g.run('selfTest');
  assert.match(out, /OK {3}Ключі акаунтів батьків/);
  assert.match(out, /OK {3}Листи \(відновлення пароля\): сьогодні можна ще 100/);
  assert.match(out, /OK {3}Аркуш Users/);
});
