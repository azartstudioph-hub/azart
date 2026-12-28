// Запобіжник від випадкового видалення: копія свята чи замовлення на 24 години й відновлення.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGas } = require('../dev/gas-emulator.js');
const { seed } = require('../dev/seed.js');
const HOUR = 3600000;

function env() {
  const g = createGas();
  const { token, albums } = seed(g);
  const call = (action, p = {}) => g.post({ action, ...p });
  const ok = (r) => { assert.ok(r.ok, JSON.stringify(r.error)); return r.data; };
  const admin = (action, p = {}) => ok(call(action, { token, ...p }));
  /** Усі рядки аркуша без номера рядка, за id — щоб порівняти «до» і «після». */
  const rows = (name) => JSON.parse(JSON.stringify(g.run('readAll_', name))).map(({ __row, ...r }) => r).sort((a, b) => (a.id < b.id ? -1 : 1));
  const snap = () => ({ albums: rows('Albums'), orders: rows('Orders'), items: rows('OrderItems') });
  let n = 0;
  const order = (albumId, extra = {}) => ok(call('createOrder', { requestId: 'trash' + (++n) + 'xxxxxxx', order: { albumId, clientName: 'Мама Кошик', phone: '0501110077', comment: 'матовий', items: [{ photoNumber: '6040.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 2 }], ...extra } }));
  return { g, call, ok, admin, token, albums, rows, snap, order };
}

test('видалене свято повертається точно таким, як було: замовлення, позиції, оплата, позначки', () => {
  const { admin, albums, snap, order, call, rows } = env();
  const o = order(albums.a2.id);
  admin('adminOrderMark', { id: o.id, cash: true, issued: true });
  const before = snap();
  const del = admin('deleteAlbum', { id: albums.a2.id });
  assert.ok(del.orders >= 1);
  assert.equal(call('getOrder', { id: o.id, key: o.secret }).error.code, 'NOT_FOUND');
  assert.equal(rows('OrderItems').some((i) => i.orderId === o.id), false);

  const list = admin('adminOverview').trash;
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].kind, list[0].title, list[0].orders, list[0].batch], ['album', albums.a2.title, del.orders, del.batch]);
  assert.equal(Date.parse(list[0].until) - Date.parse(list[0].at), 24 * HOUR);

  const r = admin('restoreDeleted', { batch: del.batch });
  assert.deepEqual([r.kind, r.renamed, r.album.id, r.album.orderCount, r.trash.length], ['album', false, albums.a2.id, del.orders, 0]);
  assert.deepEqual(snap(), before, 'усі рядки ті самі');
  // посилання клієнта знову працює
  const back = call('getOrder', { id: o.id, key: o.secret }).data.order;
  assert.deepEqual([back.clientName, back.comment, back.cashAmount, back.settle], ['Мама Кошик', 'матовий', o.totalPrice, 0]);
  assert.equal(rows('Trash').length, 0, 'копію прибрано');
  assert.equal(call('restoreDeleted', { token: undefined, batch: del.batch }).error.code, 'UNAUTHORIZED');
});

test('видалене замовлення повертається; решта замовлень не зачеплена', () => {
  const { admin, albums, snap, order } = env();
  const o = order(albums.a2.id);
  order(albums.a2.id, { clientName: 'Інша Мама' });
  const before = snap();
  const del = admin('deleteOrder', { id: o.id });
  assert.equal(snap().orders.length, before.orders.length - 1);
  const t = admin('adminOverview').trash[0];
  assert.deepEqual([t.kind, t.title, t.albumTitle, t.photos, t.sum], ['order', 'Мама Кошик', albums.a2.title, 2, o.totalPrice]);
  const r = admin('restoreDeleted', { batch: del.batch });
  assert.equal(r.kind, 'order');
  assert.equal(r.album.id, albums.a2.id);
  assert.deepEqual(snap(), before);
});

test('через 24 години відновити вже не можна, і копія зникає з таблиці', () => {
  const { g, admin, call, token, albums, order, rows } = env();
  const o = order(albums.a2.id);
  const del = admin('deleteOrder', { id: o.id });
  g.advance(23 * HOUR + 50 * 60000);
  g.run('payReconcile');
  assert.equal(admin('adminOverview').trash.length, 1, 'за 10 хвилин до кінця — ще можна');
  g.advance(11 * 60000);
  assert.equal(admin('adminOverview').trash.length, 0);
  assert.match(call('restoreDeleted', { token, batch: del.batch }).error.message, /вже не можна/);
  assert.ok(rows('Trash').length > 0);
  g.run('payReconcile');                       // запуск кожні 30 хвилин
  assert.equal(rows('Trash').length, 0, 'особистих даних у копії не лишилось');
});

test('замовлення видаленого свята: спершу свято, потім замовлення', () => {
  const { admin, call, token, albums, order } = env();
  const o = order(albums.a2.id);
  const d1 = admin('deleteOrder', { id: o.id });
  const d2 = admin('deleteAlbum', { id: albums.a2.id });
  assert.equal(d2.trash.find((x) => x.kind === 'order').needAlbum, true);
  assert.equal(call('restoreDeleted', { token, batch: d1.batch }).error.code, 'CONFLICT');
  const r = admin('restoreDeleted', { batch: d2.batch });
  assert.ok(!r.trash[0].needAlbum);
  assert.equal(admin('restoreDeleted', { batch: d1.batch }).album.orderCount, r.album.orderCount + 1);
});

test('за цей час створили бланк із такою самою назвою — відновлений отримує «(відновлено)»', () => {
  const { admin, albums } = env();
  const src = albums.a2;
  const del = admin('deleteAlbum', { id: src.id });
  const d = new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 10);
  admin('saveAlbum', { album: { title: src.title, kindergarten: 'Сад 7', types: ['Репортаж'], sizes: ['10x15'], formats: ['Друковані'], deadline: d } });
  const r = admin('restoreDeleted', { batch: del.batch });
  assert.equal(r.renamed, true);
  assert.equal(r.album.title, `${src.title} (відновлено)`);
});

test('велике свято: копія ділиться на порції до 50 000 символів і відновлюється повністю', () => {
  const { g, admin, albums, snap, rows } = env();
  const orders = [], items = [];
  for (let i = 0; i < 250; i++) {
    orders.push({ id: 'big' + i, secret: 's' + i, albumId: albums.a2.id, clientName: 'Клієнт ' + i, phone: '050' + (1000000 + i), comment: 'к'.repeat(300), createdAt: '2026-01-01T00:00:00.000Z', totalPrice: 100.5, totalPhotos: 8 });
    for (let k = 0; k < 8; k++) items.push({ id: `bi${i}_${k}`, orderId: 'big' + i, photoNumber: `IMG_${k}.JPG`, photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', position: k + 1, count: 1, price: 12.56 });
  }
  g.run('withLock_', () => { g.run('appendRows_', 'Orders', orders); g.run('appendRows_', 'OrderItems', items); });
  const before = snap();
  const del = admin('deleteAlbum', { id: albums.a2.id });
  const sh = g.ss.getSheetByName('Trash');
  const cells = sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues().flat();
  assert.ok(Math.max(...cells.map((c) => String(c).length)) < 50000, 'ліміт клітинки Google');
  assert.ok(rows('Trash').length > 5);
  admin('restoreDeleted', { batch: del.batch });
  assert.deepEqual(snap(), before);
});

test('копія не записалась — нічого не видалено', () => {
  const { g, call, token, albums, snap, rows } = env();
  const before = snap();
  const real = g.ctx.appendRows_;
  g.ctx.appendRows_ = (name, objs) => real(name, name === 'Trash' ? objs.slice(0, 1) : objs);
  const r = call('deleteAlbum', { token, id: albums.a1.id });
  g.ctx.appendRows_ = real;
  assert.equal(r.ok, false);
  assert.deepEqual(snap(), before);
  assert.equal(rows('Trash').length, 0);
});
