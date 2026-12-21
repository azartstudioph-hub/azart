// Окремі кінцеві дати для груп бланка: групи, додані пізніше, приймають замовлення довше.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGas } = require('../dev/gas-emulator.js');
const { seed } = require('../dev/seed.js');

const DAY = 24 * 3600 * 1000;
const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r.error)); return r.data; };
const code = (r) => (r.ok ? 'OK' : r.error.code);
const ymd = (ms) => new Date(ms + 2 * 3600 * 1000).toISOString().slice(0, 10);   // Київ (UTC+2 взимку)
const item = { photoNumber: '6040.JPG', photoType: 'Репортаж', photoSize: '10x15', photoFormat: 'Друковані', count: 1 };

function env() {
  const g = createGas({ props: { GOOGLE_CLIENT_ID: 'dev-client-id' } });
  const { token } = seed(g);
  const call = (action, p = {}) => g.post({ action, ...p });
  const day = (n) => ymd(g.clock.t + n * DAY);
  let n = 0;
  const user = (groupName, extra = {}) => {
    n++;
    return ok(call('userRegister', { profile: { name: 'Мама ' + n, phone: '06722200' + String(10 + n), email: '', kindergarten: 'Сад 7', groupName, ...extra }, password: 'pass-word-1' }));
  };
  const base = () => ({ title: 'Бланк ' + Math.random().toString(36).slice(2, 7), kindergarten: 'Сад 7', types: ['Репортаж'], sizes: ['10x15'], formats: ['Друковані'], driveFolderId: 'DEMO_GROUPS', discountEnabled: false, typeRanges: [] });
  const save = (album, extra = {}) => call('saveAlbum', { token, album, ...extra });
  const order = (albumId, groupName, extra = {}) => call('createOrder', {
    requestId: 'gd' + Math.random().toString(36).slice(2, 12), ...extra,
    order: { albumId, groupFolderId: 'F' + groupName.replace(/\D/g, ''), groupName, clientName: 'Клієнт Групи', phone: '0501112233', items: [item] }
  });
  const inbox = (u) => ok(call('notifList', { utoken: u.token })).items;
  return { g, call, token, day, user, base, save, order, inbox };
}

test('збереження: окремі дати груп перевіряються й чистяться; бланк віддає їх разом зі станом', () => {
  const { save, base, day, call } = env();
  assert.equal(code(save({ ...base(), deadline: day(5), groupDeadlines: [{ group: 'Група 5', deadline: '2026-02-30' }] })), 'BAD_REQUEST');
  const r = ok(save({ ...base(), deadline: day(-1), groupDeadlines: [
    { group: '  Група   5 ', deadline: day(10) },
    { group: 'група 5', deadline: day(20) },          // повтор тієї ж групи — відкидається
    { group: '', deadline: day(3) },                  // без групи — відкидається
    { group: 'Група 6', deadline: day(-3) }
  ] })).album;
  assert.deepEqual(r.groupDeadlines.map((x) => [x.group, x.deadline, x.open]), [['Група 5', day(10), true], ['Група 6', day(-3), false]]);
  assert.equal(r.lastDeadline, day(10));
  assert.equal(r.today, day(0));
  assert.equal(r.open, true, 'бланк відкритий, поки хоч одна група приймає');
  const got = ok(call('getAlbum', { id: r.id })).album;
  assert.deepEqual(got.groupDeadlines.map((x) => x.group), ['Група 5', 'Група 6']);
  assert.ok(ok(call('listAlbums', { kindergarten: 'Сад 7' })).albums.find((a) => a.id === r.id).open);
});

test('замовлення: загальний прийом завершено, а група з окремою датою ще приймає; зміна й сторінка замовлення — за групою', () => {
  const { g, save, base, day, order, call, token } = env();
  const a = ok(save({ ...base(), deadline: day(2), groupDeadlines: [{ group: 'Група 5', deadline: day(12) }] })).album;
  const early = ok(order(a.id, 'Група 1'));
  const late = ok(order(a.id, 'Група 5'));
  // сторінка замовлення бачить дату саме своєї групи
  assert.equal(ok(call('getOrder', { id: early.id, key: early.secret })).album.deadline, day(2));
  assert.equal(ok(call('getOrder', { id: late.id, key: late.secret })).album.deadline, day(12));

  g.advance(5 * DAY);                                                // загальна дата минула
  assert.equal(code(order(a.id, 'Група 1')), 'CLOSED');
  assert.equal(code(order(a.id, ' група  5 ')), 'OK', 'назва групи без урахування регістру й пробілів');
  assert.equal(code(order(a.id, 'Група 1', { token })), 'OK', 'адміністратор може завжди');

  const e = ok(call('getOrder', { id: early.id, key: early.secret }));
  assert.deepEqual([e.order.canEdit, e.album.open], [false, false]);
  const l = ok(call('getOrder', { id: late.id, key: late.secret }));
  assert.deepEqual([l.order.canEdit, l.album.open, l.album.deadline], [true, true, day(7)]);
  const upd = (o) => call('updateOrder', { id: o.id, key: o.secret, order: { albumId: a.id, clientName: 'Клієнт Групи', phone: '0501112233', items: [{ ...item, count: 2 }] } });
  assert.equal(code(upd(early)), 'CLOSED');
  assert.equal(code(upd(late)), 'OK');

  g.advance(8 * DAY);                                                // і окрема дата минула
  assert.equal(code(order(a.id, 'Група 5')), 'CLOSED');
  assert.equal(ok(call('getAlbum', { id: a.id })).album.open, false);
});

test('кабінет: «Змінити» — поки приймає саме група замовлення', () => {
  const { g, save, base, day, order, call, user } = env();
  const u = user('5');
  const a = ok(save({ ...base(), deadline: day(1), groupDeadlines: [{ group: 'Група 5', deadline: day(9) }] })).album;
  ok(order(a.id, 'Група 5', { utoken: u.token }));
  ok(order(a.id, 'Група 2', { utoken: u.token }));
  g.advance(3 * DAY);
  const list = ok(call('myOrders', { utoken: u.token })).orders;
  const by = Object.fromEntries(list.map((o) => [o.groupName, !!o.editLink]));
  assert.deepEqual(by, { 'Група 5': true, 'Група 2': false });
});

test('нагадування: кожному за датою його групи', () => {
  const { g, save, base, day, user, inbox } = env();
  const g1 = user('1'), g5 = user('5'), g9 = user('9');
  save({ ...base(), title: 'Ялинка', deadline: day(3), groupDeadlines: [{ group: 'Група 5', deadline: day(13) }] });
  g.run('dailyNotifications');
  const dl = (u) => inbox(u).filter((x) => x.type === 'deadline');
  assert.equal(dl(g1).length, 1);
  assert.match(dl(g1)[0].body, new RegExp(`до ${Number(day(3).slice(8))} `));
  assert.equal(dl(g9).length, 1, 'група без окремої дати — за загальною датою');
  assert.equal(dl(g5).length, 0, 'у групи 5 ще 13 днів');
  g.advance(10 * DAY);
  g.run('dailyNotifications');
  assert.equal(dl(g5).length, 1);
  assert.match(dl(g5)[0].body, /^«Ялинка» — замовлення приймаються до \d+ [а-яіїєґ]+\. Лишилось 3 дні\.$/);
  assert.equal(dl(g1).length, 1, 'дата групи 1 уже минула — нових нагадувань немає');
});

test('новий бланк: у сповіщенні — дата групи користувача', () => {
  const { save, base, day, user, inbox } = env();
  const g1 = user('1'), g5 = user('5');
  const r = ok(save({ ...base(), title: 'Весна', deadline: day(4), groupDeadlines: [{ group: 'Група 5', deadline: day(15) }] }, { notify: true }));
  assert.equal(r.notified, 2);
  const date = (d) => new RegExp(`приймаються до ${Number(d.slice(8))} `);
  assert.match(inbox(g1)[0].body, date(day(4)));
  assert.match(inbox(g5)[0].body, date(day(15)));
});

test('нова окрема дата групи — сповіщення батькам цієї групи (за галочкою), без повторів', () => {
  const { save, base, day, user, inbox, order } = env();
  const g1 = user('1'), g5 = user('5'), g6 = user('6'), g5done = user('5');
  const a = ok(save({ ...base(), title: 'Осінь', deadline: day(3) })).album;
  ok(order(a.id, 'Група 5', { utoken: g5done.token }));
  const edit = (groupDeadlines, notifyGroups = true) => ok(save({ ...base(), title: 'Осінь', id: a.id, deadline: day(3), groupDeadlines }, { notifyGroups }));
  // без галочки — тихо
  assert.equal(edit([{ group: 'Група 6', deadline: day(9) }], false).groupNotified, undefined);
  assert.equal(inbox(g6).length, 0);
  // група 5 — нова дата; група 6 — без змін (не сповіщаємо вдруге)
  const r = edit([{ group: 'Група 5', deadline: day(10) }, { group: 'Група 6', deadline: day(9) }]);
  assert.equal(r.groupNotified, 1);
  const n = inbox(g5);
  assert.equal(n.length, 1);
  assert.equal(n[0].title, 'Прийом замовлень: Осінь');
  assert.match(n[0].body, new RegExp(`^Для групи 5 замовлення приймаються до ${Number(day(10).slice(8))} [а-яіїєґ]+\\.$`));
  assert.equal(n[0].link, `blanks.html?album=${a.id}`);
  assert.equal(inbox(g1).length, 0);
  assert.equal(inbox(g6).length, 0);
  assert.equal(inbox(g5done).length, 0, 'вже замовив — не турбуємо');
  // те саме ще раз — без повторів; подовжили — нове сповіщення
  assert.equal(edit([{ group: 'Група 5', deadline: day(10) }, { group: 'Група 6', deadline: day(9) }]).groupNotified, 0);
  assert.equal(edit([{ group: 'Група 5', deadline: day(12) }, { group: 'Група 6', deadline: day(9) }]).groupNotified, 1);
  assert.equal(inbox(g5).length, 2);
});

test('архів: бланк не архівується, поки хоч одна група приймає замовлення', () => {
  const { g, save, base, day, call, token } = env();
  const a = ok(save({ ...base(), deadline: day(1), groupDeadlines: [{ group: 'Група 7', deadline: day(30) }] })).album;
  g.advance(20 * DAY);
  const r = call('archiveAlbums', { token, ids: [a.id] });
  assert.equal(code(r), 'NOT_READY');
  assert.match(r.error.message, /ще приймає замовлення/);
});
