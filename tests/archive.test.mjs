// Запобіжники бази даних: аркуші без зайвих клітинок, стискання, заповненість, попередження,
// архів старих бланків в окремому файлі (і назад), посилання клієнтів після перенесення.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGas } = require('../dev/gas-emulator.js');
const { seed } = require('../dev/seed.js');
const drive = require('../dev/mock-drive.js');

const DAY = 86400000;
const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r.error)); return r.data; };
const code = (r) => (r.ok ? 'OK' : r.error.code);
const plain = (x) => JSON.parse(JSON.stringify(x));

function env(opts = {}) {
  drive.reset();
  const g = createGas({ props: { GOOGLE_CLIENT_ID: 'dev-client-id' }, fetch: drive.ownerFetch, driveNodes: drive.NODES, ...opts });
  const { token, albums } = seed(g);
  const call = (action, p = {}) => g.post({ action, ...p });
  return { g, call, token, albums };
}
const sheet = (ss, name) => ss.getSheetByName(name);
const archiveSs = (g) => g.spreadsheets.get(JSON.parse(g.props.ARCHIVE_FILES).slice(-1)[0]);

test('нові аркуші — лише потрібні колонки; бракує колонки — додається', () => {
  const { g } = env();
  assert.equal(sheet(g.ss, 'Orders').getMaxColumns(), 20);
  assert.equal(sheet(g.ss, 'OrderItems').getMaxColumns(), 9);
  // старий аркуш без колонки archivedAt і без вільних колонок — колонка дописується
  const al = sheet(g.ss, 'Albums');
  al.deleteColumns(al.getMaxColumns(), 1);
  g.ctx.DB_.headers = {};
  assert.equal(g.run('readAll_', 'Albums').length, 4);
  g.ctx.DB_.headers = {};
  g.run('headers_', al, 'Albums');
  assert.equal(al.getRange(1, 13).getValues()[0][0], 'archivedAt');
});

test('стискання: зайві колонки й порожні рядки прибираються, дані й власні колонки — ні', () => {
  const { g, call, albums } = env();
  const items = sheet(g.ss, 'OrderItems');
  items.insertColumnsAfter(9, 17);                       // як у старих таблицях: 26 колонок
  items.insertRowsAfter(items.getMaxRows(), 5000);
  items.getRange(1, 12).setValues([['моя примітка']]);  // власна колонка адміністратора
  items.getRange(2, 12).setValues([['перевірено']]);
  const before = g.run('readAll_', 'OrderItems').length;
  const freed = g.run('compactSheets_');
  assert.ok(freed > 100000, String(freed));
  assert.equal(items.getMaxColumns(), 12);
  assert.ok(items.getMaxRows() <= items.getLastRow() + 200);
  assert.equal(g.run('readAll_', 'OrderItems').length, before);
  assert.equal(items.getRange(2, 12).getValues()[0][0], 'перевірено');
  // після стискання запис працює як і раніше
  ok(call('createOrder', { requestId: 'cmp-' + crypto.randomUUID(), order: { albumId: albums.a2.id, clientName: 'Нове Замовлення', phone: '0501234567', items: [{ photoNumber: '6040.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 1 }] } }));
});

test('заповненість: відсоток, попередження в адмінці й лист адміністратору не частіше ніж раз на 2 тижні', () => {
  const { g, call, token } = env();
  g.run('forgetUsage_');                                 // підрахунок кешується на 10 хвилин
  const o = ok(call('adminOverview', { token }));
  assert.equal(o.db.warn, '');
  assert.ok(o.db.percent < 1);
  assert.equal(o.db.orders, 6);
  g.ctx.STORE.CELL_LIMIT = 1000;                        // маленький ліміт, щоб таблиця «заповнилась»
  g.run('dailyNotifications');
  let u = ok(call('adminOverview', { token })).db;
  assert.equal(u.warn, 'full');
  assert.equal(g.mails.length, 1);
  assert.match(g.mails[0].subject, /база даних заповнена на/);
  g.advance(DAY);
  g.run('dailyNotifications');
  assert.equal(g.mails.length, 1, 'наступного дня — без повтору');
  g.advance(15 * DAY);
  g.run('dailyNotifications');
  assert.equal(g.mails.length, 2);
  // багато замовлень — «сайт повільнішає»
  g.ctx.STORE.CELL_LIMIT = 20000000;
  g.ctx.STORE.WARN_ORDERS = 5;
  g.run('forgetUsage_');
  u = ok(call('adminOverview', { token })).db;
  assert.equal(u.warn, 'slow');
});

test('таблиця заповнена: замовлення не зберігається, клієнт бачить зрозумілу помилку, адміністратор — лист', () => {
  const { g, call, albums } = env();
  const orders = sheet(g.ss, 'OrderItems');
  orders.insertRowsAfter = () => { throw new Error('This action would increase the number of cells in the workbook above the limit of 20000000 cells.'); };
  orders.maxRows = orders.getLastRow();
  const before = g.run('readAll_', 'Orders').length;
  const mk = () => call('createOrder', { requestId: 'full-' + crypto.randomUUID(), order: { albumId: albums.a2.id, clientName: 'Тест Ліміт', phone: '0501234567', items: [{ photoNumber: '6040.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 1 }] } });
  const r = mk();
  assert.equal(code(r), 'DB_FULL');
  assert.match(r.error.message, /пізніше/);
  assert.equal(g.run('readAll_', 'Orders').length, before);
  assert.equal(g.mails.length, 1);
  assert.match(g.mails[0].subject, /не зберігаються/);
  assert.equal(code(mk()), 'DB_FULL');
  assert.equal(g.mails.length, 1, 'другий лист — не раніше ніж за 6 годин');
});

test('архів: лише закриті бланки; перенесення, посилання клієнтів, оплата, повернення', () => {
  const { g, call, token, albums } = env();
  // клієнт з електронними фото — щоб перевірити посилання на сторінку фото
  const u = ok(call('userRegister', { profile: { name: 'Коваленко Олена', phone: '0681110003', email: '', kindergarten: 'Сад 7', groupName: '1' }, password: 'pass-word-1' }));
  const mine = ok(call('createOrder', { utoken: u.token, requestId: 'arch-' + crypto.randomUUID(), order: { albumId: albums.a1.id, groupFolderId: 'DEMO_G1', groupName: 'Група 1', clientName: 'Коваленко Олена', phone: '0681110003', comment: '', items: [{ photoNumber: 'IMG_5301.JPG', photoType: 'На фоні', photoSize: '', photoFormat: 'Електронні', count: 1 }] } }));
  ok(call('deliveryScan', { token, albumId: albums.a1.id, folder: 'DEMO_DIGITAL' }));
  const f = ok(call('deliveryScan', { token, albumId: albums.a1.id })).folders.find((x) => x.name === 'Коваленко Олена');
  const link = ok(call('deliverySend', { token, albumId: albums.a1.id, pairs: [{ folderId: f.id, orderIds: f.orderIds }] })).results.find((x) => x.orderId === mine.id).link;
  const k = new URL(link, 'https://x/').searchParams.get('k');

  // бланк ще приймає замовлення / щойно закрився — не можна
  let ov = ok(call('adminOverview', { token }));
  assert.equal(ov.albums.find((a) => a.id === albums.a1.id).archivable, false);
  assert.equal(code(call('archiveAlbums', { token, ids: [albums.a1.id] })), 'NOT_READY');
  g.advance(25 * DAY);                                   // кінець прийому a1 був 7 днів тому
  assert.equal(code(call('archiveAlbums', { token, ids: [albums.a1.id] })), 'NOT_READY');
  g.advance(15 * DAY);
  ov = ok(call('adminOverview', { token }));
  const a1 = ov.albums.find((a) => a.id === albums.a1.id);
  assert.equal(a1.archivable, true);
  assert.ok(a1.idleDays >= 21);
  assert.equal(code(call('archiveAlbums', { ids: [albums.a1.id] })), 'UNAUTHORIZED');

  const r = ok(call('archiveAlbums', { token, ids: [albums.a1.id, albums.a4.id] }));
  assert.equal(r.albums, 2);
  assert.equal(r.orders, 4);
  assert.match(r.archive.name, /архів замовлень/);
  // в основній таблиці — нічого від цих бланків
  ov = ok(call('adminOverview', { token }));
  assert.deepEqual(ov.albums.map((a) => a.title).sort(), ['Випускний', 'Портрети']);
  assert.equal(ov.totals.orders, 3);
  assert.equal(g.run('readAll_', 'Deliveries').length, 0);
  // в архіві — усе, з датою перенесення
  const arch = archiveSs(g);
  const inArch = (name) => plain(g.run('inDb_', arch, () => g.run('readAll_', name)));
  assert.equal(inArch('Albums').length, 2);
  assert.ok(inArch('Albums').every((a) => a.archivedAt));
  assert.equal(inArch('Orders').length, 4);
  assert.equal(inArch('OrderItems').length, 8);
  assert.equal(inArch('Deliveries').length, 2);       // обидва замовлення Коваленко Олени в Групі 1
  assert.equal(code(call('listOrders', { albumId: albums.a1.id })), 'OK');
  assert.equal(call('listOrders', { albumId: albums.a1.id }).data.orders.length, 0);

  // посилання клієнта на замовлення й на фото працюють
  const o = ok(call('getOrder', { id: mine.id, key: mine.secret }));
  assert.equal(o.order.archived, true);
  assert.equal(o.order.items.length, 1);
  assert.equal(o.album.title, 'Новорічне свято');
  assert.equal(o.order.payments.card, false);
  assert.equal(o.order.photosLink, link);
  const ph = ok(call('deliveryGet', { k }));
  assert.equal(ph.clientName, 'Коваленко Олена');
  assert.equal(ph.title, 'Новорічне свято');
  assert.equal(ph.count, 5);
  // оплата, що прийшла після перенесення, записується в архів
  g.run('archiveUpdateOrder_', mine.id, (x) => { x.payStatus = 'paid'; return true; });
  assert.equal(ok(call('getOrder', { id: mine.id, key: mine.secret })).order.paid, true);

  // список архіву
  const list = ok(call('archiveList', { token }));
  assert.equal(list.files.length, 1);
  assert.deepEqual(list.albums.map((a) => [a.title, a.orderCount]).sort(), [['Новорічне свято', 4], ['Осінній ранок (завершено)', 0]]);

  // повернення
  const back = ok(call('archiveRestore', { token, id: albums.a1.id }));
  assert.equal(back.album.title, 'Новорічне свято');
  assert.equal(back.album.orderCount, 4);
  assert.equal(code(call('archiveRestore', { token, id: albums.a1.id })), 'CONFLICT');
  ov = ok(call('adminOverview', { token }));
  assert.equal(ov.totals.orders, 7);
  assert.equal(ok(call('getOrder', { id: mine.id, key: mine.secret })).order.archived, undefined);
  assert.equal(ok(call('getOrder', { id: mine.id, key: mine.secret })).order.paid, true);
  assert.equal(ok(call('deliveryGet', { k })).count, 5);
  assert.equal(inArch('Orders').length, 0);
  assert.equal(inArch('Albums').length, 1);
  assert.equal(g.run('readAll_', 'Albums').find((a) => a.id === albums.a1.id).archivedAt, '');
});

test('архів заповнився — наступні бланки йдуть у новий файл «архів 2»', () => {
  const { g, call, token, albums } = env();
  g.advance(60 * DAY);
  ok(call('archiveAlbums', { token, ids: [albums.a4.id] }));
  g.ctx.STORE.ARCHIVE_FULL_PERCENT = 0.001;
  ok(call('archiveAlbums', { token, ids: [albums.a2.id] }));
  const list = ok(call('archiveList', { token }));
  assert.deepEqual(list.files.map((f) => f.name), ['AZART — архів замовлень', 'AZART — архів замовлень 2']);
  assert.equal(list.albums.length, 2);
  // замовлення з другого файлу теж знаходиться
  const order = g.run('readAll_', 'Orders');
  assert.equal(order.length, 5);
  ok(call('archiveRestore', { token, id: albums.a2.id }));
  assert.equal(ok(call('adminOverview', { token })).totals.orders, 6);
});
