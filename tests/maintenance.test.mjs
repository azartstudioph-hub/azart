// Обслуговування: видалення рядків без перезапису аркуша, кеш читань у межах запиту,
// сповіщення одним записом, версія сервера, імпорт із Wix прибрано.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { createGas } = require('../dev/gas-emulator.js');
const { seed } = require('../dev/seed.js');
const { SERVER_VERSION, serverOutdated } = await import('../assets/js/version.js');

function env() {
  const g = createGas();
  const s = seed(g);
  const ok = (r) => { assert.ok(r.ok, JSON.stringify(r.error)); return r.data; };
  return { g, ok, ...s };
}
const tab = (g, name) => g.ss.getSheetByName(name);
const setCell = (sh, r, c, v) => sh.getRange(r, c).setValues([[v]]);
const getCell = (sh, r, c) => sh.getRange(r, c).getValues()[0][0];
const plain = (x) => JSON.parse(JSON.stringify(x));
const col = (sh, header) => {
  const hs = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  return hs.indexOf(header) + 1;
};

test('deleteWhere_: видаляє саме рядки (знизу вгору), ваша колонка поруч лишається при своєму рядку', () => {
  const { g } = env();
  const sh = tab(g, 'Notifications');
  g.run('withLock_', () => g.run('appendRows_', 'Notifications', ['a', 'b', 'c', 'd', 'e', 'f'].map((k, i) => ({
    id: 'n' + k, userId: 'u' + (i % 2), type: 'info', title: k, body: '', link: '', key: 'k' + k, createdAt: '2026-01-0' + (i + 1), readAt: '', sent: 'y'
  }))));
  // власна колонка фотографа праворуч від даних (нотатка до рядка)
  sh.insertColumnsAfter(sh.getMaxColumns(), 2);
  const extra = sh.getMaxColumns();
  const titles = () => sh.getRange(2, col(sh, 'title'), sh.getLastRow() - 1, 1).getValues().map((r) => r[0]);
  titles().forEach((tt, i) => setCell(sh, i + 2, extra, 'нотатка ' + tt));
  const before = sh.getMaxRows();

  const n = g.run('withLock_', () => g.run('deleteWhere_', 'Notifications', (o) => o.userId === 'u0'));
  assert.equal(n, 3);
  assert.deepEqual(plain(titles()), ['b', 'd', 'f']);
  assert.deepEqual(titles().map((_, i) => getCell(sh, i + 2, extra)), ['нотатка b', 'нотатка d', 'нотатка f'],
    'нотатки рухаються разом зі своїми рядками');
  assert.equal(sh.getMaxRows(), before - 3, 'рядки видалено, а не очищено');
});

test('deleteWhere_: можна видалити всі рядки, навіть коли під заголовком немає порожніх', () => {
  const { g } = env();
  const sh = tab(g, 'Notifications');
  g.run('withLock_', () => g.run('deleteWhere_', 'Notifications', () => true));
  g.run('withLock_', () => g.run('appendRows_', 'Notifications', [1, 2, 3].map((i) => ({
    id: 'x' + i, userId: 'u', type: 'info', title: 't' + i, body: '', link: '', key: '', createdAt: '2026-01-01', readAt: '', sent: ''
  }))));
  // таблиця без запасних рядків: останній рядок даних = останній рядок аркуша
  sh.deleteRows(5, sh.getMaxRows() - 4);
  assert.equal(sh.getMaxRows(), 4);
  const n = g.run('withLock_', () => g.run('deleteWhere_', 'Notifications', () => true));
  assert.equal(n, 3);
  assert.equal(sh.getLastRow(), 1, 'лишився тільки заголовок');
  assert.equal(g.run('readAll_', 'Notifications').length, 0);
});

test('кеш читань: у межах запиту аркуш читається раз, після запису — знову свіжий; між запитами нічого не тримається', () => {
  const { g, ok, token, albums } = env();
  ok(g.post({ action: 'listOrdersFull', token, albumId: albums.a1.id }));
  // між запитами: зміна в таблиці вручну видна на сайті не пізніше ніж за хвилину (короткий кеш списку свят)
  const sh = tab(g, 'Albums');
  const titleCol = col(sh, 'title');
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues();
  const idCol = col(sh, 'id');
  const r = rows.findIndex((x) => x[idCol - 1] === albums.a1.id) + 2;
  ok(g.post({ action: 'getAlbum', id: albums.a1.id }));          // список свят потрапив у кеш
  setCell(sh, r, titleCol, 'Змінено вручну');
  g.advance(61000);
  const a = ok(g.post({ action: 'getAlbum', token, id: albums.a1.id })).album;
  assert.equal(a.title, 'Змінено вручну');
  // зміна через сайт — видно одразу (кеш скидається)
  const saved = ok(g.post({ action: 'saveAlbum', token, album: { ...JSON.parse(JSON.stringify(a)), title: 'Через сайт' } })).album;
  assert.equal(saved.title, 'Через сайт');
  assert.equal(ok(g.post({ action: 'getAlbum', id: albums.a1.id })).album.title, 'Через сайт');

  // у межах одного виклику: після writeRow_ readAll_ бачить нове значення
  g.run('withMemo_', () => {
    const one = g.run('readAll_', 'Albums').find((x) => x.id === albums.a1.id);
    one.title = 'Ще раз';
    g.run('withLock_', () => g.run('writeRow_', 'Albums', one));
    const again = g.run('readAll_', 'Albums').find((x) => x.id === albums.a1.id);
    assert.equal(again.title, 'Ще раз');
    // нові об'єкти щоразу: зміна однієї копії не псує іншу
    again.title = 'локально';
    assert.equal(g.run('readAll_', 'Albums').find((x) => x.id === albums.a1.id).title, 'Ще раз');
  });
});

test('кеш між запитами: список свят не читає таблицю щоразу; архівна таблиця його не чіпає', () => {
  const { g, ok } = env();
  const albumsTab = tab(g, 'Albums');
  ok(g.post({ action: 'listAlbums' }));
  const r0 = albumsTab.calls;
  for (let i = 0; i < 5; i++) ok(g.post({ action: 'listAlbums' }));
  assert.equal(albumsTab.calls, r0, 'п\'ять відкриттів головної — жодного читання аркуша');
  g.advance(61000);
  ok(g.post({ action: 'listAlbums' }));
  assert.equal(albumsTab.calls, r0 + 1, 'через хвилину — знову з таблиці');
});

test('кеш читань: замок завжди читає свіже (інший запит міг записати між читаннями)', () => {
  const { g, albums } = env();
  const sh = tab(g, 'Albums');
  g.run('withMemo_', () => {
    g.run('readAll_', 'Albums');                       // прочитали й закешували
    const titleCol = col(sh, 'title');
    setCell(sh, 2, titleCol, 'Записав інший запит');
    const inLock = g.run('withLock_', () => g.run('readAll_', 'Albums'));
    assert.equal(inLock[0].title, 'Записав інший запит');
  });
  assert.ok(albums.a1.id);
});

test('notifyMany_: різні сповіщення одним записом, повтор із тим самим ключем не дублюється', () => {
  const { g } = env();
  const users = [1, 2, 3].map((i) => ({ id: 'mu' + i, status: 'active', notify: {} }));
  const mk = (u, i) => ({ user: u, n: { type: 'photos', title: 'Фото ' + i, body: 'b', link: 'photos.html?k=' + i, key: 'ph:test:' + i } });
  const before = g.run('readAll_', 'Notifications').length;
  assert.equal(g.run('notifyMany_', users.map(mk), { force: true, deliver: false }), 3);
  assert.equal(g.run('notifyMany_', users.map(mk), { force: true, deliver: false }), 0, 'ключі вже були');
  const rows = g.run('readAll_', 'Notifications').slice(before);
  assert.deepEqual(plain(rows.map((r) => r.userId)), ['mu1', 'mu2', 'mu3']);
  assert.deepEqual(plain(rows.map((r) => r.link)), ['photos.html?k=0', 'photos.html?k=1', 'photos.html?k=2']);
});

test('версія: сервер і сайт мають ту саму дату; адмінка отримує версію сервера', () => {
  const { g, ok, token } = env();
  const cfg = fs.readFileSync(path.join(ROOT, 'backend/Config.gs'), 'utf8');
  const m = cfg.match(/VERSION: '([^']+)'/);
  assert.equal(m[1], SERVER_VERSION, 'AZART.VERSION у Config.gs = SERVER_VERSION у assets/js/version.js');
  assert.equal(ok(g.post({ action: 'adminOverview', token })).version, SERVER_VERSION);
  assert.equal(serverOutdated(SERVER_VERSION), false);
  assert.equal(serverOutdated('1.0.0'), true, 'стара схема версій');
  assert.equal(serverOutdated(''), true);
  assert.equal(serverOutdated('2000.01.01'), true);
  assert.equal(serverOutdated('2999.01.01'), false, 'сервер новіший за сайт — не страшно');
});

test('імпорт із Wix прибрано повністю', () => {
  const { g, token } = env();
  for (const action of ['importData', 'migrateWixPhotos']) {
    const r = g.post({ action, token, data: {} });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'BAD_REQUEST');
  }
  for (const f of ['import.html', 'assets/js/wix-import.js', 'assets/js/pages/import.js']) {
    assert.equal(fs.existsSync(path.join(ROOT, f)), false, f);
  }
  const uk = fs.readFileSync(path.join(ROOT, 'assets/js/lang/uk.js'), 'utf8');
  assert.doesNotMatch(uk, /"imp\./);
  // фото груп для демо-даних і далі є
  assert.equal(g.run('readAll_', 'GroupPhotos').length, 6);
});

test('новий аркуш створюють два запити водночас: другий бере готовий, без помилки', () => {
  const { g, ok, token } = env();
  const trash = g.ss.getSheetByName('Trash');
  if (trash) g.ss.deleteSheet(trash);
  // інший запит створив аркуш (ще без заголовків), а цей пам'ятає, що аркуша немає
  g.ss.insertSheet('Trash');
  const real = g.ss.getSheetByName.bind(g.ss);
  let stale = 1;
  g.ss.getSheetByName = (n) => (n === 'Trash' && stale-- > 0 ? null : real(n));
  const ov = ok(g.post({ action: 'adminOverview', token }));
  assert.deepEqual(plain(ov.trash), []);
  assert.equal(ov.warnings.some((w) => w.code === 'RECENT_ERRORS'), false);
  assert.equal(g.ss.getSheets().filter((s) => s.getName() === 'Trash').length, 1);
  // аркуш придатний до роботи: заголовки на місці, без повторів
  const sh = real('Trash');
  const heads = plain(sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0]).filter(Boolean);
  assert.deepEqual(heads, ['id', 'batch', 'at', 'kind', 'ref', 'info', 'sheet', 'count', 'rows']);
});

test('попередження про збої зникає, коли «Звіти» переглянуто, і з\'являється знову лише для нового збою', () => {
  const { g, ok, token } = env();
  const errors = () => ok(g.post({ action: 'adminOverview', token })).warnings.filter((w) => w.code === 'RECENT_ERRORS').map((w) => w.count);
  g.run('logEvent_', 'error', 'api', 'Перший збій', '', '');
  assert.deepEqual(plain(errors()), [1]);
  g.advance(5000);
  ok(g.post({ action: 'adminReports', token }));
  assert.deepEqual(plain(errors()), []);
  g.advance(5000);
  g.run('logEvent_', 'error', 'api', 'Другий збій', '', '');
  assert.deepEqual(plain(errors()), [1], 'лише новий');
});
