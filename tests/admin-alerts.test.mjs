// Сповіщення адміністратору напередодні кінця прийому — окремо для кожної групи (лист і Telegram).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGas } = require('../dev/gas-emulator.js');
const { seed } = require('../dev/seed.js');
const drive = require('../dev/mock-drive.js');

const DAY = 24 * 3600 * 1000;
const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r.error)); return r.data; };
const code = (r) => (r.ok ? 'OK' : r.error.code);
const ymd = (ms) => new Date(ms + 2 * 3600 * 1000).toISOString().slice(0, 10);   // Київ (UTC+2 взимку)
const item = { photoNumber: '6040.JPG', photoType: 'Репортаж', photoSize: '10x15', photoFormat: 'Друковані', count: 2 };

function env({ telegram = true } = {}) {
  drive.reset();
  const tg = { sent: [], updates: [], status: 200 };
  const fetch = (url, o) => {
    if (url.includes('api.telegram.org')) {
      const body = o && o.payload ? JSON.parse(o.payload) : {};
      const method = url.split('/').pop();
      const resp = (status, obj) => ({ getResponseCode: () => status, getContentText: () => JSON.stringify(obj) });
      if (method === 'getMe') return resp(200, { ok: true, result: { username: 'AzartTestBot' } });
      if (method === 'getUpdates') return resp(200, { ok: true, result: tg.updates.filter((u) => u.update_id >= (body.offset || 0)) });
      if (method === 'sendMessage') { tg.sent.push(body); return resp(tg.status, { ok: tg.status === 200 }); }
    }
    return drive.ownerFetch(url, o);
  };
  const props = { GOOGLE_CLIENT_ID: 'dev-client-id', ADMIN_EMAILS: 'photo@example.com' };
  if (telegram) props.TELEGRAM_BOT_TOKEN = '123:TEST';
  const g = createGas({ props, fetch, driveNodes: drive.NODES });
  const { token } = seed(g);
  const call = (action, p = {}) => g.post({ action, ...p });
  const day = (n) => ymd(g.clock.t + n * DAY);
  const album = (extra = {}) => ok(call('saveAlbum', { token, album: { title: 'Ранок ' + Math.random().toString(36).slice(2, 6), kindergarten: 'Сад 7', types: ['Репортаж'], sizes: ['10x15'], formats: ['Друковані'], driveFolderId: 'DEMO_GROUPS', discountEnabled: false, typeRanges: [], ...extra } })).album;
  const order = (a, n, extra = {}) => ok(call('createOrder', { requestId: 'aa' + Math.random().toString(36).slice(2, 12), ...extra, order: { albumId: a.id, groupFolderId: 'DEMO_G' + n, groupName: 'Група ' + n, clientName: 'Клієнт ' + n, phone: '0501112233', items: [item] } }));
  const mails = () => g.mails.filter((m) => /останній день прийому/.test(m.subject));
  // підключити Telegram адміністратора: посилання з кодом → «Start» у боті
  let upd = 1;
  const linkTg = (chat = 777) => {
    const link = ok(call('adminTgLink', { token }));
    const start = link.url.split('start=')[1];
    tg.updates.push({ update_id: upd++, message: { chat: { id: chat }, from: { username: 'photographer' }, text: '/start ' + start } });
    return ok(call('adminTgCheck', { token })).alerts;
  };
  const alertsTg = () => tg.sent.filter((m) => /останній день прийому/.test(m.text));
  return { g, call, token, day, album, order, mails, tg, linkTg, alertsTg };
}

test('напередодні: окремий лист і повідомлення в Telegram для кожної групи — з групами з Диска й різними датами', () => {
  const { g, day, album, order, mails, linkTg, alertsTg, call } = env();
  const tgState = linkTg();
  assert.deepEqual(tgState.tg, [{ name: '@photographer' }]);
  const a = album({ title: 'Новорічний ранок', deadline: day(1), groupDeadlines: [{ group: 'Група 5', deadline: day(4) }, { group: 'Група 6', deadline: day(4) }] });
  order(a, 1); order(a, 1); order(a, 3); order(a, 5);
  const u = ok(call('userRegister', { profile: { name: 'Мама', phone: '0671234567', email: '', kindergarten: 'Сад 7', groupName: '2' }, password: 'pass-word-1' }));
  assert.ok(u.token);

  g.run('dailyNotifications');
  // завтра закриваються групи 1–4 (загальна дата); 5–6 — пізніше
  const titles = mails().map((m) => m.subject);
  assert.deepEqual(titles, [1, 2, 3, 4].map((n) => `AZART: «Новорічний ранок» — Група ${n}: завтра останній день прийому`));
  assert.equal(mails()[0].to, 'photo@example.com');
  assert.match(mails()[0].body, /Сад 7 · Група 1\. Замовлення приймаються до \d+ [а-яіїє]+ включно — завтра останній день\./);
  assert.match(mails()[0].body, /Замовлень у групі: 2 на [\d ]+ грн\./);
  assert.match(mails()[1].body, /Замовлень у групі поки немає\./);
  assert.match(mails()[1].body, /Батьків цієї групи з акаунтом на сайті: 1, ще не замовили: 1\./);
  assert.match(mails()[0].body, /album-orders\.html\?album=.+&group=DEMO_G1&groupName=/);
  assert.equal(alertsTg().length, 4);
  assert.equal(alertsTg()[0].chat_id, '777');
  assert.equal(alertsTg()[0].reply_markup.inline_keyboard[0][0].text, 'Замовлення групи');

  // повторний запуск того ж дня — без повторів
  g.run('dailyNotifications');
  assert.equal(mails().length, 4);

  // за три дні — напередодні для груп 5 і 6
  g.advance(3 * DAY);
  g.run('dailyNotifications');
  assert.deepEqual(mails().slice(4).map((m) => m.subject.replace(/^AZART: /, '')),
    ['«Новорічний ранок» — Група 5: завтра останній день прийому', '«Новорічний ранок» — Група 6: завтра останній день прийому']);
  assert.match(mails()[4].body, /Замовлень у групі: 1 на/);
  assert.equal(alertsTg().length, 6);
});

test('дату поставили на сьогодні — повідомлення «сьогодні останній день»; бланк без груп — одне повідомлення', () => {
  const { g, day, album, order, mails } = env({ telegram: false });
  const flat = album({ title: 'Випускний бал', driveFolderId: 'DEMO_FLAT', deadline: day(0) });
  ok(g.post({ action: 'createOrder', requestId: 'flat' + Date.now(), order: { albumId: flat.id, clientName: 'Клієнт', phone: '0501112233', items: [item] } }));
  g.run('dailyNotifications');
  assert.deepEqual(mails().map((m) => m.subject), ['AZART: «Випускний бал»: сьогодні останній день прийому']);
  assert.match(mails()[0].body, /^Сад 7\. Замовлення приймаються до \d+ [а-яіїє]+ включно — сьогодні останній день\./);
});

test('налаштування: вимкнути сповіщення або листи; перевірка; відключити Telegram; лише для адміністратора', () => {
  const { g, call, token, day, album, mails, linkTg, alertsTg, tg } = env();
  assert.equal(code(call('adminAlerts', {})), 'UNAUTHORIZED');
  const st = ok(call('adminAlerts', { token })).alerts;
  assert.deepEqual([st.deadlines, st.email, st.emails, st.telegram, st.tg], [true, true, ['photo@example.com'], true, []]);

  // перевірка — лист (Telegram ще не підключено)
  const t1 = ok(call('adminAlertTest', { token }));
  assert.deepEqual([t1.mail, t1.tg], [1, 0]);
  assert.match(g.mails.at(-1).subject, /Перевірка сповіщень адміністратора/);

  linkTg(555);
  // лише Telegram: листи вимкнено
  assert.equal(ok(call('adminSetAlerts', { token, email: false })).alerts.email, false);
  album({ title: 'Свято', deadline: day(1) });
  g.run('dailyNotifications');
  assert.equal(mails().length, 0);
  assert.equal(alertsTg().length, 6, 'шість груп у папці DEMO_GROUPS');

  // вимкнено зовсім
  ok(call('adminSetAlerts', { token, deadlines: false, email: true }));
  album({ title: 'Ще свято', deadline: day(1) });
  g.run('dailyNotifications');
  assert.equal(alertsTg().length, 6);
  assert.equal(mails().length, 0);

  // відключити Telegram: чат отримує прощальне повідомлення, список порожній
  const off = ok(call('adminTgUnlink', { token })).alerts;
  assert.deepEqual(off.tg, []);
  assert.match(tg.sent.at(-1).text, /вимкнено/);
  // застарілий код не підключає
  const link = ok(call('adminTgLink', { token }));
  g.advance(31 * 60 * 1000);
  tg.updates.push({ update_id: 99, message: { chat: { id: 9 }, from: { first_name: 'X' }, text: '/start ' + link.url.split('start=')[1] } });
  assert.deepEqual(ok(call('adminTgCheck', { token })).alerts.tg, []);
  assert.match(tg.sent.at(-1).text, /застаріло/);
});

test('без каналів — перевірка пояснює; код адміністратора не прив’язує акаунт батьків', () => {
  const { call, token, linkTg, tg } = env();
  ok(call('adminSetAlerts', { token, email: false }));
  assert.equal(code(call('adminAlertTest', { token })), 'NOT_CONFIGURED');
  linkTg(321);
  assert.match(tg.sent.at(-1).text, /сповіщення адміністратора AZART/);
  assert.equal(ok(call('adminAlertTest', { token })).tg, 1);
});
