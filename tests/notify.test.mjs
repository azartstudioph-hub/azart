// Сповіщення: «Скринька», новий бланк, нагадування, Telegram, push (VAPID), email.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGas } = require('../dev/gas-emulator.js');
const { seed } = require('../dev/seed.js');

const DAY = 24 * 3600 * 1000;
const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r.error)); return r.data; };
const code = (r) => (r.ok ? 'OK' : r.error.code);
const ymd = (ms) => new Date(ms + 2 * 3600 * 1000).toISOString().slice(0, 10);   // Київ (UTC+2 взимку)

/** Підставний Telegram і push-сервіси: записують усі запити. */
function fakeNet() {
  const net = { calls: [], updates: [], tgStatus: 200, pushStatus: 201 };
  net.fetch = (url, o) => {
    const body = o && o.payload ? (() => { try { return JSON.parse(o.payload); } catch (e) { return o.payload; } })() : null;
    net.calls.push({ url, o, body });
    const resp = (status, obj) => ({ getResponseCode: () => status, getContentText: () => JSON.stringify(obj || {}) });
    if (url.includes('api.telegram.org')) {
      const method = url.split('/').pop();
      if (method === 'getMe') return resp(200, { ok: true, result: { username: 'AzartTestBot' } });
      if (method === 'getUpdates') {
        const off = (body && body.offset) || 0;
        return resp(200, { ok: true, result: net.updates.filter((u) => u.update_id >= off) });
      }
      if (method === 'sendMessage') return resp(net.tgStatus, { ok: net.tgStatus === 200 });
    }
    if (url.startsWith('https://fcm.googleapis.com/')) return resp(net.pushStatus, {});
    throw new Error('unexpected fetch ' + url);
  };
  net.tg = () => net.calls.filter((c) => c.url.endsWith('/sendMessage'));
  net.push = () => net.calls.filter((c) => c.url.startsWith('https://fcm.googleapis.com/'));
  return net;
}

function env({ telegram = false } = {}) {
  const net = fakeNet();
  const props = { GOOGLE_CLIENT_ID: 'dev-client-id' };
  if (telegram) props.TELEGRAM_BOT_TOKEN = '123:TEST';
  const g = createGas({ props, fetch: net.fetch });
  const { token, albums } = seed(g);
  const call = (action, p = {}) => g.post({ action, ...p });
  let n = 0;
  const user = (kg, extra = {}) => {
    n++;
    return ok(call('userRegister', { profile: { name: 'Мама ' + n, phone: '06711100' + String(10 + n), email: '', kindergarten: kg, groupName: '1', ...extra }, password: 'pass-word-1' }));
  };
  const album = (extra = {}, notify = true) => ok(call('saveAlbum', {
    token, notify,
    album: { title: 'Бланк ' + Math.random().toString(36).slice(2, 7), kindergarten: 'Сад 7', types: ['Репортаж'], sizes: ['10x15'], formats: ['Друковані'], deadline: ymd(g.clock.t + 10 * DAY), driveFolderId: 'DEMO_FLAT', discountEnabled: false, typeRanges: [], ...extra }
  }));
  const inbox = (u) => ok(call('notifList', { utoken: u.token }));
  return { g, net, call, token, albums, user, album, inbox };
}

test('новий бланк: «Скринька» лише батькам цього садочка; прочитати одне і всі', () => {
  const { call, user, album, inbox } = env();
  const a = user('Сад 7'), b = user('Сад 7'), c = user('Сад 1');
  const r = album({ title: 'Різдво' });
  assert.equal(r.notified, 2);
  const box = inbox(a);
  assert.equal(box.unread, 1);
  assert.equal(box.items[0].type, 'blank');
  assert.equal(box.items[0].title, 'Новий бланк: Різдво');
  assert.match(box.items[0].body, /Відкрито прийом замовлень для садочка 7\. Замовлення приймаються до \d+ [а-яіїєґ]+\./);
  assert.equal(box.items[0].link, 'orders.html');
  assert.equal(inbox(c).items.length, 0, 'інший садочок не отримує');
  // друге сповіщення, потім «прочитати одне» і «всі»
  album({ title: 'Весна' });
  assert.equal(inbox(a).unread, 2);
  const after = ok(call('notifRead', { utoken: a.token, ids: [inbox(a).items[0].id] }));
  assert.equal(after.unread, 1);
  assert.equal(after.items.filter((x) => x.read).length, 1);
  assert.equal(ok(call('notifRead', { utoken: a.token, all: true })).unread, 0);
  assert.equal(inbox(b).unread, 2, 'чужі позначки не змінюють');
  // без входу — немає доступу
  assert.equal(code(call('notifList', {})), 'UNAUTHORIZED_USER');
  assert.equal(code(call('notifRead', { utoken: 'x', all: true })), 'UNAUTHORIZED_USER');
});

test('новий бланк: без галочки або вже закритий — без сповіщень; редагування не сповіщає', () => {
  const { g, call, token, user, album, inbox } = env();
  const a = user('Сад 7');
  assert.equal(album({}, false).notified, undefined);
  assert.equal(album({ deadline: ymd(g.clock.t - 2 * DAY) }).notified, 0);
  const r = album({ title: 'Літо' });
  assert.equal(inbox(a).unread, 1);
  ok(call('saveAlbum', { token, notify: true, album: { ...r.album, id: r.album.id, deadline: ymd(g.clock.t + 20 * DAY) } }));
  assert.equal(inbox(a).unread, 1);
});

test('нагадування: за 3 дні й в останній день — лише тим, хто ще не замовив; без повторів', () => {
  const { g, call, user, album, inbox } = env();
  const a = user('Сад 7'), b = user('Сад 7'), c = user('Сад 7', { phone: '0509998877' }), d = user('Сад 1');
  const r = album({ title: 'Ялинка', deadline: ymd(g.clock.t + 3 * DAY) }, false);
  // b замовив з акаунта, c — без входу, але з тим самим телефоном
  const item = { photoNumber: '6040.JPG', photoType: 'Репортаж', photoSize: '10x15', photoFormat: 'Друковані', count: 1 };
  ok(call('createOrder', { utoken: b.token, requestId: 'reqb' + Date.now(), order: { albumId: r.album.id, clientName: 'Мама 2', phone: '0671110012', items: [item] } }));
  ok(call('createOrder', { requestId: 'reqc' + Date.now(), order: { albumId: r.album.id, clientName: 'Мама 3', phone: '050 999 88 77', items: [item] } }));

  g.run('dailyNotifications');
  const n = inbox(a).items.filter((x) => x.type === 'deadline');
  assert.equal(n.length, 1);
  assert.equal(n[0].title, 'Скоро кінець прийому замовлень');
  assert.match(n[0].body, /^«Ялинка» — замовлення приймаються до \d+ [а-яіїєґ]+\. Лишилось 3 дні\.$/);
  assert.equal(inbox(b).items.filter((x) => x.type === 'deadline').length, 0, 'замовив з акаунта');
  assert.equal(inbox(c).items.filter((x) => x.type === 'deadline').length, 0, 'замовив за телефоном');
  assert.equal(inbox(d).items.length, 0, 'інший садочок');
  // повторний запуск того ж дня й наступного — не дублює
  g.run('dailyNotifications');
  g.advance(DAY);
  g.run('dailyNotifications');
  assert.equal(inbox(a).items.filter((x) => x.type === 'deadline').length, 1);
  // останній день
  g.advance(2 * DAY);
  g.run('dailyNotifications');
  const last = inbox(a).items.filter((x) => x.type === 'deadline');
  assert.equal(last.length, 2);
  assert.equal(last[0].title, 'Сьогодні останній день прийому замовлень');
  // після кінцевої дати — нічого
  g.advance(DAY);
  g.run('dailyNotifications');
  assert.equal(inbox(a).items.filter((x) => x.type === 'deadline').length, 2);
});

test('нагадування для бланка, відкритого за 1 день до кінця: «Лишився 1 день»', () => {
  const { g, user, album, inbox } = env();
  const a = user('Сад 7');
  album({ title: 'Швидкий', deadline: ymd(g.clock.t + DAY) }, false);
  g.run('dailyNotifications');
  assert.match(inbox(a).items[0].body, /Лишився 1 день\.$/);
});

test('Telegram: підключення через /start з кодом, надсилання з кнопкою, блокування бота — відключення', () => {
  const { g, net, call, user, album } = env({ telegram: true });
  const a = user('Сад 7');
  let s = ok(call('notifSettings', { utoken: a.token })).settings;
  assert.deepEqual(s.telegram, { available: true, linked: false, name: '' });
  const link = ok(call('tgLink', { utoken: a.token }));
  assert.match(link.url, /^https:\/\/t\.me\/AzartTestBot\?start=[A-Za-z0-9]{24}$/);
  const codeStr = link.url.split('=')[1];
  // ще не натиснули Start
  assert.equal(ok(call('tgCheck', { utoken: a.token })).settings.telegram.linked, false);
  // натиснули Start
  net.updates.push({ update_id: 501, message: { chat: { id: 777 }, from: { username: 'mama_tg' }, text: '/start ' + codeStr } });
  g.advance(3000);
  s = ok(call('tgCheck', { utoken: a.token })).settings;
  assert.deepEqual(s.telegram, { available: true, linked: true, name: '@mama_tg' });
  assert.match(net.tg().at(-1).body.text, /Готово/);
  // код одноразовий: повтор того самого /start не прив'язує інший акаунт
  const b = user('Сад 7');
  net.updates.push({ update_id: 502, message: { chat: { id: 888 }, from: { first_name: 'Інша' }, text: '/start ' + codeStr } });
  g.advance(3000);
  assert.equal(ok(call('tgCheck', { utoken: b.token })).settings.telegram.linked, false);

  const before = net.tg().length;
  album({ title: 'Зимові забави' });
  const msg = net.tg().slice(before).find((c) => c.body.chat_id === '777');
  assert.ok(msg, 'повідомлення в Telegram');
  assert.equal(msg.body.parse_mode, 'HTML');
  assert.match(msg.body.text, /^<b>Новий бланк: Зимові забави<\/b>\n/);
  assert.match(msg.body.reply_markup.inline_keyboard[0][0].url, /^https:\/\/azartstudioph-hub\.github\.io\/azart\/orders\.html\?ntf=[\w-]+$/);

  // бот заблокували — наступне сповіщення відключає Telegram
  net.tgStatus = 403;
  album({ title: 'Ще один' });
  assert.equal(ok(call('notifSettings', { utoken: a.token })).settings.telegram.linked, false);
});

test('Telegram: /stop і кнопка «Відключити»', () => {
  const { g, net, call, user } = env({ telegram: true });
  const a = user('Сад 7');
  const c1 = ok(call('tgLink', { utoken: a.token })).url.split('=')[1];
  net.updates.push({ update_id: 10, message: { chat: { id: 5 }, from: { first_name: 'Оля' }, text: '/start ' + c1 } });
  assert.equal(ok(call('tgCheck', { utoken: a.token })).settings.telegram.name, 'Оля');
  net.updates.push({ update_id: 11, message: { chat: { id: 5 }, text: '/stop' } });
  g.run('dailyNotifications');
  assert.equal(ok(call('notifSettings', { utoken: a.token })).settings.telegram.linked, false);
  // знову підключити й відключити з сайту
  const c2 = ok(call('tgLink', { utoken: a.token })).url.split('=')[1];
  net.updates.push({ update_id: 12, message: { chat: { id: 5 }, text: '/start ' + c2 } });
  g.advance(3000);
  assert.equal(ok(call('tgCheck', { utoken: a.token })).settings.telegram.linked, true);
  assert.equal(ok(call('tgUnlink', { utoken: a.token })).settings.telegram.linked, false);
});

test('Telegram не налаштовано — зрозуміла відповідь', () => {
  const { call, user } = env();
  const a = user('Сад 7');
  assert.equal(ok(call('notifSettings', { utoken: a.token })).settings.telegram.available, false);
  assert.equal(code(call('tgLink', { utoken: a.token })), 'NOT_CONFIGURED');
});

test('push: підписка, «пробудження» з підписом VAPID, недійсна підписка видаляється', () => {
  const { g, net, call, user, album } = env();
  const a = user('Сад 7');
  const { publicKey } = ok(call('pushKey'));
  assert.equal(Buffer.from(publicKey, 'base64url').length, 65);
  assert.equal(code(call('pushSubscribe', { utoken: a.token, sub: { endpoint: 'https://evil.example.com/x', keys: {} } })), 'BAD_REQUEST');
  const endpoint = 'https://fcm.googleapis.com/fcm/send/abc123';
  assert.equal(ok(call('pushSubscribe', { utoken: a.token, sub: { endpoint, keys: { p256dh: 'k', auth: 'a' } } })).settings.push.devices, 1);
  // повторна підписка того ж пристрою не дублюється
  assert.equal(ok(call('pushSubscribe', { utoken: a.token, sub: { endpoint, keys: { p256dh: 'k', auth: 'a' } } })).settings.push.devices, 1);

  album({ title: 'Push-бланк' });
  const req = net.push().at(-1);
  assert.equal(req.url, endpoint);
  assert.equal(req.o.payload, '');
  assert.equal(req.o.headers.TTL, '86400');
  const m = req.o.headers.Authorization.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.ok(m, req.o.headers.Authorization);
  assert.equal(m[2], publicKey);
  const [h, p, sig] = m[1].split('.');
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.ok(claims.exp * 1000 > g.clock.t && claims.exp * 1000 <= g.clock.t + 24 * 3600 * 1000);
  assert.match(claims.sub, /^https:\/\//);
  const raw = Buffer.from(publicKey, 'base64url');
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.equal(crypto.verify('sha256', Buffer.from(h + '.' + p), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')), true, 'підпис ES256 правильний');

  // service worker читає нові: лише непрочитані
  const fresh = ok(call('notifList', { utoken: a.token, unreadOnly: true }));
  assert.equal(fresh.items[0].title, 'Новий бланк: Push-бланк');

  // браузер відписався — сервіс відповідає 410, підписка зникає
  net.pushStatus = 410;
  album({ title: 'Після відписки' });
  assert.equal(ok(call('notifSettings', { utoken: a.token })).settings.push.devices, 0);
});

test('push: «Вийти на всіх пристроях» і «Вимкнути» прибирають підписки', () => {
  const { call, user } = env();
  const a = user('Сад 7');
  ok(call('pushSubscribe', { utoken: a.token, sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/1', keys: {} } }));
  ok(call('pushSubscribe', { utoken: a.token, sub: { endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/2', keys: {} } }));
  assert.equal(ok(call('pushUnsubscribe', { utoken: a.token, endpoint: 'https://fcm.googleapis.com/fcm/send/1' })).settings.push.devices, 1);
  ok(call('userLogoutAll', { utoken: a.token }));
  const again = ok(call('userLogin', { login: '0671110011', password: 'pass-word-1' }));
  assert.equal(ok(call('notifSettings', { utoken: again.token })).settings.push.devices, 0);
});

test('email: лист зі ссилкою, можна вимкнути; ліміт листів бережемо для кодів відновлення', () => {
  const { g, call, user, album } = env();
  const a = user('Сад 7', { email: 'mama@example.com' });
  album({ title: 'Лист-бланк' });
  const mail = g.mails.at(-1);
  assert.equal(mail.to, 'mama@example.com');
  assert.equal(mail.subject, 'Новий бланк: Лист-бланк');
  assert.match(mail.htmlBody, /https:\/\/azartstudioph-hub\.github\.io\/azart\/orders\.html\?ntf=[\w-]+/);
  assert.match(mail.htmlBody, /settings\.html#notify/);
  const sent = g.mails.length;
  assert.equal(ok(call('notifPrefs', { utoken: a.token, email: false })).settings.email.on, false);
  album({ title: 'Без листа' });
  assert.equal(g.mails.length, sent);
  ok(call('notifPrefs', { utoken: a.token, email: true }));
  // лишилось ≤ 20 листів на добу — сповіщення листом не надсилаються
  for (let i = g.mails.length; i < 80; i++) g.mails.push({ fake: true });
  album({ title: 'Ліміт' });
  assert.equal(g.mails.length, 80);
});

test('багато отримувачів — доставка окремим запуском (адмінка не чекає)', () => {
  const { g, call, user, album, inbox } = env();
  const many = Array.from({ length: 12 }, (_, i) => user('Сад 7', { email: `p${i}@example.com` }));
  const sent = g.mails.length;
  album({ title: 'Великий' });
  assert.equal(inbox(many[0]).unread, 1, 'у скриньці одразу');
  assert.equal(g.mails.length, sent, 'листи ще не пішли');
  assert.deepEqual(g.triggers.map((t) => t.getHandlerFunction()).sort(), ['dailyNotifications', 'deliverPending', 'payReconcile']);
  g.run('deliverPending');
  assert.equal(g.mails.length, sent + 12);
  assert.deepEqual(g.triggers.map((t) => t.getHandlerFunction()).sort(), ['dailyNotifications', 'payReconcile'], 'разовий тригер прибрано');
  g.run('deliverPending');
  assert.equal(g.mails.length, sent + 12, 'вдруге не надсилає');
});

test('перевірочне сповіщення, обмеження, прибирання старих', () => {
  const { g, call, user, inbox } = env();
  const a = user('Сад 7');
  const box = ok(call('notifTest', { utoken: a.token }));
  assert.equal(box.items[0].type, 'test');
  for (let i = 0; i < 4; i++) ok(call('notifTest', { utoken: a.token }));
  assert.equal(code(call('notifTest', { utoken: a.token })), 'TOO_MANY');
  g.advance(181 * DAY);
  g.run('dailyNotifications');
  assert.equal(inbox({ token: ok(call('userLogin', { login: '0671110011', password: 'pass-word-1' })).token }).items.length, 0);
});

test('setup ставить щоденний тригер один раз; selfTest його бачить', () => {
  const { g } = env();
  g.run('setup');
  g.run('setup');
  const daily = g.triggers.filter((t) => t.getHandlerFunction() === 'dailyNotifications');
  assert.equal(daily.length, 1);
  assert.deepEqual({ h: daily[0].spec.atHour, tz: daily[0].spec.tz }, { h: 9, tz: 'Europe/Kiev' });
  const out = g.run('selfTest');
  assert.match(out, /OK {3}Щоденні сповіщення: увімкнено/);
  assert.match(out, /OK {3}Push від браузера: ключі є/);
  assert.match(out, /OK {3}Telegram-бот: не підключено/);
  assert.match(out, /OK {3}Аркуш Notifications/);
});
