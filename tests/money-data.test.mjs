// Гроші й дані: усі спроби оплати, звірка з LiqPay, ліміт запитів, сповіщення після успіху,
// ціни на момент оформлення, порожні ціни, чужі замовлення, формули, групи з Диска, пошта, журнал подій.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGas } = require('../dev/gas-emulator.js');
const { seed } = require('../dev/seed.js');
const drive = require('../dev/mock-drive.js');

const PUB = 'sandbox_i000000001';
const PRIV = 'sandbox_secret_key_for_tests';
const sign = (data, key = PRIV) => crypto.createHash('sha1').update(key + data + key).digest('base64');
const enc = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
const dec = (data) => JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

function env({ fetch, mode = 'test', opts = {} } = {}) {
  const statuses = new Map();
  const liqpay = (url, o) => {
    const req = dec(o.payload.data);
    const st = statuses.get(req.order_id);
    const body = st ? { ...st, order_id: req.order_id } : { status: 'error', err_code: 'payment_not_found', order_id: req.order_id };
    return { getResponseCode: () => 200, getContentText: () => JSON.stringify(body) };
  };
  const g = createGas({ fetch: fetch || liqpay, ...opts });
  const { token, albums } = seed(g);
  g.props.LIQPAY_PUBLIC_KEY = PUB; g.props.LIQPAY_PRIVATE_KEY = PRIV;
  const call = (action, p = {}) => g.post({ action, ...p });
  if (mode !== 'off') assert.ok(call('saveSettings', { token, settings: { cardPayments: mode } }).ok);
  let n = 0;
  const order = (extra = {}) => {
    const r = call('createOrder', {
      requestId: 'md' + (++n) + Math.random().toString(36).slice(2, 10) + 'xx',
      order: { albumId: albums.a2.id, clientName: 'Тест Оплата', phone: '0501234567', items: [{ photoNumber: '6040.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 2 }], ...extra }
    });
    assert.ok(r.ok, JSON.stringify(r.error));
    return r.data;
  };
  const cb = (obj) => { const data = enc(obj); return g.postForm({ data, signature: sign(data) }); };
  const events = () => g.post({ action: 'adminEvents', token }).data;
  return { g, call, token, albums, order, statuses, cb };
}

const refOf = (r) => dec(r.data.checkout.data).order_id;

test('оплату відкрили двічі й заплатили в першій вкладці — зараховано', () => {
  const { call, order, cb } = env();
  const o = order();
  const first = refOf(call('choosePayment', { id: o.id, key: o.secret, method: 'card' }));
  const second = refOf(call('choosePayment', { id: o.id, key: o.secret, method: 'card' }));
  assert.notEqual(first, second);
  assert.equal(cb({ order_id: first, status: 'sandbox', amount: o.totalPrice, currency: 'UAH', payment_id: 1 }), 'ok');
  let got = call('getOrder', { id: o.id, key: o.secret }).data.order;
  assert.equal(got.paid, true, 'перша вкладка зарахована');
  assert.equal(got.paidAmount, o.totalPrice);
  // повтор того самого повідомлення не зараховується вдруге
  cb({ order_id: first, status: 'sandbox', amount: o.totalPrice, currency: 'UAH', payment_id: 1 });
  got = call('getOrder', { id: o.id, key: o.secret }).data.order;
  assert.equal(got.paidAmount, o.totalPrice);
  // клієнт таки заплатив і в другій вкладці — це видно як «повернути клієнту»
  cb({ order_id: second, status: 'sandbox', amount: o.totalPrice, currency: 'UAH', payment_id: 2 });
  got = call('getOrder', { id: o.id, key: o.secret }).data.order;
  assert.equal(got.paidAmount, o.totalPrice * 2);
  assert.equal(got.due, -o.totalPrice);
});

test('після повернення з LiqPay перевіряються всі незавершені спроби', () => {
  const { call, order, statuses } = env();
  const o = order();
  const first = refOf(call('choosePayment', { id: o.id, key: o.secret, method: 'card' }));
  refOf(call('choosePayment', { id: o.id, key: o.secret, method: 'card' }));
  statuses.set(first, { status: 'sandbox', amount: o.totalPrice, currency: 'UAH', payment_id: 9 });
  const r = call('checkPayment', { id: o.id, key: o.secret }).data;
  assert.equal(r.paid, true);
});

test('звірка: повідомлення LiqPay загубилось і клієнт не повернувся — оплата зараховується сама, подія для адміністратора', () => {
  const { g, call, token, order, statuses } = env();
  const o = order();
  const ref = refOf(call('choosePayment', { id: o.id, key: o.secret, method: 'card' }));
  assert.match(g.run('payReconcile'), /зараховано: 0/);
  statuses.set(ref, { status: 'sandbox', amount: o.totalPrice, currency: 'UAH', payment_id: 5 });
  assert.match(g.run('payReconcile'), /зараховано: 1/);
  assert.equal(call('getOrder', { id: o.id, token }).data.order.paid, true);
  const ev = call('adminEvents', { token }).data.events;
  assert.ok(ev.some((e) => e.kind === 'pay' && /звірки/.test(e.title) && e.ref === o.id), JSON.stringify(ev));
  // давні незавершені спроби звірка більше не питає
  const o2 = order();
  refOf(call('choosePayment', { id: o2.id, key: o2.secret, method: 'card' }));
  g.advance(6 * DAY);
  assert.match(g.run('payReconcile'), /Незавершених оплат немає/);
});

test('повідомлення LiqPay, коли таблиця зайнята, не губиться: подія й звірка', () => {
  const { g, call, token, order, statuses, cb } = env();
  const o = order();
  const ref = refOf(call('choosePayment', { id: o.id, key: o.secret, method: 'card' }));
  // інший запит тримає замок
  const lock = g.ctx.LockService.getScriptLock();
  assert.equal(lock.tryLock(1000), true);
  assert.equal(cb({ order_id: ref, status: 'sandbox', amount: o.totalPrice, currency: 'UAH', payment_id: 3 }), 'error');
  lock.releaseLock();
  assert.equal(call('getOrder', { id: o.id, token }).data.order.paid, false);
  statuses.set(ref, { status: 'sandbox', amount: o.totalPrice, currency: 'UAH', payment_id: 3 });
  g.run('payReconcile');
  assert.equal(call('getOrder', { id: o.id, token }).data.order.paid, true);
  const ev = call('adminEvents', { token }).data.events;
  assert.ok(ev.some((e) => e.level === 'error' && /LiqPay не оброблено/.test(e.title)), 'подія з черги записана');
});

test('адреса для повідомлень LiqPay — з config.js сайту, яку передає адмінка', () => {
  const { g, call, token, order } = env({ opts: { serviceUrl: 'https://script.google.com/macros/s/OTHER/dev' } });
  const o = order();
  assert.equal(call('choosePayment', { id: o.id, key: o.secret, method: 'card' }).error.code, 'NOT_CONFIGURED', 'адреса /dev не годиться');
  const url = 'https://script.google.com/macros/s/AKfycbwdERO7viiIKS0pGfijsLOt3XIRtcxjab33BwQ/exec';
  assert.ok(call('adminOverview', { token, apiUrl: 'https://evil.example/exec' }).ok);
  assert.equal(g.props.LIQPAY_SERVER_URL, undefined, 'чужа адреса не приймається');
  assert.ok(call('adminOverview', { token, apiUrl: url }).ok);
  assert.equal(g.props.LIQPAY_SERVER_URL, url);
  assert.equal(dec(call('choosePayment', { id: o.id, key: o.secret, method: 'card' }).data.checkout.data).server_url, url);
});

test('ліміт замовлень: рівний потік у вечір дедлайну не блокується; сміттєві запити ліміт не вичерпують', () => {
  const { g, call, order, albums } = env({ mode: 'off' });
  // 2 замовлення на хвилину протягом 2 годин
  for (let i = 0; i < 240; i++) { order(); g.advance(30 * 1000); }
  // сотні некоректних запитів за хвилину
  for (let i = 0; i < 300; i++) call('createOrder', { order: { albumId: albums.a2.id, clientName: '', phone: '1', items: [] } });
  order();
});

test('сповіщення: закінчився ліміт листів — лист піде пізніше, а не загубиться', () => {
  let quotaOut = true;
  const { g, call, token, albums } = env({ mode: 'off' });
  const reg = call('userRegister', { profile: { name: 'Мама Тест', phone: '0631110022', email: 'mama@example.com', kindergarten: 'Сад 7', groupName: '1' }, password: 'secret-pass-1' }).data;
  assert.ok(reg.token);
  // лишилось ≤ 20 листів на добу
  for (let i = g.mails.length; i < 85; i++) g.mails.push({ fake: true });
  call('saveAlbum', { token, album: { title: 'Новий бланк', kindergarten: 'Сад 7', types: ['Репортаж'], sizes: ['10x15'], formats: ['Друковані'], deadline: new Date(g.clock.t + 10 * DAY).toISOString().slice(0, 10) }, notify: true });
  const sentBefore = g.mails.filter((m) => !m.fake).length;
  assert.equal(sentBefore, 0, 'листа ще немає: ліміт');
  const ev = call('adminEvents', { token }).data.events;
  assert.ok(ev.some((e) => e.kind === 'mail' && /ліміт листів/.test(e.title)), 'адміністратор бачить збій');
  // ліміт відновився (нова доба) — повтор надсилає
  g.mails.splice(0, g.mails.length, ...g.mails.filter((m) => !m.fake));
  g.advance(3 * 60 * MIN);
  g.run('deliverPending');
  assert.equal(g.mails.filter((m) => m.to === 'mama@example.com').length, 1, 'лист надіслано пізніше');
  g.advance(3 * 60 * MIN);
  g.run('deliverPending');
  assert.equal(g.mails.filter((m) => m.to === 'mama@example.com').length, 1, 'і лише раз');
  void quotaOut; void albums;
});

test('сповіщення: запуск обірвався посеред доставки — через 15 хвилин повтор', () => {
  const { g, call, token } = env({ mode: 'off' });
  const reg = call('userRegister', { profile: { name: 'Тато Тест', phone: '0631110033', email: 'tato@example.com', kindergarten: 'Сад 7', groupName: '2' }, password: 'secret-pass-1' }).data;
  assert.ok(reg.token);
  // імітуємо обрив: рядок «взято» запуском, який не завершився
  const sh = g.ss.getSheetByName('Notifications');
  call('notifTest', { utoken: reg.token });
  const hs = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const col = hs.indexOf('sent') + 1;
  sh.getRange(2, col).setValues([['w:' + g.clock.t + ':0:']]);
  const before = g.mails.length;
  g.run('deliverPending');
  assert.equal(g.mails.length, before, 'поки інший запуск «працює» — не дублюємо');
  g.advance(16 * MIN);
  g.run('deliverPending');
  assert.equal(g.mails.length, before + 1);
  void token;
});

test('зміна замовлення: лише телефон — сума та сама, навіть якщо ціни піднялися; нові позиції — за цінами оформлення', () => {
  const { call, token, order } = env({ mode: 'off' });
  const o = order();
  const total = o.totalPrice;
  // ціни піднялися вдвічі
  const prices = call('getPrices', {}).data.prices;
  const up = {};
  Object.keys(prices).forEach((k) => { up[k] = /Print$|Digital$/.test(k) ? prices[k] * 2 : prices[k]; });
  assert.ok(call('savePrices', { token, prices: up }).ok);
  const base = { clientName: 'Тест Оплата', phone: '0507654321', items: [{ photoNumber: '6040.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 2 }] };
  let r = call('updateOrder', { id: o.id, key: o.secret, order: base }).data;
  assert.equal(r.totalPrice, total, 'лише телефон — сума не змінилась');
  r = call('updateOrder', { id: o.id, key: o.secret, order: { ...base, items: [...base.items, { photoNumber: '6042.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 1 }] } }).data;
  assert.equal(r.totalPrice, total * 1.5, 'нове фото — за ціною на момент оформлення');
});

test('ціни: порожнє поле не стає 0 грн', () => {
  const { call, token } = env({ mode: 'off' });
  const before = call('getPrices', {}).data.prices;
  const r = call('savePrices', { token, prices: { background10X15Print: '', reportage10X15Print: 55 } }).data.prices;
  assert.equal(r.background10X15Print, before.background10X15Print);
  assert.equal(r.reportage10X15Print, 55);
});

test('чужі замовлення без входу: скорочені імена, без сум, телефону й цін', () => {
  const { call, token, albums, order } = env({ mode: 'off' });
  const o = order({ clientName: 'Іваненко Марія', comment: 'приватне' });
  const pub = call('listOrders', { albumId: albums.a2.id }).data;
  const x = pub.orders.find((y) => y.id === o.id);
  assert.equal(x.clientName, 'Іваненко М.');
  assert.equal(x.totalPrice, null);
  assert.equal(pub.nameMode, 'short');
  const g = call('getOrder', { id: o.id }).data.order;
  assert.equal(g.clientName, 'Іваненко М.');
  assert.equal(g.phone, '');
  assert.equal(g.comment, '');
  assert.equal(g.totalPrice, null);
  assert.ok(g.items.length && g.items.every((i) => i.price === null), 'фото видно, ціни — ні');
  assert.equal(call('getOrder', { id: o.id, key: o.secret }).data.order.clientName, 'Іваненко Марія', 'власнику — повністю');
  assert.equal(call('listOrders', { albumId: albums.a2.id, token }).data.orders.find((y) => y.id === o.id).clientName, 'Іваненко Марія');
  // старе налаштування «повністю» діє як «скорочено»; «без імен» — лише кількість
  assert.ok(call('saveSettings', { token, settings: { publicNameMode: 'full' } }).error, 'повних імен для всіх більше немає');
  assert.ok(call('saveSettings', { token, settings: { publicNameMode: 'hidden' } }).ok);
  assert.equal(call('listOrders', { albumId: albums.a2.id }).data.orders.find((y) => y.id === o.id).clientName, '');
});

test('текст не стає формулою навіть у старих рядках', () => {
  const { g, call, token, order } = env({ mode: 'off' });
  const o = order();
  // старий рядок: колонка comment без текстового формату
  const sh = g.ss.getSheetByName('Orders');
  const hs = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const col = hs.indexOf('comment') + 1;
  sh.formats.delete(sh.k(2, col));
  for (let r = 2; r <= sh.getLastRow(); r++) sh.formats.delete(sh.k(r, col));
  const r = call('updateOrder', { id: o.id, token, order: { clientName: 'Тест Оплата', phone: '0501234567', comment: '=IMPORTDATA("https://evil")', items: [{ photoNumber: '6040.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 2 }] } });
  assert.ok(r.ok, JSON.stringify(r.error));
  assert.equal(call('getOrder', { id: o.id, token }).data.order.comment, '=IMPORTDATA("https://evil")');
});

test('вигадані номери замовлень: пошук в архіві обмежено', () => {
  const { call } = env({ mode: 'off' });
  let last;
  for (let i = 0; i < 70; i++) last = call('getOrder', { id: 'fake-' + i });
  assert.equal(last.error.code, 'TOO_MANY');
  assert.equal(call('getOrder', { id: '../../etc' }).error.code, 'BAD_REQUEST');
});

test('коди відновлення на непідтверджену пошту: не більше двох на добу', () => {
  const { g, call } = env({ mode: 'off' });
  const reg = call('userRegister', { profile: { name: 'Хтось', phone: '0631234500', email: 'victim@example.com', kindergarten: 'Сад 7', groupName: '1' }, password: 'secret-pass-1' });
  assert.ok(reg.ok);
  const before = g.mails.length;
  for (let i = 0; i < 3; i++) { call('userResetRequest', { email: 'victim@example.com' }); g.advance(61 * MIN); }
  assert.equal(g.mails.length - before, 2);
});

test('вийти з адмінки на всіх пристроях: старі входи не діють, поточний — новий', () => {
  const { call, token } = env({ mode: 'off' });
  const r = call('adminLogoutAll', { token });
  assert.ok(r.ok);
  assert.equal(call('adminOverview', { token }).error.code, 'UNAUTHORIZED');
  assert.ok(call('adminOverview', { token: r.data.token }).ok);
});

test('щоденний запуск: збій однієї частини не скасовує інших', () => {
  const { g, call, token } = env({ mode: 'off' });
  g.ctx.tgProcessUpdates_ = () => { throw new Error('Telegram впав'); };
  const out = g.run('dailyNotifications');
  assert.match(out, /Telegram: ПОМИЛКА/);
  assert.match(out, /Обслуговування бази/);
  const ev = call('adminEvents', { token }).data.events;
  assert.ok(ev.some((e) => e.kind === 'daily' && /Telegram/.test(e.title)));
});

test('група — з Диска: папка має належати бланку, назва береться з Диска', () => {
  const { call, albums } = env({ mode: 'off', fetch: (url, o) => drive.ownerFetch(url, o) });
  const base = { albumId: albums.a1.id, clientName: 'Мама Група', phone: '0501112299', items: [{ photoNumber: 'IMG_5301.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 1 }] };
  let r = call('createOrder', { requestId: 'grp1xxxxxxxx', order: { ...base, groupFolderId: 'DEMO_G1', groupName: 'Група1' } });
  assert.ok(r.ok, JSON.stringify(r.error));
  const token = call('login', { password: 'admin' }).data.token;
  assert.equal(call('getOrder', { id: r.data.id, token }).data.order.groupName, 'Група 1', 'назва з Диска, а не з запиту');
  r = call('createOrder', { requestId: 'grp2xxxxxxxx', order: { ...base, groupFolderId: 'NOT_A_GROUP', groupName: 'Група 1' } });
  assert.equal(r.error.code, 'BAD_GROUP');
  r = call('createOrder', { requestId: 'grp3xxxxxxxx', order: { ...base, groupFolderId: '', groupName: '' } });
  assert.equal(r.error.code, 'BAD_GROUP', 'у бланку є групи — без групи не можна');
  // бланк без груп — як і раніше
  r = call('createOrder', { requestId: 'grp4xxxxxxxx', order: { ...base, albumId: albums.a2.id, items: [{ photoNumber: '6040.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 1 }] } });
  assert.ok(r.ok, JSON.stringify(r.error));
});

test('кінцева дата групи не обходиться назвою «Група1» замість «Група 1»', () => {
  const { g } = env({ mode: 'off' });
  const album = { deadline: '2020-01-01', groupDeadlines: [{ group: 'Група 5', deadline: '2099-01-01' }, { group: 'Група 1', deadline: '2020-01-01' }] };
  assert.equal(g.run('groupDeadline_', album, 'Група5'), '2099-01-01');
  assert.equal(g.run('groupDeadline_', album, 'група №5'), '2099-01-01');
  assert.equal(g.run('groupDeadline_', album, 'Група1'), '2020-01-01');
  assert.equal(g.run('groupDeadline_', album, 'Сонечко'), '2020-01-01');
});
