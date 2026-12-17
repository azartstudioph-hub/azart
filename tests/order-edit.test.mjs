// Зміна замовлення клієнтом, поки бланк відкритий: доплата (карткою чи готівкою) або повернення різниці.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGas } = require('../dev/gas-emulator.js');
const { seed } = require('../dev/seed.js');

const PUB = 'sandbox_i000000001';
const PRIV = 'sandbox_secret_key_for_tests';
const sign = (data, key = PRIV) => crypto.createHash('sha1').update(key + data + key).digest('base64');
const enc = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
const dec = (data) => JSON.parse(Buffer.from(data, 'base64').toString('utf8'));

const item = (photoNumber, count = 1, photoSize = '10x15') =>
  ({ photoNumber, photoType: 'На фоні', photoSize, photoFormat: 'Друковані', count });

function setup({ card = true } = {}) {
  const gas = createGas();
  const { token, albums } = seed(gas);
  gas.props.LIQPAY_PUBLIC_KEY = PUB; gas.props.LIQPAY_PRIVATE_KEY = PRIV;
  const call = (action, p = {}) => gas.post({ action, ...p });
  if (card) assert.ok(call('saveSettings', { token, settings: { cardPayments: 'test' } }).ok);
  const base = { albumId: albums.a2.id, clientName: 'Зміна Тестова', phone: '0501234567' };
  const order = call('createOrder', { requestId: 'edit' + Math.random().toString(36).slice(2, 12) + 'x', order: { ...base, items: [item('6040.JPG', 2)] } }).data;
  const update = (items, extra = {}) => call('updateOrder', {
    id: order.id, key: order.secret, requestId: 'upd' + Math.random().toString(36).slice(2, 12) + 'x',
    order: { ...base, items, ...extra }
  });
  /** Оплата карткою через повідомлення LiqPay: повертає суму, яку підписав сервер. */
  const payCard = () => {
    const co = call('choosePayment', { id: order.id, key: order.secret, method: 'card' }).data.checkout;
    const p = dec(co.data);
    const data = enc({ order_id: p.order_id, status: 'sandbox', amount: p.amount, currency: 'UAH', payment_id: Date.now() });
    assert.equal(gas.postForm({ data, signature: sign(data) }), 'ok');
    return p;
  };
  const get = () => call('getOrder', { id: order.id, key: order.secret }).data;
  return { gas, token, albums, call, order, update, payCard, get };
}

test('неоплачене замовлення: зміна позицій, імені й коментаря; група лишається та сама', () => {
  const { update, get, order } = setup();
  const r = update([item('6040.JPG', 1), item('6041.JPG', 3, '15x21')], { clientName: 'Нове Ім’я', comment: 'матовий', groupFolderId: 'HACK', groupName: 'Чужа' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.data.prevTotal, order.totalPrice);
  assert.notEqual(r.data.totalPrice, order.totalPrice);
  assert.equal(r.data.due, 0, 'неоплачене — без доплат і повернень');
  assert.equal(r.data.payments.card, true);
  const { order: o, album } = get();
  assert.deepEqual(o.items.map((i) => [i.photoNumber, i.count]), [['6040.JPG', 1], ['6041.JPG', 3]]);
  assert.equal(o.clientName, 'Нове Ім’я');
  assert.equal(o.comment, 'матовий');
  assert.equal(o.groupName, '', 'групу змінити не можна');
  assert.equal(o.totalPrice, r.data.totalPrice);
  assert.equal(o.canEdit, true);
  assert.ok(o.editedAt);
  assert.equal(album.open, true);
});

test('оплачено карткою → додали фото: доплата карткою лише на різницю', () => {
  const { update, payCard, get, call, order } = setup();
  payCard();
  assert.equal(get().order.paid, true);
  const r = update([item('6040.JPG', 2), item('6041.JPG', 1)]).data;
  const extra = r.totalPrice - order.totalPrice;
  assert.ok(extra > 0);
  assert.deepEqual([r.paid, r.paidAmount, r.due, r.dueMethod], [false, order.totalPrice, extra, '']);
  assert.equal(r.payments.card, true, 'доплату можна внести карткою');

  // список для друку: оплачено частково, доплата
  let o = get().order;
  assert.deepEqual([o.paid, o.paidAmount, o.due], [false, order.totalPrice, extra]);

  const p = payCard();
  assert.equal(p.amount, extra, 'LiqPay отримує лише суму доплати');
  assert.match(p.description, /^Доплата за фотопослуги: /);
  o = get().order;
  assert.deepEqual([o.paid, o.paidAmount, o.due], [true, r.totalPrice, 0]);
  assert.equal(o.payments.card, false);
  // повторне повідомлення про той самий платіж нічого не додає
  const again = call('choosePayment', { id: order.id, key: order.secret, method: 'card' }).data;
  assert.equal(again.checkout, undefined);
  assert.equal(again.paidAmount, r.totalPrice);
});

test('доплата «готівкою при отриманні» позначається на замовленні й у списку для друку', () => {
  const { update, payCard, get, call, token, order, albums } = setup();
  payCard();
  const r = update([item('6040.JPG', 3)]).data;
  const c = call('choosePayment', { id: order.id, key: order.secret, method: 'cash' }).data;
  assert.deepEqual([c.paid, c.due, c.dueMethod, c.method], [false, r.totalPrice - order.totalPrice, 'cash', 'card']);
  const full = call('listOrdersFull', { token, albumId: albums.a2.id }).data.orders.find((x) => x.id === order.id);
  assert.deepEqual([full.paid, full.paidAmount, full.due, full.dueMethod], [false, order.totalPrice, r.totalPrice - order.totalPrice, 'cash']);
  // передумали — доплатили карткою: позначка готівки зникає
  payCard();
  const o = get().order;
  assert.deepEqual([o.paid, o.due, o.dueMethod], [true, 0, '']);
});

test('оплачено → зменшили замовлення: різниця до повернення при отриманні', () => {
  const { update, payCard, get, call, token, order, albums } = setup();
  payCard();
  const r = update([item('6040.JPG', 1)]).data;
  assert.ok(r.totalPrice < order.totalPrice);
  assert.deepEqual([r.paid, r.due, r.payments.card], [true, r.totalPrice - order.totalPrice, false]);
  const o = get().order;
  assert.equal(o.due, r.totalPrice - order.totalPrice);
  const full = call('listOrdersFull', { token, albumId: albums.a2.id }).data.orders.find((x) => x.id === order.id);
  assert.ok(full.due < 0);
  // вибір «готівкою» тут нічого не змінює: доплачувати нічого
  const c = call('choosePayment', { id: order.id, key: order.secret, method: 'cash' }).data;
  assert.equal(c.dueMethod, '');
  // знову збільшили до попереднього — розраховано
  const back = update([item('6040.JPG', 2)]).data;
  assert.deepEqual([back.paid, back.due], [true, 0]);
});

test('кабінет і картка клієнта: оплачена сума й різниця', () => {
  const { gas, call, albums, token } = setup();
  const reg = call('userRegister', { profile: { name: 'Олена Тест', phone: '0631112233', email: '', kindergarten: 'Сад 7', groupName: '1' }, password: 'pass-word-1' });
  assert.ok(reg.ok, JSON.stringify(reg));
  const utoken = reg.data.token;
  const made = call('createOrder', { utoken, requestId: 'cab' + Math.random().toString(36).slice(2, 12) + 'x', order: { albumId: albums.a2.id, clientName: 'Олена Тест', phone: '0631112233', items: [item('6040.JPG', 2)] } }).data;
  const co = call('choosePayment', { id: made.id, key: made.secret, method: 'card' }).data.checkout;
  const data = enc({ order_id: dec(co.data).order_id, status: 'sandbox', amount: made.totalPrice, currency: 'UAH', payment_id: 5 });
  gas.postForm({ data, signature: sign(data) });
  // власник з акаунта змінює без ключа
  const r = call('updateOrder', { id: made.id, utoken, order: { albumId: albums.a2.id, clientName: 'Олена Тест', phone: '0631112233', items: [item('6040.JPG', 4)] } });
  assert.ok(r.ok, JSON.stringify(r));
  const mine = call('myOrders', { utoken }).data.orders.find((x) => x.id === made.id);
  assert.equal(mine.paidAmount, made.totalPrice);
  assert.equal(mine.due, r.data.totalPrice - made.totalPrice);
  assert.match(mine.editLink, new RegExp(`form\\.html\\?album=${albums.a2.id}&edit=${made.id}&key=`));
  const me = call('userMe', { utoken }).data.user;
  const card = call('clientCard', { token, c: me.id }).data;
  assert.equal(card.totals.paid, made.totalPrice, 'оплачено — фактично сплачена сума');
});

test('прийом закрито — змінити не можна (адміністратор може); чужий ключ — відмова', () => {
  const { gas, call, update, order, token, albums } = setup();
  assert.equal(call('updateOrder', { id: order.id, key: 'wrong', order: { items: [item('6040.JPG')] } }).error.code, 'FORBIDDEN');
  assert.equal(call('updateOrder', { id: 'nope', key: order.secret, order: { items: [item('6040.JPG')] } }).error.code, 'NOT_FOUND');
  assert.equal(update([]).error.code, 'BAD_REQUEST', 'порожнє замовлення не зберігається');

  gas.advance(11 * 86400000);                                   // кінцева дата бланка минула
  const closed = update([item('6040.JPG', 5)]);
  assert.equal(closed.error.code, 'CLOSED');
  const o = call('getOrder', { id: order.id, key: order.secret }).data;
  assert.equal(o.order.canEdit, false);
  assert.equal(o.album.open, false);
  assert.equal(o.order.items[0].count, 2, 'позиції не змінились');
  const mine = call('myOrders', { utoken: 'x' });
  assert.equal(mine.ok, false);

  // фотограф виправляє замовлення і після кінцевої дати
  const adm = call('updateOrder', { id: order.id, token, order: { albumId: albums.a2.id, clientName: 'Зміна Тестова', phone: '0501234567', items: [item('6040.JPG', 1)] } });
  assert.ok(adm.ok, JSON.stringify(adm));
  assert.equal(call('getOrder', { id: order.id, token }).data.order.canEdit, true);
});

test('повтор того самого запиту не дублює позиції', () => {
  const { call, order, albums, get } = setup();
  const p = { id: order.id, key: order.secret, requestId: 'same-request-123', order: { albumId: albums.a2.id, clientName: 'Зміна Тестова', phone: '0501234567', items: [item('6040.JPG', 1), item('6041.JPG', 1)] } };
  call('updateOrder', p);
  const second = call('updateOrder', p).data;
  assert.equal(second.duplicate, true);
  assert.equal(get().order.items.length, 2);
});
