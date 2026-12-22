// Захист від подвійного замовлення: одна спроба оформлення — один requestId.
// Повтор після перезавантаження сторінки чи обриву зв'язку повертає вже створене замовлення.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGas } = require('../dev/gas-emulator.js');
const { seed } = require('../dev/seed.js');

const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r.error)); return r.data; };
const item = { photoNumber: '6040.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 1 };

function env() {
  const g = createGas();
  const { token, albums } = seed(g);
  const call = (action, p = {}) => g.post({ action, ...p });
  const order = (requestId, extra = {}) => call('createOrder', { requestId, ...extra, order: { albumId: albums.a2.id, clientName: 'Повтор Запиту', phone: '0501234567', items: [item] } });
  const count = () => ok(call('listOrdersFull', { token, albumId: albums.a2.id })).orders.filter((o) => o.clientName === 'Повтор Запиту').length;
  return { g, call, order, count };
}

test('checkRequest: невідомий запит — не оформлено; після createOrder — оформлено, з ключем доступу', () => {
  const { call, order } = env();
  assert.equal(call('checkRequest', { requestId: 'bad id!' }).error.code, 'BAD_REQUEST');
  assert.deepEqual(ok(call('checkRequest', { requestId: 'a1b2c3d4e5f6a7b8c9d0e1f2' })), { done: false });
  const made = ok(order('a1b2c3d4e5f6a7b8c9d0e1f2'));
  const c = ok(call('checkRequest', { requestId: 'a1b2c3d4e5f6a7b8c9d0e1f2' }));
  assert.equal(c.done, true);
  assert.deepEqual([c.order.id, c.order.secret, c.order.totalPrice, c.order.clientName], [made.id, made.secret, made.totalPrice, 'Повтор Запиту']);
  assert.equal(c.order.payments.card, false);
});

test('повтор того самого requestId не створює другого замовлення — і після того, як кеш сервера минув', () => {
  const { g, call, order, count } = env();
  const first = ok(order('0123456789abcdef01234567'));
  const again = ok(order('0123456789abcdef01234567'));
  assert.deepEqual([again.duplicate, again.id], [true, first.id]);
  assert.equal(count(), 1);

  g.advance(7 * 3600 * 1000);                       // 6-годинна пам'ять сервера минула
  // форма повторює спробу з чернетки (resume) — замовлення знаходиться в таблиці
  const c = ok(call('checkRequest', { requestId: '0123456789abcdef01234567' }));
  assert.deepEqual([c.done, c.order.id], [true, first.id]);
  const resumed = ok(order('0123456789abcdef01234567', { resume: true }));
  assert.deepEqual([resumed.duplicate, resumed.id, resumed.secret], [true, first.id, first.secret]);
  assert.equal(count(), 1);
});

test('інший requestId — окреме замовлення (наприклад, для іншої дитини)', () => {
  const { order, count } = env();
  ok(order('aaaaaaaaaaaaaaaaaaaaaaaa'));
  ok(order('bbbbbbbbbbbbbbbbbbbbbbbb'));
  assert.equal(count(), 2);
});
