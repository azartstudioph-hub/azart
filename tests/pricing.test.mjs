import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { veloCalc } = require('./velo-reference.js');
const { createGas } = require('../dev/gas-emulator.js');
const P = await import('../assets/js/pricing.js');
const { TYPES, SIZES, FORMATS } = await import('../assets/js/domain.js');

const PRICES = {
  background10X15Print: 60, background15X21Print: 90, background20X30Print: 150, background30X45Print: 200,
  reportage10X15Print: 40, reportage15X21Print: 60, reportage20X30Print: 100, reportage30X45Print: 150,
  portret10X15Print: 60, portret15X21Print: 80, portret20X30Print: 120, portret30X45Print: 150,
  backgroundDigital: 60, reportageDigital: 40, portretDigital: 60, printAndDigitalExtra: 10,
  discountThreshold: 600, discountPriceThreshold: 1000, discountPercent: 10,
  discountPriceThreshold2: 1500, discountPercent2: 15, discountPriceThreshold3: 2000, discountPercent3: 20,
  portretSessionPrice: 1000
};

// Лінійний конгруентний генератор — тест відтворюваний.
let seed = 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];

function randomItems(portrait) {
  const n = 1 + Math.floor(rnd() * 14);
  return Array.from({ length: n }, (_, i) => {
    const format = pick(FORMATS);
    return {
      photoNumber: 'IMG_' + (1000 + i) + '.JPG',
      photoType: portrait ? 'Портрет' : pick(['Репортаж', 'На фоні']),
      photoSize: format === 'Електронні' ? '' : pick(SIZES),
      photoFormat: format,
      count: format === 'Електронні' ? 1 : 1 + Math.floor(rnd() * 10)
    };
  });
}

const gas = createGas();
gas.run('setup');

test('логіка цін = еталон Wix із порогами після подарунка (випадкові замовлення)', () => {
  for (let iter = 0; iter < 3000; iter++) {
    const portrait = rnd() < 0.25;
    const album = { types: portrait ? ['Портрет'] : ['Репортаж', 'На фоні'], discountEnabled: rnd() < 0.6 };
    const items = randomItems(portrait);
    const full = portrait && rnd() < 0.5;
    const prices = { ...PRICES };
    if (rnd() < 0.3) { prices.discountThreshold = Math.floor(rnd() * 800); prices.discountPriceThreshold = Math.floor(rnd() * 900); }

    // еталон працює з кириличною «х» у розмірах, як у Wix
    const veloItems = items.map((i) => ({ ...i, photoSize: i.photoSize.replace('x', 'х') }));
    const ref = veloCalc({
      priceSettings: { ...prices }, currentAlbum: album, orderItems: veloItems,
      isFullSession: full, portraitSessionPrice: prices.portretSessionPrice
    });

    const client = P.calcOrder(prices, album, items, full);
    assert.equal(client.total, ref.total, 'client total, iter ' + iter);
    assert.equal(client.gift, ref.gift);
    assert.equal(client.percent, ref.percent);
    client.items.forEach((it, i) => assert.equal(it.price, ref.items[i].price, 'client item ' + i + ' iter ' + iter));

    const server = gas.ctx.calcOrder_(prices, album, items, full);
    assert.equal(server.total, ref.total, 'server total, iter ' + iter);
    server.items.forEach((it, i) => {
      assert.equal(it.price, ref.items[i].price, 'server item ' + i);
      assert.equal(it.savedFormat, client.items[i].savedFormat);
    });
  }
});

test('приклад з реального замовлення: Репортаж 15х21 «Друковані + електронні» = 70', () => {
  const r = P.calcOrder(PRICES, { types: ['Репортаж'] }, [
    { photoNumber: 'IMG_5301.JPG', photoType: 'Репортаж', photoSize: '15х21', photoFormat: 'Друковані + електронні', count: 1 }
  ], false);
  assert.equal(r.total, 70);
});

test('подарунок: «Друковані» зберігаються як «Друковані + електронні»', () => {
  const items = [
    { photoNumber: 'a', photoType: 'На фоні', photoSize: '30x45', photoFormat: 'Друковані', count: 3 },
    { photoNumber: 'b', photoType: 'На фоні', photoSize: '', photoFormat: 'Електронні', count: 1 }
  ];
  const r = P.calcOrder(PRICES, { types: ['На фоні'], discountEnabled: true }, items, false);
  assert.equal(r.gift, true);
  assert.equal(r.items[0].savedFormat, 'Друковані + електронні');
  assert.equal(r.items[0].price, 600);
  assert.equal(r.items[1].price, 60);
  const off = P.calcOrder(PRICES, { types: ['На фоні'], discountEnabled: false }, items, false);
  assert.equal(off.gift, false);
  assert.equal(off.items[0].savedFormat, 'Друковані');
});

test('поріг відсотка рахується після подарунка: подаровані електронні фото до нього не входять', () => {
  const both = (n, size, count) => ({ photoNumber: 'IMG_' + n, photoType: 'На фоні', photoSize: size, photoFormat: 'Друковані + електронні', count });
  const ALBUM = { types: ['На фоні'], discountEnabled: true };
  const run = (items, album = ALBUM) => {
    const c = P.calcOrder(PRICES, album, items, false);
    const s = gas.ctx.calcOrder_(PRICES, album, items, false);
    ['baseTotal', 'discountBase', 'gift', 'percent', 'total'].forEach((k) => assert.equal(s[k], c[k], 'сервер = сайт: ' + k));
    return c;
  };
  // 6 фото «друк + електронні»: 6 × 150 друку + 6 × 10 = 960; подарунок знімає 60 → 900, до знижки 10% ще 100, а не 40
  const six = [1, 2, 3, 4, 5, 6].map((n) => both(n, '20x30', 1));
  let r = run(six);
  assert.deepEqual([r.baseTotal, r.discountBase, r.total, r.gift, r.percent], [960, 900, 900, true, 0]);
  // ще одне 10x15 лише друком: 960 друку + 6 × 10 = 1020. Раніше знижка вмикалась завдяки подарованим фото, тепер — ні
  r = run([...six, { ...both(7, '10x15', 1), photoFormat: 'Друковані' }]);
  assert.deepEqual([r.baseTotal, r.discountBase, r.percent, r.total], [1020, 960, 0, 960]);
  // рівно 1000 після подарунка — знижка 10% діє
  r = run([both(1, '30x45', 5)]);
  assert.deepEqual([r.baseTotal, r.discountBase, r.percent, r.total], [1010, 1000, 10, 900]);
  // подарунок у святі вимкнено: електронні фото платні, тож до порога входять
  r = run([...six, both(7, '10x15', 1)], { types: ['На фоні'], discountEnabled: false });
  assert.deepEqual([r.baseTotal, r.discountBase, r.percent], [1030, 1030, 10]);
});

test('портрет: «Вся фотосесія» = фіксована ціна', () => {
  const items = [{ photoNumber: 'p', photoType: 'Портрет', photoSize: '10x15', photoFormat: 'Друковані', count: 1 }];
  const r = P.calcOrder(PRICES, { types: ['Портрет'] }, items, true);
  assert.equal(r.total, 1000);
  assert.equal(r.fullSession, true);
  // у непортретному бланку прапорець ігнорується
  const r2 = P.calcOrder(PRICES, { types: ['Репортаж'] }, items.map((i) => ({ ...i, photoType: 'Репортаж' })), true);
  assert.equal(r2.fullSession, false);
});

test('форматування грошей', () => {
  assert.equal(P.formatMoney(2830), '2 830');
  assert.equal(P.formatMoney(36.5), '36,5');
  assert.equal(P.formatMoney(0), '0');
});

