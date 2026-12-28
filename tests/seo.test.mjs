// Пошук Google: публічні сторінки відкриті й описані, приватні — приховані; карта сайту; підтвердження Search Console.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const BASE = 'https://azartstudioph-hub.github.io/azart/';
const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const PUBLIC = ['index.html', 'prices.html', 'orders.html', 'contacts.html', 'oferta.html', 'payment.html', 'returns.html', 'privacy.html'];
// тут імена батьків, фото дітей, замовлення, вхід і адмінка — Google їх не показує
const PRIVATE = ['gallery.html', 'form.html', 'album-orders.html', 'order.html', 'groups.html', 'blanks.html', 'print.html',
  'admin.html', 'login.html', 'cabinet.html', 'settings.html', 'photos.html', 'client.html', '404.html'];

test('публічні сторінки: дозволено індексувати, є опис із «Вінниця» і canonical', () => {
  for (const f of PUBLIC) {
    const s = read(f);
    assert.match(s, /<meta name="robots" content="index,follow">/, f);
    assert.doesNotMatch(s, /noindex/, f);
    const desc = s.match(/<meta name="description" content="([^"]+)">/);
    assert.ok(desc && /Вінниц/.test(desc[1]) && /Азарт/.test(desc[1]), f);
    assert.ok(desc[1].length <= 170, f + ': опис задовгий для пошуку');
    // студія працює не лише із садочками — у пошуку на цьому не наголошуємо
    // студія працює не лише із садочками і сама фото не друкує — у пошуку про це не пишемо
    assert.doesNotMatch(s.match(/<title>[^<]*<\/title>/)[0] + desc[1], /садоч|друк/i, f);
    const canonical = s.match(/<link rel="canonical" href="([^"]+)">/);
    assert.equal(canonical && canonical[1], f === 'index.html' ? BASE : BASE + f, f);
  }
});

test('приватні сторінки лишаються прихованими від пошуку', () => {
  for (const f of PRIVATE) assert.match(read(f), /<meta name="robots" content="noindex,nofollow">/, f);
});

test('головна: дані для Google (назви «Азарт», місто), превʼю посилання, видимий текст', () => {
  const s = read('index.html');
  const ld = JSON.parse(s.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const biz = ld.find((x) => x['@type'] === 'LocalBusiness');
  assert.ok(biz.alternateName.includes('Азарт') && biz.alternateName.includes('Азарт фото'));
  assert.equal(biz.address.addressLocality, 'Вінниця');
  assert.equal(biz.telephone, '+380637250165');
  assert.equal(ld.find((x) => x['@type'] === 'WebSite').name, 'AZART STUDIO');
  assert.match(s, /<meta property="og:image" content="https:\/\/azartstudioph-hub\.github\.io\/azart\/assets\/img\/og-image\.png">/);
  assert.ok(fs.existsSync(new URL('../assets/img/og-image.png', import.meta.url)));
  assert.match(s, /<title>AZART STUDIO — фотостудія Азарт у Вінниці/);
  assert.match(s, /Фотостудія «Азарт» у Вінниці/);
  assert.doesNotMatch(JSON.stringify(ld), /садоч|друк/i);
});

test('іконка для пошуку: PNG на кожній публічній сторінці (SVG Google не підтримує)', () => {
  for (const f of PUBLIC) assert.match(read(f), /<link rel="icon" type="image\/png" sizes="192x192" href="assets\/img\/icon-192\.png">/, f);
});

test('карта сайту — лише публічні сторінки; файл підтвердження Search Console', () => {
  const xml = read('sitemap.xml');
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locs.sort(), PUBLIC.map((f) => (f === 'index.html' ? BASE : BASE + f)).sort());
  assert.equal(read('googlee9e704743b9c6114.html'), 'google-site-verification: googlee9e704743b9c6114.html');
});

test('маніфест сайту є (потрібен для іконки на початковому екрані й сповіщень на iPhone)', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  assert.equal(m.display, 'standalone');
  for (const i of m.icons) assert.ok(fs.existsSync(new URL('../' + i.src, import.meta.url)), i.src);
  assert.match(read('index.html'), /<link rel="manifest" href="manifest.webmanifest">/);
});
