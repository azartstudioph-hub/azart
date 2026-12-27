// Історія замовлень у кабінеті (myOrders) і картка клієнта за QR-кодом (clientCard).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGas } = require('../dev/gas-emulator.js');
const { seed } = require('../dev/seed.js');

const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r.error)); return r.data; };
const code = (r) => (r.ok ? 'OK' : r.error.code);

function env() {
  const g = createGas({ props: { GOOGLE_CLIENT_ID: 'dev-client-id', SITE_URL: 'https://azart.example/' } });
  const { token, albums } = seed(g);
  const call = (action, p = {}) => g.post({ action, ...p });
  const reg = (name, phone) => ok(call('userRegister', { profile: { name, phone, email: '', kindergarten: 'Сад 7', groupName: '1' }, password: 'pass-word-1' }));
  const order = (who, albumId, phone, name) => ok(call('createOrder', {
    ...(who ? { utoken: who.token } : {}), requestId: 'c-' + crypto.randomUUID(),
    order: { albumId, groupFolderId: 'DEMO_G1', groupName: 'Група 1', clientName: name, phone, comment: '', items: [{ photoNumber: 'IMG_5301.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 2 }] }
  }));
  return { g, call, token, albums, reg, order };
}

test('Мої замовлення: лише свої, з посиланням і ключем; без входу — відмова', () => {
  const { call, albums, reg, order } = env();
  const olena = reg('Коваленко Олена', '0681110001');
  const ivan = reg('Петренко Іван', '0681110002');
  const o1 = order(olena, albums.a1.id, '0681110001', 'Коваленко Олена');
  const o2 = order(olena, albums.a2.id, '0681110001', 'Коваленко Олена');
  order(ivan, albums.a1.id, '0681110002', 'Петренко Іван');
  order(null, albums.a1.id, '0681110001', 'Коваленко Олена');          // без входу — у кабінет не потрапляє
  const d = ok(call('myOrders', { utoken: olena.token }));
  assert.equal(d.orders.length, 2);
  assert.deepEqual(d.orders.map((o) => o.id).sort(), [o1.id, o2.id].sort());
  const x = d.orders.find((o) => o.id === o1.id);
  assert.equal(x.albumTitle, 'Новорічне свято');
  assert.equal(x.groupName, 'Група 1');
  assert.equal(x.totalPhotos, 2);
  assert.equal(x.link, `https://azart.example/order.html?id=${o1.id}&key=${o1.secret}`);
  assert.equal(x.paid, false);
  assert.equal(d.hasArchive, false);
  assert.equal(code(call('myOrders', {})), 'UNAUTHORIZED_USER');
});

test('Картка клієнта: лише адміністратору; замовлення з акаунта, окремо — за телефоном (звірити ім\'я), суми, архів', () => {
  const { g, call, token, albums, reg, order } = env();
  const olena = reg('Коваленко Олена', '0681110001');
  order(olena, albums.a1.id, '0681110001', 'Коваленко Олена');
  order(null, albums.a2.id, '+38 (068) 111-00-01', 'Коваленко Софійка');   // до реєстрації, той самий телефон
  order(null, albums.a2.id, '0681110009', 'Інша Людина');
  const id = olena.user.id;
  assert.equal(code(call('clientCard', { c: id })), 'UNAUTHORIZED');
  assert.equal(code(call('clientCard', { c: id, utoken: olena.token })), 'UNAUTHORIZED');
  assert.equal(code(call('clientCard', { token, c: 'bad id!' })), 'BAD_REQUEST');
  assert.equal(code(call('clientCard', { token, c: '00000000-0000-0000-0000-000000000000' })), 'NOT_FOUND');
  let d = ok(call('clientCard', { token, c: id }));
  assert.equal(d.client.name, 'Коваленко Олена');
  assert.equal(d.client.phone, '+380681110001');
  // телефон при реєстрації не підтверджується: замовлення без акаунта з тим самим номером — окремим списком
  assert.equal(d.orders.length, 1);
  assert.equal(d.orders[0].byPhone, false);
  assert.equal(d.phoneOrders.length, 1);
  assert.equal(d.phoneOrders[0].clientName, 'Коваленко Софійка');
  assert.equal(d.totals.count, 1);
  assert.equal(d.totals.sum, d.orders[0].totalPrice);
  assert.equal(d.totals.paid, 0);
  // старий бланк в архіві: замовлення видно і в картці, і в кабінеті (на запит)
  g.advance(60 * 86400000);
  ok(call('archiveAlbums', { token, ids: [albums.a1.id] }));
  d = ok(call('clientCard', { token, c: id }));
  assert.equal(d.orders.length + d.phoneOrders.length, 2);
  assert.equal(d.orders.filter((o) => o.archived).length, 1);
  const mine = ok(call('myOrders', { utoken: olena.token }));
  assert.equal(mine.orders.length, 0);
  assert.equal(mine.hasArchive, true);
  const old = ok(call('myOrders', { utoken: olena.token, archive: true }));
  assert.equal(old.orders.length, 1);
  assert.equal(old.orders[0].archived, true);
  assert.equal(old.orders[0].albumTitle, 'Новорічне свято');
});

test('Ключ для QR-коду замовлення — лише тим, хто бачить замовлення повністю', () => {
  const { call, token, albums, reg, order } = env();
  const olena = reg('Коваленко Олена', '0681110001');
  const o = order(olena, albums.a1.id, '0681110001', 'Коваленко Олена');
  assert.equal(ok(call('getOrder', { id: o.id, key: o.secret })).order.shareKey, o.secret);
  assert.equal(ok(call('getOrder', { id: o.id, utoken: olena.token })).order.shareKey, o.secret);
  assert.equal(ok(call('getOrder', { id: o.id, token })).order.shareKey, o.secret);
  assert.equal(ok(call('getOrder', { id: o.id })).order.shareKey, undefined);
});
