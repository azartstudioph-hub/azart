// Видача електронних фото: звіряння папок Google Диска із замовленнями, надсилання посилань,
// сторінка клієнта за особистим посиланням, відкликання.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGas } = require('../dev/gas-emulator.js');
const { seed } = require('../dev/seed.js');
const drive = require('../dev/mock-drive.js');

const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r.error)); return r.data; };
const code = (r) => (r.ok ? 'OK' : r.error.code);
const FOLDER = 'https://drive.google.com/drive/folders/DEMO_DIGITAL?usp=sharing';

// Drive API вимкнено для проєкту скрипта — так відповідає Google
const apiOff = () => ({ getResponseCode: () => 403, getContentText: () => JSON.stringify({ error: { code: 403, errors: [{ reason: 'accessNotConfigured' }], message: 'Google Drive API has not been used in project 123 before or it is disabled.' } }) });

function env({ driveApiOff = false } = {}) {
  drive.reset();
  const g = createGas({ props: { GOOGLE_CLIENT_ID: 'dev-client-id' }, fetch: driveApiOff ? apiOff : drive.ownerFetch, driveNodes: drive.NODES });
  const { token, albums } = seed(g);
  const call = (action, p = {}) => g.post({ action, ...p });
  // батьки з акаунтами та їхні замовлення в бланку «Новорічне свято» (Сад 7)
  const users = {};
  const reg = (name, group, phone) => {
    const u = ok(call('userRegister', { profile: { name, phone, email: '', kindergarten: 'Сад 7', groupName: group }, password: 'pass-word-1' }));
    users[name] = u;
    return u;
  };
  const order = (u, name, groupName, format, extra = {}) => ok(call('createOrder', {
    utoken: u ? u.token : undefined, requestId: 'r' + Math.random().toString(36).slice(2, 16) + 'xxxx',
    order: { albumId: albums.a1.id, groupFolderId: 'DEMO_G' + groupName.replace(/\D/g, ''), groupName, clientName: name, phone: '0501234567', comment: '', items: [{ photoNumber: 'IMG_5301.JPG', photoType: 'На фоні', photoSize: format === 'Електронні' ? '' : '10x15', photoFormat: format, count: 1 }], ...extra }
  }));
  return { g, call, token, albums, users, reg, order };
}

test('звіряння імен: описки, порядок слів, ініціали, апострофи', () => {
  const { g } = env();
  const sim = (a, b) => g.run('matchLevel_', g.run('nameSim_', a, b));
  assert.equal(sim('Коваленко Олена', 'коваленко  олена'), 'exact');
  assert.equal(sim('Олена Коваленко', 'Коваленко Олена'), 'exact');
  assert.equal(sim("Мар'яна Д'яченко", 'Марʼяна Дʼяченко'), 'exact');
  assert.equal(sim('Коваленко Олена', 'Коваленко Алена'), 'likely');          // описка
  assert.equal(sim('Коваленко О.', 'Коваленко Олена'), 'likely');             // ініціал
  assert.equal(sim('Коваленко Олена Петрівна', 'Коваленко Олена'), 'likely'); // по батькові
  assert.equal(sim('Коваленко', 'Коваленко Олена'), 'weak');                  // лише прізвище
  assert.equal(sim('Коваленко Олена', 'Коваленко Марія'), '');                // інша людина
  assert.equal(sim('Шевченко Андрій', 'Коваленко Олена'), '');
  assert.equal(g.run('groupNum_', 'Група 05'), '5');
  assert.equal(g.run('groupNum_', '3 група'), '3');
  assert.equal(g.run('driveFolderId_', FOLDER), 'DEMO_DIGITAL');
});

test('перевірка папки: збіги, папки без замовлень, замовлення без папок, попередження', () => {
  const { call, token, albums } = env();
  const d = ok(call('deliveryScan', { token, albumId: albums.a1.id, folder: FOLDER }));
  assert.equal(d.root.name, 'Електронні фото — Новорічне свято');
  assert.deepEqual(d.groups.map((x) => x.num), ['1', '2', '3']);
  const by = Object.fromEntries(d.folders.map((f) => [f.name, f]));
  const ord = Object.fromEntries(d.orders.map((o) => [o.clientName, o]));
  assert.equal(by['Коваленко Олена'].level, 'exact');
  assert.deepEqual(by['Коваленко Олена'].orderIds, [ord['Коваленко Олена'].id]);
  assert.equal(by['Коваленко Олена'].count, 5);
  assert.equal(by['бондаренко  марія'].level, 'exact');                // інший регістр і пробіли
  assert.equal(by['Петренко Ігор'].level, '');                           // замовлення немає
  assert.equal(by['Іваненко Ольга'].count, 0);
  assert.equal(ord['Коваленко Олена'].digital, true);
  assert.equal(ord['Шевченко Андрій'].digital, true);                    // друковані + електронні
  assert.ok(d.warnings.some((w) => /поза папками/.test(w) && /Група 2/.test(w)));
  // папку збережено — повторна перевірка без посилання
  assert.equal(ok(call('deliveryScan', { token, albumId: albums.a1.id })).root.id, 'DEMO_DIGITAL');
  // лише адміністратор
  assert.equal(code(call('deliveryScan', { albumId: albums.a1.id, folder: FOLDER })), 'UNAUTHORIZED');
  assert.equal(code(call('deliveryScan', { token, albumId: albums.a1.id, folder: 'не посилання' })), 'BAD_REQUEST');
  assert.equal(code(call('deliveryScan', { token, albumId: albums.a1.id, folder: 'https://drive.google.com/drive/folders/NO_SUCH_FOLDER_1' })), 'NOT_FOUND');
});

test('надсилання: сповіщення з особистим посиланням, сторінка клієнта, повтор, відкликання', () => {
  const { g, call, token, albums, reg, order } = env();
  const olena = reg('Коваленко Олена', '1', '0681110001');
  const ivan = reg('Петренко Ігор', '1', '0681110002');
  const mine = order(olena, 'Коваленко Олена', 'Група 1', 'Електронні');
  order(ivan, 'Петренко Ігор', 'Група 1', 'Друковані');                // без електронних — але папка є

  const d = ok(call('deliveryScan', { token, albumId: albums.a1.id, folder: FOLDER }));
  const f = (name) => d.folders.find((x) => x.name === name);
  // у Олени два замовлення з однаковим ім'ям (з seed і з акаунта) — обидва до її папки
  assert.equal(f('Коваленко Олена').orderIds.length, 2);
  assert.ok(f('Коваленко Олена').orderIds.includes(mine.id));

  // папка без фото — лише з дозволом
  const empty = { folderId: f('Іваненко Ольга').id, orderIds: [f('Коваленко Олена').orderIds[0]] };
  assert.equal(code(call('deliverySend', { token, albumId: albums.a1.id, pairs: [empty] })), 'EMPTY_FOLDERS');
  // чужа папка (не з папки бланка) — ні
  assert.equal(code(call('deliverySend', { token, albumId: albums.a1.id, pairs: [{ folderId: 'DEMO_G1', orderIds: [mine.id] }] })), 'BAD_REQUEST');

  const s = ok(call('deliverySend', { token, albumId: albums.a1.id, pairs: [{ folderId: f('Коваленко Олена').id, orderIds: f('Коваленко Олена').orderIds }, { folderId: f('Петренко Ігор').id, orderIds: [d.orders.find((o) => o.clientName === 'Петренко Ігор').id] }] }));
  assert.equal(s.sent, 2);            // Олена (з акаунта) і Ігор
  assert.equal(s.noAccount, 1);       // замовлення з seed без акаунта — посилання є, сповіщення немає
  assert.ok(s.results.every((r) => /^photos\.html\?k=[a-f0-9]{32}$/.test(r.link)));
  // папки відкрито для перегляду за посиланням — лише папки клієнтів
  assert.equal(drive.NODES.get(f('Коваленко Олена').id).shared, true);
  assert.ok(!drive.NODES.get('DEMO_DIGITAL').shared && !drive.NODES.get('DEMO_DG1').shared);

  // сповіщення в Олени
  const inbox = ok(call('notifList', { utoken: olena.token })).items;
  const n = inbox.find((x) => x.type === 'photos');
  assert.ok(n, 'є сповіщення про фото');
  assert.match(n.title, /електронні фото/);
  const link = s.results.find((r) => r.orderId === mine.id).link;
  assert.equal(n.link, link);

  // сторінка клієнта
  const k = link.split('k=')[1];
  const page = ok(call('deliveryGet', { k }));
  assert.equal(page.folderId, f('Коваленко Олена').id);
  assert.equal(page.clientName, 'Коваленко Олена');
  assert.equal(page.count, 5);
  assert.equal(page.title, 'Новорічне свято');
  assert.equal(code(call('deliveryGet', { k: 'a'.repeat(32) })), 'NOT_FOUND');
  assert.equal(code(call('deliveryGet', { k: 'zzz' })), 'NOT_FOUND');
  // відкриття рахуються
  const again = ok(call('deliveryScan', { token, albumId: albums.a1.id }));
  const so = again.orders.find((o) => o.id === mine.id).sent;
  assert.equal(so.opens, 1);
  assert.ok(so.openedAt);

  // посилання видно у власному замовленні
  assert.equal(ok(call('getOrder', { id: mine.id, utoken: olena.token })).order.photosLink, link);
  assert.equal(ok(call('getOrder', { id: mine.id })).order.photosLink, undefined);

  // повторне надсилання без resend пропускається; з resend — те саме посилання, нове сповіщення
  const pair = [{ folderId: f('Коваленко Олена').id, orderIds: [mine.id] }];
  assert.equal(ok(call('deliverySend', { token, albumId: albums.a1.id, pairs: pair })).skipped, 1);
  const r2 = ok(call('deliverySend', { token, albumId: albums.a1.id, pairs: pair, resend: true }));
  assert.equal(r2.sent, 1);
  assert.equal(r2.results[0].link, link);
  assert.equal(ok(call('notifList', { utoken: olena.token })).items.filter((x) => x.type === 'photos').length, 2);

  // відкликання: посилання не діє; папку закрито, якщо її більше ніхто не отримує
  const seedOrder = f('Коваленко Олена').orderIds.find((id) => id !== mine.id);
  assert.equal(ok(call('deliveryRevoke', { token, albumId: albums.a1.id, orderId: mine.id })).closed, false);  // ще отримує seed-замовлення
  assert.equal(code(call('deliveryGet', { k })), 'REVOKED');
  assert.equal(ok(call('deliveryRevoke', { token, albumId: albums.a1.id, orderId: seedOrder })).closed, true);
  assert.equal(drive.NODES.get(f('Коваленко Олена').id).shared, false);
  assert.equal(code(call('deliveryRevoke', { token, albumId: albums.a1.id, orderId: seedOrder })), 'NOT_FOUND');
  assert.equal(code(call('deliveryRevoke', { albumId: albums.a1.id, orderId: seedOrder })), 'UNAUTHORIZED');
  void g;
});

test('одне замовлення — не до двох папок; папка в іншій групі позначається', () => {
  const { g } = env();
  const folders = [
    { id: 'f1', name: 'Коваленко Олена', groupNum: '1' },
    { id: 'f2', name: 'Коваленко О.', groupNum: '1' },
    { id: 'f3', name: 'Бондаренко Марія', groupNum: '3' }
  ];
  const orders = [
    { id: 'o1', clientName: 'Коваленко Олена', groupNum: '1', digital: true },
    { id: 'o2', clientName: 'Бондаренко Марія', groupNum: '2', digital: true }
  ];
  const m = JSON.parse(JSON.stringify(g.run('matchFolders_', folders, orders)));
  assert.deepEqual(m.matches[0].orderIds, ['o1']);
  assert.deepEqual(m.matches[1].orderIds, []);         // слабша папка поступилась
  assert.deepEqual(m.conflicts, [1]);
  assert.deepEqual(m.matches[2].orderIds, ['o2']);
  assert.equal(m.matches[2].otherGroup, true);
});

test('Drive API вимкнено — те саме через DriveApp', () => {
  const { call, token, albums, reg, order } = env({ driveApiOff: true });
  const olena = reg('Коваленко Олена', '1', '0681110003');
  const mine = order(olena, 'Коваленко Олена', 'Група 1', 'Електронні');
  const d = ok(call('deliveryScan', { token, albumId: albums.a1.id, folder: FOLDER }));
  const f = d.folders.find((x) => x.name === 'Коваленко Олена');
  assert.equal(f.count, 5);
  assert.equal(f.level, 'exact');
  assert.ok(d.warnings.some((w) => /поза папками/.test(w)));
  const s = ok(call('deliverySend', { token, albumId: albums.a1.id, pairs: [{ folderId: f.id, orderIds: [mine.id] }] }));
  assert.equal(s.sent, 1);
  assert.equal(drive.NODES.get(f.id).shared, true);
  assert.equal(ok(call('deliveryRevoke', { token, albumId: albums.a1.id, orderId: mine.id })).closed, true);
  assert.equal(drive.NODES.get(f.id).shared, false);
  assert.equal(code(call('deliveryScan', { token, albumId: albums.a1.id, folder: 'https://drive.google.com/drive/folders/NO_SUCH_FOLDER_1' })), 'NOT_FOUND');
});

test('папки від сортувальника: «Друк …» пропускається, «Електронні фото + …» розгортається, підпапки клієнта рахуються', () => {
  for (const driveApiOff of [false, true]) {
    const { g, call, token, albums, reg, order } = env({ driveApiOff });
    const olena = reg('Коваленко Олена', '1', '0681110004');
    order(olena, 'Коваленко Олена', 'Група 1', 'Друковані + електронні');
    const d = ok(call('deliveryScan', { token, albumId: albums.a1.id, folder: 'https://drive.google.com/drive/folders/DEMO_SORTED' }));
    assert.deepEqual(d.folders.map((f) => f.name).sort(), ['Коваленко Олена', 'Шевченко Андрій'], String(driveApiOff));
    const f = d.folders.find((x) => x.name === 'Коваленко Олена');
    assert.equal(f.groupNum, '1');
    assert.equal(f.level, 'exact');
    assert.equal(f.count, 2);            // IMG_8100 (у двох місцях) + IMG_8102 (без копії _2)
    assert.equal(d.warnings.filter((w) => /поза папками/.test(w)).length, 0);
  }
  const { g } = env();
  assert.deepEqual([...g.run('uniquePhotoNames_', ['IMG_1.JPG', 'IMG_1_2.JPG', 'img_1.jpg', 'IMG_2_3.JPG', 'IMG_5.JPG'])].sort(), ['IMG_2_3.JPG', 'IMG_5.JPG', 'img_1.jpg'].sort());
  assert.equal(g.run('isPrintFolder_', 'Друк 10x15'), true);
  assert.equal(g.run('isPrintFolder_', 'Друкарня Ольга'), false);
  assert.equal(g.run('isDigitalBox_', 'Електронні фото + додатковий друк'), true);
});
