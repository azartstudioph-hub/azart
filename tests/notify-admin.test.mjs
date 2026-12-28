// Власні повідомлення адміністратора, фільтри типів сповіщень, приховування своїх замовлень.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGas } = require('../dev/gas-emulator.js');
const { seed } = require('../dev/seed.js');

const DAY = 24 * 3600 * 1000;
const ok = (r) => { assert.equal(r.ok, true, JSON.stringify(r.error)); return r.data; };
const code = (r) => (r.ok ? 'OK' : r.error.code);
const ymd = (ms) => new Date(ms + 2 * 3600 * 1000).toISOString().slice(0, 10);

function env() {
  const g = createGas({ props: { GOOGLE_CLIENT_ID: 'dev-client-id' } });
  const { token, albums } = seed(g);
  const call = (action, p = {}) => g.post({ action, ...p });
  let n = 0;
  const user = (kg, group = '1', extra = {}) => {
    n++;
    return ok(call('userRegister', { profile: { name: 'Батьки ' + n, phone: '06822200' + String(10 + n), email: '', kindergarten: kg, groupName: group, ...extra }, password: 'pass-word-1' }));
  };
  const inbox = (u) => ok(call('notifList', { utoken: u.token }));
  const album = (extra = {}) => ok(call('saveAlbum', {
    token, notify: true,
    album: { title: 'Бланк ' + (++n), kindergarten: 'Сад 7', types: ['Репортаж'], sizes: ['10x15'], formats: ['Друковані'], deadline: ymd(g.clock.t + 10 * DAY), driveFolderId: 'DEMO_FLAT', discountEnabled: false, typeRanges: [], ...extra }
  }));
  return { g, call, token, albums, user, inbox, album };
}

test('власне повідомлення: усім, садочку, групі, одній людині', () => {
  const { call, token, user, inbox } = env();
  const a = user('Сад 7', '3'), b = user('Сад 7', '5'), c = user('Сад 1', '3');
  const send = (audience, title = 'Привіт') => ok(call('adminNotify', { token, audience, title, body: 'Текст повідомлення', link: 'orders.html' }));

  assert.deepEqual(ok(call('adminNotify', { token, dryRun: true, audience: { kind: 'all' } })), { count: 3, muted: 0 });
  assert.deepEqual(ok(call('adminNotify', { token, dryRun: true, audience: { kind: 'kg', kindergarten: 'Сад 7' } })), { count: 2, muted: 0 });
  assert.deepEqual(ok(call('adminNotify', { token, dryRun: true, audience: { kind: 'group', kindergarten: 'Сад 7', group: '03' } })), { count: 1, muted: 0 });

  assert.equal(send({ kind: 'all' }, 'Усім').sent, 3);
  assert.equal(send({ kind: 'kg', kindergarten: 'Сад 7' }, 'Саду 7').sent, 2);
  assert.equal(send({ kind: 'group', kindergarten: 'Сад 7', group: 3 }, 'Групі 3').sent, 1);
  assert.equal(send({ kind: 'user', userId: c.user.id }, 'Особисто').sent, 1);

  const titles = (u) => inbox(u).items.map((x) => x.title).sort();
  assert.deepEqual(titles(a), ['Групі 3', 'Саду 7', 'Усім']);
  assert.deepEqual(titles(b), ['Саду 7', 'Усім']);
  assert.deepEqual(titles(c), ['Особисто', 'Усім']);
  const item = inbox(a).items.find((x) => x.title === 'Групі 3');
  assert.deepEqual({ type: item.type, body: item.body, link: item.link }, { type: 'manual', body: 'Текст повідомлення', link: 'orders.html' });
});

test('власне повідомлення: перевірки, лише для адміністратора', () => {
  const { call, token, user } = env();
  const a = user('Сад 7');
  assert.equal(code(call('adminNotify', { audience: { kind: 'all' }, title: 'x' })), 'UNAUTHORIZED');
  assert.equal(code(call('adminNotify', { utoken: a.token, audience: { kind: 'all' }, title: 'x' })), 'UNAUTHORIZED');
  assert.equal(code(call('adminNotify', { token, audience: { kind: 'all' }, title: '  ' })), 'BAD_REQUEST');
  assert.equal(code(call('adminNotify', { token, audience: { kind: 'kg' }, title: 'x' })), 'BAD_REQUEST');
  assert.equal(code(call('adminNotify', { token, audience: { kind: 'group', kindergarten: 'Сад 7' }, title: 'x' })), 'BAD_REQUEST');
  assert.equal(code(call('adminNotify', { token, audience: { kind: 'user', userId: 'nobody' }, title: 'x' })), 'BAD_REQUEST');
  assert.equal(code(call('adminNotify', { token, audience: { kind: 'all' }, title: 'x', link: 'javascript:alert(1)' })), 'BAD_REQUEST');
  assert.equal(code(call('adminNotify', { token, audience: { kind: 'all' }, title: 'x', link: 'http://insecure.example' })), 'BAD_REQUEST');
  ok(call('adminNotify', { token, audience: { kind: 'all' }, title: 'x', link: 'https://t.me/azart' }));
  ok(call('adminNotify', { token, audience: { kind: 'all' }, title: 'x', link: 'blanks.html?sad=Сад 7&intent=create' }));
  assert.equal(code(call('adminNotify', { token, audience: { kind: 'group', kindergarten: 'Сад 7', group: '9' }, title: 'x' })), 'NO_RECIPIENTS');
});

test('історія розсилок: скільки прочитали; «Видалити» прибирає зі сповіщень отримувачів', () => {
  const { call, token, user, inbox } = env();
  const a = user('Сад 7'), b = user('Сад 7');
  const r = ok(call('adminNotify', { token, audience: { kind: 'kg', kindergarten: 'Сад 7' }, title: 'Фото готові', body: '' }));
  ok(call('notifRead', { utoken: a.token, all: true }));
  let h = ok(call('adminNotifyHistory', { token })).items;
  assert.equal(h.length, 1);
  assert.deepEqual({ title: h[0].title, total: h[0].total, read: h[0].read, kind: h[0].audience.kind, kg: h[0].audience.kindergarten },
    { title: 'Фото готові', total: 2, read: 1, kind: 'kg', kg: 'Сад 7' });
  assert.equal(ok(call('adminNotifyDelete', { token, id: r.id })).removed, 2);
  assert.equal(inbox(b).items.length, 0);
  assert.equal(ok(call('adminNotifyHistory', { token })).items.length, 0);
});

test('фільтр батьків: вимкнені типи не приходять; особисте повідомлення — завжди', () => {
  const { call, token, user, inbox, album } = env();
  const a = user('Сад 7');
  let s = ok(call('notifSettings', { utoken: a.token })).settings.types;
  assert.deepEqual(s, { available: ['blank', 'dl3', 'dl0', 'photos', 'manual'], off: [] });
  s = ok(call('notifPrefs', { utoken: a.token, off: ['blank', 'manual', 'bogus'] })).settings.types;
  assert.deepEqual(s.off, ['blank', 'manual']);
  album();
  assert.equal(inbox(a).items.length, 0, 'новий бланк вимкнено');
  assert.deepEqual(ok(call('adminNotify', { token, dryRun: true, audience: { kind: 'all' } })), { count: 0, muted: 1 });
  assert.equal(code(call('adminNotify', { token, audience: { kind: 'all' }, title: 'Усім' })), 'NO_RECIPIENTS');
  ok(call('adminNotify', { token, audience: { kind: 'user', userId: a.user.id }, title: 'Особисто' }));
  assert.deepEqual(inbox(a).items.map((x) => x.title), ['Особисто']);
  // увімкнути назад
  ok(call('notifPrefs', { utoken: a.token, off: [] }));
  album();
  assert.equal(inbox(a).items.length, 2);
});

test('адміністратор вимикає типи для всіх: новий бланк, нагадування, усі автоматичні', () => {
  const { g, call, token, user, inbox, album } = env();
  const a = user('Сад 7');
  assert.deepEqual(ok(call('adminNotifyConfig', { token })).config, { auto: true, off: [], telegram: false, users: 1 });
  assert.equal(code(call('adminSetNotifyConfig', { utoken: a.token, auto: false })), 'UNAUTHORIZED');

  ok(call('adminSetNotifyConfig', { token, off: ['blank', 'dl0', 'manual', 'x'] }));
  assert.deepEqual(ok(call('adminNotifyConfig', { token })).config.off, ['blank', 'dl0']);
  const r = album({ deadline: ymd(g.clock.t + 3 * DAY) });
  assert.equal(r.notified, 0);
  assert.equal(r.notifyDisabled, true);
  // батькам вимкнені для всіх типи не пропонуються
  assert.deepEqual(ok(call('notifSettings', { utoken: a.token })).settings.types.available, ['dl3', 'photos', 'manual']);
  g.run('dailyNotifications');
  assert.deepEqual(inbox(a).items.map((x) => x.title), ['Скоро кінець прийому замовлень'], 'за 3 дні — так');
  g.advance(3 * DAY);
  g.run('dailyNotifications');
  assert.equal(inbox(a).items.length, 1, 'останній день вимкнено');

  // усі автоматичні вимкнено — власні повідомлення все одно йдуть
  ok(call('adminSetNotifyConfig', { token, auto: false, off: [] }));
  assert.equal(album().notified, 0);
  ok(call('adminNotify', { token, audience: { kind: 'all' }, title: 'Від студії' }));
  assert.equal(inbox(a).items[0].title, 'Від студії');
  ok(call('adminSetNotifyConfig', { token, auto: true }));
  assert.equal(album().notified, 1);
});

test('«Приховати мої замовлення»: інші не бачать, власник і адміністратор — бачать', () => {
  const { call, token, albums, user } = env();
  const a = user('Сад 7'), b = user('Сад 7');
  const item = { photoNumber: '6040.JPG', photoType: 'На фоні', photoSize: '10x15', photoFormat: 'Друковані', count: 1 };
  const albumId = albums.a2.id;
  let seq = 0;
  const order = (extra, who) => ok(call('createOrder', { ...(who ? { utoken: who.token } : {}), requestId: 'rq' + (++seq) + 'x' + Date.now(), order: { albumId, clientName: 'Хтось', phone: '0991112233', items: [item], ...extra } }));
  const oa = order({ clientName: 'Мама А', phone: '0682220011' }, a);
  const oaOld = order({ clientName: 'Мама А (без входу)', phone: '068 222 00 11' });     // до реєстрації, той самий телефон
  const ob = order({ clientName: 'Мама Б', phone: '0682220012' }, b);
  const names = (extra) => ok(call('listOrders', { albumId, ...extra })).orders.map((o) => o.clientName).filter((x) => x.startsWith('Мама')).sort();

  assert.equal(ok(call('userMe', { utoken: a.token })).user.hideOrders, false, 'за замовчуванням вимкнено');
  assert.equal(ok(call('userPrivacy', { utoken: a.token, hideOrders: true })).user.hideOrders, true);
  // стороннім — скорочені імена
  assert.deepEqual(names({}), ['Мама Б.'], 'гість');
  assert.deepEqual(names({ utoken: b.token }), ['Мама Б'], 'інші батьки (Мама Б бачить своє повністю)');
  const mine = ok(call('listOrders', { albumId, utoken: a.token })).orders.filter((o) => o.clientName.startsWith('Мама'));
  assert.deepEqual(mine.map((o) => [o.clientName, !!o.mine, !!o.hidden]).sort(), [['Мама А', true, true], ['Мама Б.', false, false]]);
  assert.deepEqual(names({ token }), ['Мама А', 'Мама А (без входу)', 'Мама Б'], 'адміністратор');

  // сторінка замовлення: іншим — «не знайдено», власнику (акаунт або ключ) і адміністратору — так
  assert.equal(code(call('getOrder', { id: oa.id || oa.orderId })), 'NOT_FOUND');
  assert.equal(code(call('getOrder', { id: oa.id || oa.orderId, utoken: b.token })), 'NOT_FOUND');
  assert.equal(ok(call('getOrder', { id: oa.id || oa.orderId, utoken: a.token })).order.canSeeAll, true);
  assert.ok(ok(call('getOrder', { id: oaOld.id || oaOld.orderId, key: oaOld.secret || oaOld.key })).order);
  assert.ok(ok(call('getOrder', { id: oa.id || oa.orderId, token })).order);
  ok(call('getOrder', { id: ob.id || ob.orderId }));
  // лічильники груп теж без прихованих
  const total = (extra) => Object.values(ok(call('groupOrderCounts', { albumId, ...extra })).counts).reduce((s, x) => s + x, 0);
  assert.equal(total({ token }) - total({}), 2);

  ok(call('userPrivacy', { utoken: a.token, hideOrders: false }));
  assert.equal(names({}).length, 3);
  assert.equal(total({ token }) - total({}), 0);
});
