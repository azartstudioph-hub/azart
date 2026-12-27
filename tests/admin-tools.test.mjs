// Адмінка: видача (готівка, повернення, «Видано»), нагадування групі, чернетки бланків,
// статистика бланка, попередження, звіти за період і автоматичні звіти, перетин діапазонів.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGas } = require('../dev/gas-emulator.js');
const { seed } = require('../dev/seed.js');
const DAY = 86400000;

function env() {
  const g = createGas();
  const { token, albums } = seed(g);
  const call = (action, p = {}) => g.post({ action, ...p });
  const ok = (r) => { assert.ok(r.ok, JSON.stringify(r.error)); return r.data; };
  let n = 0;
  const order = (extra = {}, utoken) => ok(call('createOrder', {
    utoken, requestId: 'adm' + (++n) + Math.random().toString(36).slice(2, 8) + 'xx',
    order: { albumId: albums.a2.id, clientName: 'Мама Видача', phone: '0501110099', items: [{ photoNumber: '6040.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 2 }], ...extra }
  }));
  return { g, call, ok, token, albums, order };
}

test('видача: «Отримано готівку» записує суму, «Видано» — дату; скасування; лише адміністратору', () => {
  const { call, ok, token, order } = env();
  const o = order();
  assert.equal(call('adminOrderMark', { id: o.id, cash: true }).error.code, 'UNAUTHORIZED');
  let r = ok(call('adminOrderMark', { token, id: o.id, cash: true }));
  assert.equal(r.order.cashAmount, o.totalPrice);
  assert.ok(r.order.cashAt);
  assert.equal(r.order.settle, 0, 'розраховано');
  r = ok(call('adminOrderMark', { token, id: o.id, issued: true }));
  assert.ok(r.order.issuedAt);
  const full = ok(call('getOrder', { token, id: o.id })).order;
  assert.equal(full.cashAmount, o.totalPrice);
  assert.ok(full.issuedAt);
  r = ok(call('adminOrderMark', { token, id: o.id, cash: false, issued: false }));
  assert.equal(r.order.cashAt, '');
  assert.equal(r.order.issuedAt, '');
  assert.equal(r.order.settle, o.totalPrice);
});

test('видача після оплати карткою й зменшення замовлення: «Повернуто» з від\'ємною сумою', () => {
  const { g, call, ok, token, order } = env();
  g.props.LIQPAY_PUBLIC_KEY = 'p'; g.props.LIQPAY_PRIVATE_KEY = 'k';
  ok(call('saveSettings', { token, settings: { cardPayments: 'test' } }));
  const o = order();
  // позначаємо оплаченим (як після LiqPay) і зменшуємо замовлення
  const sh = g.ss.getSheetByName('Orders');
  const hs = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const row = sh.getLastRow();
  sh.getRange(row, hs.indexOf('payStatus') + 1).setValues([['paid']]);
  sh.getRange(row, hs.indexOf('payAmount') + 1).setValues([[o.totalPrice]]);
  ok(call('updateOrder', { token, id: o.id, order: { clientName: 'Мама Видача', phone: '0501110099', items: [{ photoNumber: '6040.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 1 }] } }));
  const before = ok(call('getOrder', { token, id: o.id })).order;
  assert.equal(before.settle, -o.totalPrice / 2, 'повернути половину');
  const r = ok(call('adminOrderMark', { token, id: o.id, cash: true }));
  assert.equal(r.order.cashAmount, -o.totalPrice / 2);
  assert.equal(r.order.settle, 0);
});

test('нагадати групі тим, хто не замовив: рахує, надсилає, не повторює щохвилини', () => {
  const { call, ok, token, albums } = env();
  const mk = (name, phone, group) => ok(call('userRegister', { profile: { name, phone, email: '', kindergarten: 'Сад 7', groupName: group }, password: 'secret-pass-1' }));
  const a = mk('Мама Один', '0631000001', '1');
  mk('Мама Два', '0631000002', '1');
  mk('Мама Інша', '0631000003', '2');
  ok(call('createOrder', { utoken: a.token, requestId: 'remind1xxxxx', order: { albumId: albums.a1.id, groupFolderId: 'DEMO_G1', groupName: 'Група 1', clientName: 'Мама Один', phone: '0631000001', items: [{ photoNumber: 'IMG_5301.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 1 }] } }));
  assert.equal(ok(call('adminRemindGroup', { token, albumId: albums.a1.id, groupName: 'Група 1', dryRun: true })).count, 1);
  const r = ok(call('adminRemindGroup', { token, albumId: albums.a1.id, groupName: 'Група 1' }));
  assert.equal(r.sent, 1);
  // повторне натискання в той самий день — той самий ключ, без дубля
  assert.equal(ok(call('adminRemindGroup', { token, albumId: albums.a1.id, groupName: 'Група 1' })).sent, 0);
});

test('чернетка бланка: батьки не бачать і не замовляють; «Опублікувати» показує й сповіщає', () => {
  const { g, call, ok, token } = env();
  const u = ok(call('userRegister', { profile: { name: 'Мама Чернетка', phone: '0631000011', email: '', kindergarten: 'Сад 7', groupName: '1' }, password: 'secret-pass-1' }));
  const d = new Date(g.clock.t + 9 * DAY).toISOString().slice(0, 10);
  const al = ok(call('saveAlbum', { token, notify: true, album: { title: 'Ще не готово', kindergarten: 'Сад 7', types: ['Репортаж'], sizes: ['10x15'], formats: ['Друковані'], deadline: d, draft: true } })).album;
  assert.equal(al.draft, true);
  assert.equal(ok(call('notifList', { utoken: u.token })).items.filter((n) => /Ще не готово/.test(n.title)).length, 0, 'чернетка не сповіщає');
  assert.ok(!ok(call('listAlbums', { kindergarten: 'Сад 7' })).albums.some((a) => a.id === al.id), 'батьки не бачать');
  assert.ok(ok(call('listAlbums', { token, kindergarten: 'Сад 7' })).albums.some((a) => a.id === al.id), 'адміністратор бачить');
  assert.equal(call('getAlbum', { id: al.id }).error.code, 'NOT_FOUND');
  const tryOrder = call('createOrder', { requestId: 'draft1xxxxxx', order: { albumId: al.id, clientName: 'X', phone: '0501112233', items: [{ photoNumber: '1.JPG', photoType: 'Репортаж', photoSize: '10x15', photoFormat: 'Друковані', count: 1 }] } });
  assert.equal(tryOrder.error.code, 'NOT_FOUND');
  const pub = ok(call('publishAlbum', { token, id: al.id, notify: true }));
  assert.equal(pub.album.draft, false);
  assert.equal(pub.notified, 1);
  assert.ok(ok(call('listAlbums', { kindergarten: 'Сад 7' })).albums.some((a) => a.id === al.id));
});

test('статистика бланка в адмінці й попередження про дані ФОП', () => {
  const { g, call, ok, token, albums, order } = env();
  const o = order();
  ok(call('adminOrderMark', { token, id: o.id, cash: true, issued: true }));
  order({ clientName: 'Ще Одна' });
  const ov = ok(call('adminOverview', { token }));
  const st = ov.albums.find((a) => a.id === albums.a2.id).stats;
  assert.equal(st.count, 3);
  assert.equal(st.cash, o.totalPrice);
  assert.equal(st.issued, 1);
  assert.ok(st.toCollect > 0);
  assert.ok(!ov.warnings.some((w) => w.code === 'FOP_MISSING'), 'оплата карткою вимкнена — не попереджаємо');
  g.props.LIQPAY_PUBLIC_KEY = 'p'; g.props.LIQPAY_PRIVATE_KEY = 'k';
  ok(call('saveSettings', { token, settings: { cardPayments: 'on' } }));
  const w = ok(call('adminOverview', { token })).warnings;
  assert.ok(w.some((x) => x.code === 'FOP_MISSING' && x.fields.includes('fopName')));
});

test('звіт за період: замовлення, готівка, видача, акаунти, збої; автоматичні звіти за налаштуванням', () => {
  const { g, call, ok, token, order } = env();
  const today = g.run('todayKyiv_');
  const o = order();
  ok(call('adminOrderMark', { token, id: o.id, cash: true, issued: true }));
  g.run('logEvent_', 'error', 'mail', 'Тестовий збій', 'деталі', '');
  const r = ok(call('adminReports', { token, from: today, to: today })).report;
  assert.ok(r.orders.count >= 7, 'замовлення демо-даних і нове');
  assert.equal(r.cash.count, 1);
  assert.equal(r.cash.sum, o.totalPrice);
  assert.equal(r.issued, 1);
  assert.equal(r.events.error, 1);
  assert.match(r.events.list[0].title, /Тестовий збій/);
  assert.equal(call('adminReports', { token, from: today, to: '2020-01-01' }).error.code, 'BAD_REQUEST');

  // щодня за 1 день: наступного ранку з'являється звіт за вчора, непереглянутий
  ok(call('adminSetReports', { token, every: 'daily', days: '1' }));
  g.advance(DAY);
  g.run('reportsDue_');
  g.run('reportsDue_');                           // вдруге того ж дня — не дублюється
  assert.equal(ok(call('adminOverview', { token })).reports, 1);
  const list = ok(call('adminReports', { token }));
  assert.deepEqual(list.settings, { every: 'daily', days: '1' });
  assert.equal(list.reports.length, 1);
  assert.equal(list.reports[0].from, today);
  assert.equal(list.reports[0].data.cash.count, 1);
  assert.equal(ok(call('adminOverview', { token })).reports, 0, 'переглянуто');
  assert.equal(call('adminSetReports', { token, every: 'hourly', days: '1' }).error.code, 'BAD_REQUEST');
});

test('діапазони однієї групи не можуть перетинатися (і на сервері)', () => {
  const { call, token } = env();
  const r = call('saveAlbum', { token, album: { title: 'Перетин', kindergarten: 'Сад 7', types: ['Репортаж', 'На фоні'], sizes: ['10x15'], formats: ['Друковані'], typeRanges: [
    { from: 5300, to: 5499, type: 'На фоні', group: 'Група 1' }, { from: 5400, to: 5600, type: 'Репортаж', group: 'група 1' }] } });
  assert.equal(r.error.code, 'BAD_REQUEST');
  assert.match(r.error.message, /перетинаються/);
});
