// Кілька дітей в одному акаунті: кожна дитина отримує новий бланк, нагадування й дату своєї групи.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGas } = require('../dev/gas-emulator.js');
const { seed } = require('../dev/seed.js');
const DAY = 86400000;

function env() {
  const g = createGas();
  const { token } = seed(g);
  const call = (action, p = {}) => g.post({ action, ...p });
  const reg = call('userRegister', { profile: { name: 'Мама Двох', phone: '0633330011', email: '', kindergarten: 'Сад 7', groupName: '2' }, password: 'secret-pass-1' }).data;
  return { g, call, token, reg };
}
const day = (g, n) => new Date(g.clock.t + n * DAY).toISOString().slice(0, 10);

test('профіль: ще діти зберігаються й перевіряються', () => {
  const { call, reg } = env();
  let r = call('userUpdate', { utoken: reg.token, profile: { children: [{ kindergarten: 'Сад 1', groupName: '5' }] } });
  assert.ok(r.ok, JSON.stringify(r.error));
  assert.deepEqual(r.data.user.children, [{ kindergarten: 'Сад 1', groupName: '5' }]);
  r = call('userUpdate', { utoken: reg.token, profile: { children: [{ kindergarten: 'Сад 1', groupName: '99' }] } });
  assert.equal(r.error.code, 'BAD_CHILD');
  r = call('userUpdate', { utoken: reg.token, profile: { children: [] } });
  assert.deepEqual(r.data.user.children, []);
});

test('новий бланк іншого садочка — батькам, у яких там друга дитина', () => {
  const { call, token, reg } = env();
  call('userUpdate', { utoken: reg.token, profile: { children: [{ kindergarten: 'Сад 1', groupName: '5' }] } });
  const r = call('saveAlbum', { token, notify: true, album: { title: 'Свято Саду 1', kindergarten: 'Сад 1', types: ['Репортаж'], sizes: ['10x15'], formats: ['Друковані'], deadline: day(env().g, 9) } });
  assert.ok(r.ok, JSON.stringify(r.error));
  const box = call('notifList', { utoken: reg.token }).data;
  assert.ok(box.items.some((n) => /Свято Саду 1/.test(n.title)), 'сповіщення прийшло');
});

test('нагадування для кожної дитини: замовлення для однієї групи не скасовує нагадування для іншої', () => {
  const { g, call, token, reg } = env();
  call('userUpdate', { utoken: reg.token, profile: { children: [{ kindergarten: 'Сад 7', groupName: '5' }] } });
  const al = call('saveAlbum', { token, album: { title: 'Двоє в садку', kindergarten: 'Сад 7', types: ['Репортаж'], sizes: ['10x15'], formats: ['Друковані'], deadline: day(g, 2), groupDeadlines: [{ group: 'Група 5', deadline: day(g, 3) }] } }).data.album;
  // замовили для групи 2
  const o = call('createOrder', { utoken: reg.token, requestId: 'kids1xxxxxxx', order: { albumId: al.id, groupFolderId: 'G2', groupName: 'Група 2', clientName: 'Мама Двох', phone: '0633330011', items: [{ photoNumber: '1.JPG', photoType: 'Репортаж', photoSize: '10x15', photoFormat: 'Друковані', count: 1 }] } });
  assert.ok(o.ok, JSON.stringify(o.error));
  g.run('dailyNotifications');
  const items = call('notifList', { utoken: reg.token }).data.items.filter((n) => n.type === 'deadline');
  assert.equal(items.length, 1, 'лише для групи 5: ' + JSON.stringify(items.map((x) => x.body)));
  assert.match(items[0].body, /до \d+ /);
});
