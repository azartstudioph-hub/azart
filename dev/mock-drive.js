'use strict';
// Імітація Google Drive API v3 (files.list) для локальної розробки та тестів.
// Створює папки-групи та «фото» у вигляді SVG-заглушок.

const FOLDER_MIME = 'application/vnd.google-apps.folder';

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function buildTree() {
  const nodes = new Map();
  const add = (n) => { nodes.set(n.id, n); return n; };

  // Бланк з групами (як у реальному використанні): DEMO_GROUPS → Група 1..6
  add({ id: 'DEMO_GROUPS', name: 'Новорічне свято', mimeType: FOLDER_MIME, parent: null });
  let base = 5300;
  for (let g = 1; g <= 6; g++) {
    const gid = 'DEMO_G' + g;
    add({ id: gid, name: 'Група ' + g, mimeType: FOLDER_MIME, parent: 'DEMO_GROUPS' });
    const rand = rng(g * 977);
    const count = 14 + g * 2;
    for (let i = 0; i < count; i++) {
      const num = base + i * 3 + Math.floor(rand() * 3);
      const portrait = rand() < 0.35;
      add({ id: `${gid}_P${i}`, name: `IMG_${num}.JPG`, mimeType: 'image/jpeg', parent: gid, w: portrait ? 2000 : 3000, h: portrait ? 3000 : 2000, hue: Math.floor(rand() * 360) });
    }
    base += 400;
  }

  // Плоский бланк без груп
  add({ id: 'DEMO_FLAT', name: 'Випускний', mimeType: FOLDER_MIME, parent: null });
  const rand = rng(4242);
  for (let i = 0; i < 40; i++) {
    const portrait = rand() < 0.4;
    add({ id: `DEMO_FLAT_P${i}`, name: `${6040 + i * 2}.JPG`, mimeType: 'image/jpeg', parent: 'DEMO_FLAT', w: portrait ? 2000 : 3000, h: portrait ? 3000 : 2000, hue: Math.floor(rand() * 360) });
  }

  // Портретний бланк з групами
  add({ id: 'DEMO_PORTRAIT', name: 'Портрети', mimeType: FOLDER_MIME, parent: null });
  for (let g = 1; g <= 3; g++) {
    const gid = 'DEMO_PG' + g;
    add({ id: gid, name: 'Група ' + g, mimeType: FOLDER_MIME, parent: 'DEMO_PORTRAIT' });
    const r = rng(g * 31);
    for (let i = 0; i < 12; i++) {
      add({ id: `${gid}_P${i}`, name: `${7000 + g * 100 + i}.JPG`, mimeType: 'image/jpeg', parent: gid, w: 2000, h: 3000, hue: Math.floor(r() * 360) });
    }
  }
  // Електронні фото бланка «Новорічне свято»: групи → папки клієнтів (закриті, поки їх не відкриє програма)
  add({ id: 'DEMO_DIGITAL', name: 'Електронні фото — Новорічне свято', mimeType: FOLDER_MIME, parent: null, private: true });
  const clientsByGroup = {
    1: [['Коваленко Олена', 5], ['Шевченко Андрій', 4], ['Петренко Ігор', 3]],
    2: [['бондаренко  марія', 6]],
    3: [['Іваненко Ольга', 0]]
  };
  let num = 8100;
  for (const g of [1, 2, 3]) {
    const gid = 'DEMO_DG' + g;
    add({ id: gid, name: 'Група ' + g, mimeType: FOLDER_MIME, parent: 'DEMO_DIGITAL', private: true });
    clientsByGroup[g].forEach(([name, count], ci) => {
      const cid = `${gid}_C${ci}`;
      add({ id: cid, name, mimeType: FOLDER_MIME, parent: gid, private: true });
      const r = rng(g * 100 + ci);
      for (let i = 0; i < count; i++) {
        const portrait = r() < 0.5;
        add({ id: `${cid}_P${i}`, name: `IMG_${num++}.JPG`, mimeType: 'image/jpeg', parent: cid, w: portrait ? 2000 : 3000, h: portrait ? 3000 : 2000, hue: Math.floor(r() * 360), private: true });
      }
    });
  }
  add({ id: 'DEMO_DG2_LOOSE', name: 'IMG_9999.JPG', mimeType: 'image/jpeg', parent: 'DEMO_DG2', w: 3000, h: 2000, hue: 40, private: true });

  // Те саме, але як складає «Створити директорію папок» (сортувальник) і як потім вивантажують на Диск:
  //   Група 1/Друк 10x15/…   (спільний друк — не для клієнтів)
  //   Група 1/Електронні фото + додатковий друк/Замовник/{фото}
  //   Група 1/Електронні фото + додатковий друк/Замовник/Друк + електронне фото 10x15/{фото}[_N]
  const img = (id, name, parent) => add({ id, name, mimeType: 'image/jpeg', parent, w: 3000, h: 2000, hue: 200, private: true });
  const dir = (id, name, parent) => add({ id, name, mimeType: FOLDER_MIME, parent, private: true });
  dir('DEMO_SORTED', 'Випускний — вивантаження', null);
  dir('DEMO_SG1', 'Група 1', 'DEMO_SORTED');
  dir('DEMO_SG1_PRINT', 'Друк 10x15', 'DEMO_SG1');
  img('DEMO_SG1_PRINT_0', 'IMG_8100.JPG', 'DEMO_SG1_PRINT');
  img('DEMO_SG1_PRINT_1', 'IMG_8101.JPG', 'DEMO_SG1_PRINT');
  dir('DEMO_SG1_E', 'Електронні фото + додатковий друк', 'DEMO_SG1');
  dir('DEMO_SG1_E_C0', 'Коваленко Олена', 'DEMO_SG1_E');
  img('DEMO_SG1_E_C0_0', 'IMG_8100.JPG', 'DEMO_SG1_E_C0');
  dir('DEMO_SG1_E_C0_B', 'Друк + електронне фото 10x15', 'DEMO_SG1_E_C0');
  img('DEMO_SG1_E_C0_B0', 'IMG_8102.JPG', 'DEMO_SG1_E_C0_B');
  img('DEMO_SG1_E_C0_B1', 'IMG_8102_2.JPG', 'DEMO_SG1_E_C0_B');
  img('DEMO_SG1_E_C0_B2', 'IMG_8100.JPG', 'DEMO_SG1_E_C0_B');
  dir('DEMO_SG1_E_C1', 'Шевченко Андрій', 'DEMO_SG1_E');
  img('DEMO_SG1_E_C1_0', 'IMG_8103.JPG', 'DEMO_SG1_E_C1');
  return nodes;
}

const NODES = buildTree();

/** Чи видно вузол за ключем API (як у справжньому Drive: лише відкрите за посиланням). */
function publicNode(n) {
  for (let x = n; x; x = x.parent ? NODES.get(x.parent) : null) {
    if (x.shared) return true;
    if (!x.private) return !x.parent || publicNode(NODES.get(x.parent));
  }
  return false;
}

function parseQuery(q) {
  const parent = /'([^']+)' in parents/.exec(q);
  return {
    parent: parent ? parent[1] : null,
    folders: /mimeType\s*=\s*'application\/vnd\.google-apps\.folder'/.test(q),
    images: /mimeType contains 'image\/'/.test(q)
  };
}

/** Відповідь на GET /drive/v3/files?... */
function list(url) {
  const key = url.searchParams.get('key');
  if (!key) return { status: 403, body: { error: { code: 403, message: 'API key missing' } } };
  const q = parseQuery(url.searchParams.get('q') || '');
  if (!q.parent) return { status: 400, body: { error: { code: 400, message: 'Invalid query' } } };
  const parentNode = NODES.get(q.parent);
  if (!parentNode || !publicNode(parentNode)) return { status: 404, body: { error: { code: 404, message: 'File not found: ' + q.parent } } };
  const files = [];
  for (const n of NODES.values()) {
    if (n.parent !== q.parent) continue;
    if (q.folders && n.mimeType === FOLDER_MIME) files.push({ id: n.id, name: n.name });
    if (q.images && n.mimeType !== FOLDER_MIME) {
      files.push({ id: n.id, name: n.name, size: String(image(n.id).length), thumbnailLink: `/dev-img/${n.id}=s220`, imageMediaMetadata: { width: n.w, height: n.h } });
    }
  }
  return { status: 200, body: { files } };
}

/** SVG-заглушка для /dev-img/<id>=sNNN */
function image(id) {
  const n = NODES.get(id);
  const label = n ? n.name.replace(/\.JPG$/, '') : id;
  const hue = n && n.hue !== undefined ? n.hue : 210;
  const w = n && n.w ? n.w : 3000, h = n && n.h ? n.h : 2000;
  const vw = w / 10, vh = h / 10;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${vw} ${vh}" preserveAspectRatio="xMidYMid slice">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},62%,72%)"/><stop offset="1" stop-color="hsl(${(hue + 50) % 360},58%,52%)"/></linearGradient></defs>
<rect width="${vw}" height="${vh}" fill="url(#g)"/>
<circle cx="${vw * 0.5}" cy="${vh * 0.42}" r="${Math.min(vw, vh) * 0.17}" fill="rgba(255,255,255,.55)"/>
<path d="M${vw * 0.22} ${vh} Q${vw * 0.5} ${vh * 0.52} ${vw * 0.78} ${vh} Z" fill="rgba(255,255,255,.45)"/>
<text x="${vw / 2}" y="${vh * 0.9}" font-family="sans-serif" font-size="${Math.min(vw, vh) * 0.09}" fill="rgba(0,0,0,.45)" text-anchor="middle">${label}</text></svg>`;
}

function groupImage(n) {
  const hue = (n * 47) % 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 200"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},70%,80%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},65%,60%)"/></linearGradient></defs><rect width="300" height="200" fill="url(#g)"/><g fill="rgba(255,255,255,.7)"><circle cx="90" cy="95" r="26"/><circle cx="150" cy="85" r="30"/><circle cx="212" cy="97" r="25"/><path d="M50 200 Q90 120 130 200Z"/><path d="M110 200 Q150 112 190 200Z"/><path d="M172 200 Q212 125 252 200Z"/></g></svg>`;
}

/** Вміст файлу (?alt=media): SVG-заглушка замість JPEG. */
function media(id, url) {
  const n = NODES.get(id);
  if (!url.searchParams.get('key')) return { status: 403, body: 'API key missing' };
  if (!n || n.mimeType === FOLDER_MIME || !publicNode(n)) return { status: 404, body: 'File not found' };
  return { status: 200, body: image(id), type: 'image/svg+xml' };
}

/**
 * Drive API v3 від імені власника (для UrlFetchApp у емуляторі Apps Script): список із кількома батьками,
 * властивості файлу, відкриття й закриття доступу за посиланням.
 */
function ownerFetch(url, o = {}) {
  const u = new URL(url);
  const method = String(o.method || 'get').toLowerCase();
  const res = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
  if (!/^Bearer /.test((o.headers || {}).Authorization || '')) return res(401, { error: { code: 401 } });
  const path = u.pathname.replace(/^\/drive\/v3\//, '');
  if (path === 'files' && method === 'get') {
    const q = u.searchParams.get('q') || '';
    const parents = [...q.matchAll(/'([^']+)' in parents/g)].map((m) => m[1]);
    const folders = /mimeType='application\/vnd\.google-apps\.folder'/.test(q);
    const images = /mimeType contains 'image\/'/.test(q);
    const files = [];
    for (const n of NODES.values()) {
      if (!parents.includes(n.parent)) continue;
      if (folders && n.mimeType !== FOLDER_MIME) continue;
      if (images && n.mimeType === FOLDER_MIME) continue;
      files.push({ id: n.id, name: n.name, parents: [n.parent], mimeType: n.mimeType });
    }
    return res(200, { files });
  }
  let m = /^files\/([^/]+)$/.exec(path);
  if (m && method === 'get') {
    const n = NODES.get(m[1]);
    if (!n) return res(404, { error: { code: 404 } });
    const permissions = [{ type: 'user', role: 'owner' }].concat(n.shared || (!n.private && !n.parent) ? [{ type: 'anyone', role: 'reader' }] : []);
    return res(200, { id: n.id, name: n.name, mimeType: n.mimeType, trashed: false, permissions });
  }
  m = /^files\/([^/]+)\/permissions$/.exec(path);
  if (m && method === 'post') {
    const n = NODES.get(m[1]);
    if (!n) return res(404, { error: { code: 404 } });
    n.shared = true;
    return res(200, { id: 'anyoneWithLink', type: 'anyone', role: 'reader' });
  }
  m = /^files\/([^/]+)\/permissions\/anyoneWithLink$/.exec(path);
  if (m && method === 'delete') {
    const n = NODES.get(m[1]);
    if (!n || !n.shared) return res(404, { error: { code: 404 } });
    n.shared = false;
    return res(204, {});
  }
  return res(400, { error: { code: 400, message: 'mock: ' + method + ' ' + path } });
}

const isDriveApi = (url) => /^https:\/\/www\.googleapis\.com\/drive\/v3\//.test(url);

/** Повертає мок до початкового стану (для тестів). */
function reset() {
  for (const n of NODES.values()) delete n.shared;
}

module.exports = { list, image, groupImage, media, ownerFetch, isDriveApi, reset, NODES };
