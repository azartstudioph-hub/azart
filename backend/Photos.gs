/**
 * Photos.gs — видача електронних фото клієнтам.
 *
 * Як це працює:
 *  1. Фотограф кладе фото на Google Диск: папка бланка (наприклад «Електронні фото — Осінь»)
 *     → «Група 1», «Група 2»… → папки клієнтів, названі їхніми іменами (як у замовленні).
 *     Без груп теж можна: папки клієнтів одразу в папці бланка.
 *  2. На сторінці адміністратора (бланк → «Електронні фото») він вставляє посилання на папку бланка,
 *     і програма звіряє папки із замовленнями цього бланка: ім'я (з урахуванням описок, порядку слів,
 *     ініціалів) і номер групи. Показує, що збіглося, що під питанням і кому папки бракує.
 *  3. Після перевірки — «Надіслати»: кожна папка клієнта відкривається для перегляду за посиланням
 *     (лише сама папка клієнта, не папка бланка й не групи), для замовлення створюється особисте
 *     посилання photos.html?k=…, а клієнт отримує сповіщення (на сайті, у Telegram, push, на пошту).
 *  4. Сторінка за посиланням показує фото цієї папки, дає переглянути й завантажити їх по одному
 *     чи всі разом. Без посилання сторінка нічого не показує.
 *
 * Google Диск читається через Drive API v3 від імені власника скрипта (UrlFetchApp + OAuth-токен
 * скрипта): кілька запитів на всю папку бланка замість сотень повільних викликів DriveApp.
 * Якщо Drive API для проєкту скрипта вимкнено, програма сама переходить на DriveApp (повільніше).
 */

var DELIVERY = {
  API: 'https://www.googleapis.com/drive/v3/',
  FOLDER_MIME: 'application/vnd.google-apps.folder',
  PARENTS_PER_QUERY: 40,    // скільки папок в одному запиті «'a' in parents or 'b' in parents …»
  SHARE_BATCH: 25,          // скільки папок відкривати за раз (паралельні запити)
  MAX_FOLDERS: 1500,
  PROP_PREFIX: 'DIGI_',     // властивість скрипта: папка електронних фото бланка
  viaApp: false             // Drive API недоступний — працюємо через DriveApp
};

/** Помилка «Drive API вимкнено для проєкту» — тоді переходимо на DriveApp. */
function DriveApiOff_() { this.name = 'DriveApiOff'; }

// ---------------------------------------------------------------
// Імена: звіряння папок із замовленнями
// ---------------------------------------------------------------

/** Слова імені: малі літери, без апострофів і розділових знаків. */
function nameTokens_(s) {
  return String(s || '').toLowerCase()
    .replace(/[ʼ'’`‘"«»]/g, '')
    .replace(/ё/g, 'е')
    .replace(/[^0-9a-zа-яіїєґ]+/g, ' ')
    .trim().split(/\s+/).filter(Boolean);
}

function lev_(a, b) {
  if (a === b) return 0;
  var prev = [], cur = [], i, j;
  for (j = 0; j <= b.length; j++) prev[j] = j;
  for (i = 1; i <= a.length; i++) {
    cur = [i];
    for (j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Схожість двох слів: 1 — однакові, 0.9 — описка, 0.5 — ініціал, 0 — різні. */
function tokenSim_(a, b) {
  if (a === b) return 1;
  var m = Math.min(a.length, b.length);
  if (m >= 4 && lev_(a, b) <= (m >= 7 ? 2 : 1)) return 0.9;
  if ((a.length <= 2 || b.length <= 2) && a.charAt(0) === b.charAt(0)) return 0.5;
  return 0;
}

/**
 * Наскільки ім'я папки схоже на ім'я в замовленні (порядок слів не важливий).
 * Повертає { score 0..1, full — скільки слів збіглися повністю чи з опискою, exact — усі слова однакові }.
 */
function nameSim_(x, y) {
  var A = nameTokens_(x), B = nameTokens_(y);
  if (!A.length || !B.length) return { score: 0, full: 0, exact: false };
  var used = {}, sum = 0, full = 0, same = 0, loneA = 0;
  A.forEach(function (a) {
    var best = 0, bi = -1;
    B.forEach(function (b, i) {
      if (used[i]) return;
      var s = tokenSim_(a, b);
      if (s > best) { best = s; bi = i; }
    });
    if (bi >= 0) { used[bi] = true; sum += best; if (best >= 0.9) full++; if (best === 1) same++; }
    else loneA++;
  });
  var loneB = B.length - Object.keys(used).length;
  var n = Math.max(A.length, B.length);
  // в обох іменах є слова без пари (Коваленко Олена / Коваленко Марія) — це різні люди
  return { score: sum / n, full: full, exact: same === A.length && A.length === B.length, clash: loneA > 0 && loneB > 0 };
}

/** Рівень збігу: exact — однакові імена; likely — майже напевно (описка, ініціал); weak — лише прізвище. */
function matchLevel_(sim) {
  if (sim.exact) return 'exact';
  if (sim.clash) return '';
  if (sim.score >= 0.6 && sim.full >= 1) return 'likely';
  if (sim.score >= 0.45 && sim.full >= 1) return 'weak';
  return '';
}

/** Номер групи з назви («Група 5», «5 група», «гр. 05», «5») або ''. */
function groupNum_(s) {
  var m = /(\d{1,2})/.exec(String(s || ''));
  return m ? String(Number(m[1])) : '';
}

function isGroupFolder_(name) {
  return /груп|^\s*гр\.?\s*\d|^\s*\d{1,2}\s*$/i.test(String(name || ''));
}

/** Чи є в замовленні електронні фото (окремо, разом із друкованими або вся фотосесія). */
/** «Друк 10x15» — спільний друк групи від сортувальника, клієнтам не надсилається. */
function isPrintFolder_(name) { return /^\s*друк(?![а-яіїєґ])/i.test(String(name || '')); }

/** «Електронні фото + додатковий друк» — проміжна папка сортувальника, усередині папки клієнтів. */
function isDigitalBox_(name) { return /^\s*електронн/i.test(String(name || '')); }

/**
 * Неповторні фото клієнта: те саме фото в кількох підпапках рахуємо раз, а копії сортувальника
 * для друку кількох примірників (IMG_1_2.JPG поряд з IMG_1.JPG) — не рахуємо.
 */
function uniquePhotoNames_(names) {
  var seen = {};
  names.forEach(function (n) { seen[String(n).toLowerCase()] = n; });
  var out = [];
  Object.keys(seen).forEach(function (k) {
    var m = /^(.*)_\d{1,2}(\.[^.]+)$/.exec(k);
    if (m && seen[m[1] + m[2]]) return;
    out.push(seen[k]);
  });
  return out;
}

function orderDigital_(o, items) {
  if (o.isFullSession) return true;
  return items.some(function (i) { return i.photoFormat === AZART.FORMAT_DIGITAL || i.photoFormat === AZART.FORMAT_BOTH; });
}

/**
 * Звіряє папки клієнтів із замовленнями. folders: [{ id, name, groupNum }], orders: [{ id, clientName, groupNum, digital }].
 * Повертає для кожної папки { orderIds, level, otherGroup } і список конфліктів.
 * Правила: спершу шукаємо в тій самій групі, потім — в інших (позначка otherGroup).
 * Кілька замовлень з однаковим ім'ям (одна людина замовляла двічі) — усі до однієї папки.
 * Якщо два папки претендують на одне замовлення — замовлення дістається кращій, інша лишається без пари.
 */
function matchFolders_(folders, orders) {
  var rank = { exact: 3, likely: 2, weak: 1 };
  var cands = folders.map(function (f) {
    var best = null;
    orders.forEach(function (o) {
      var lvl = matchLevel_(nameSim_(f.name, o.clientName));
      if (!lvl) return;
      var sameGroup = !f.groupNum || !o.groupNum || f.groupNum === o.groupNum;
      var key = rank[lvl] * 10 + (sameGroup ? 5 : 0) + (o.digital ? 1 : 0) + nameSim_(f.name, o.clientName).score;
      if (!best || key > best.key) best = { key: key, level: lvl, sameGroup: sameGroup, name: nameTokens_(o.clientName).sort().join(' '), group: o.groupNum };
    });
    if (!best) return { orderIds: [], level: '', otherGroup: false, key: 0 };
    // усі замовлення цієї людини (те саме ім'я, та сама група)
    var ids = orders.filter(function (o) {
      return nameTokens_(o.clientName).sort().join(' ') === best.name && o.groupNum === best.group;
    }).map(function (o) { return o.id; });
    return { orderIds: ids, level: best.level, otherGroup: !best.sameGroup, key: best.key };
  });
  // одне замовлення — лише одній папці (кращій)
  var owner = {};
  cands.forEach(function (c, i) {
    c.orderIds.forEach(function (id) { if (owner[id] === undefined || cands[owner[id]].key < c.key) owner[id] = i; });
  });
  var conflicts = [];
  cands.forEach(function (c, i) {
    var keep = c.orderIds.filter(function (id) { return owner[id] === i; });
    if (keep.length < c.orderIds.length) conflicts.push(i);
    c.orderIds = keep;
    if (!keep.length) { c.level = ''; c.otherGroup = false; }
    delete c.key;
  });
  return { matches: cands, conflicts: conflicts };
}

// ---------------------------------------------------------------
// Google Диск
// ---------------------------------------------------------------

function driveFolderId_(v) {
  var s = String(v || '').trim();
  var m = /\/folders\/([\w-]{10,})/.exec(s) || /[?&]id=([\w-]{10,})/.exec(s);
  if (m) return m[1];
  return /^[\w-]{10,100}$/.test(s) ? s : '';
}

function driveRequest_(path, params, opts) {
  opts = opts || {};
  var qs = Object.keys(params || {}).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); }).join('&');
  return {
    url: DELIVERY.API + path + (qs ? '?' + qs : ''),
    method: opts.method || 'get', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    contentType: opts.payload ? 'application/json' : undefined,
    payload: opts.payload ? JSON.stringify(opts.payload) : undefined
  };
}

function driveParse_(res, what) {
  var code = res.getResponseCode();
  var body = {};
  try { body = JSON.parse(res.getContentText() || '{}'); } catch (e) { body = {}; }
  if (code === 403 && /accessNotConfigured|SERVICE_DISABLED|has not been used|is disabled/i.test(res.getContentText() || '')) {
    DELIVERY.viaApp = true;
    throw new DriveApiOff_();
  }
  if (code === 404) fail_('NOT_FOUND', (what || 'Папку') + ' не знайдено на Google Диску. Перевірте посилання: папка має бути на вашому Диску або відкрита для вас.');
  if (code === 401 || code === 403) fail_('DRIVE', 'Немає доступу до Google Диска (' + code + '). Перевірте, що папка належить вам або відкрита для вас.');
  if (code >= 400) fail_('DRIVE', 'Google Диск відповів помилкою ' + code + '. Спробуйте ще раз за хвилину.');
  return body;
}

function driveGet_(path, params, what) {
  var r = driveRequest_(path, params);
  return driveParse_(UrlFetchApp.fetch(r.url, r), what);
}

/** Усі файли за запитом q (з гортанням сторінок). */
function driveList_(q, fields) {
  var out = [], token = '', guard = 0;
  do {
    var p = { q: q, fields: 'nextPageToken,files(' + fields + ')', pageSize: 1000, supportsAllDrives: true, includeItemsFromAllDrives: true };
    if (token) p.pageToken = token;
    var d = driveGet_('files', p);
    out = out.concat(d.files || []);
    token = d.nextPageToken || '';
  } while (token && ++guard < 40);
  return out;
}

/** Виконує fn через Drive API, а якщо його вимкнено — appFn через DriveApp. */
function viaDrive_(fn, appFn) {
  if (DELIVERY.viaApp) return appFn();
  try { return fn(); } catch (e) { if (e instanceof DriveApiOff_) return appFn(); throw e; }
}

function appFolder_(id, what) {
  try { return DriveApp.getFolderById(id); } catch (e) {
    var file = null;
    try { file = DriveApp.getFileById(id); } catch (e2) { file = null; }
    if (file) fail_('BAD_REQUEST', 'За посиланням не папка, а файл. Потрібне посилання на папку з електронними фото бланка.');
    fail_('NOT_FOUND', (what || 'Папку') + ' не знайдено на Google Диску. Перевірте посилання: папка має бути на вашому Диску або відкрита для вас.');
  }
}

function appChildren_(parentIds, kind) {
  var by = {};
  parentIds.forEach(function (id) {
    by[id] = [];
    var f = appFolder_(id);
    var it = kind === 'folders' ? f.getFolders() : f.getFiles();
    while (it.hasNext()) {
      var x = it.next();
      if (kind !== 'folders' && !/^image\//.test(String(x.getMimeType() || ''))) continue;
      if (x.isTrashed && x.isTrashed()) continue;
      by[id].push({ id: x.getId(), name: x.getName(), parents: [id] });
    }
  });
  return by;
}

/** Дочірні елементи кількох папок одразу: { parentId: [файли] }. */
function driveChildren_(parentIds, kind, fields) {
  return viaDrive_(function () { return apiChildren_(parentIds, kind, fields); }, function () { return appChildren_(parentIds, kind); });
}

function apiChildren_(parentIds, kind, fields) {
  var by = {};
  parentIds.forEach(function (id) { by[id] = []; });
  for (var i = 0; i < parentIds.length; i += DELIVERY.PARENTS_PER_QUERY) {
    var part = parentIds.slice(i, i + DELIVERY.PARENTS_PER_QUERY);
    var q = '(' + part.map(function (id) { return "'" + id + "' in parents"; }).join(' or ') + ') and trashed=false and ' +
      (kind === 'folders' ? "mimeType='" + DELIVERY.FOLDER_MIME + "'" : "mimeType contains 'image/'");
    driveList_(q, 'id,name,parents' + (fields ? ',' + fields : '')).forEach(function (f) {
      (f.parents || []).forEach(function (p) { if (by[p]) by[p].push(f); });
    });
  }
  return by;
}

/**
 * Будова папки бланка: групи й папки клієнтів (з кількістю фото).
 * Повертає { root, groups: [{id,name,num}], clients: [{id,name,groupId,groupName,groupNum,count}], loose: [{name,count}] }.
 */
function scanDigitalTree_(rootId, withCounts) {
  var root = viaDrive_(function () {
    return driveGet_('files/' + rootId, { fields: 'id,name,mimeType,trashed', supportsAllDrives: true }, 'Папку');
  }, function () {
    var f = appFolder_(rootId, 'Папку');
    return { id: f.getId(), name: f.getName(), mimeType: DELIVERY.FOLDER_MIME, trashed: !!(f.isTrashed && f.isTrashed()) };
  });
  if (root.mimeType !== DELIVERY.FOLDER_MIME) fail_('BAD_REQUEST', 'За посиланням не папка, а файл. Потрібне посилання на папку з електронними фото бланка.');
  if (root.trashed) fail_('BAD_REQUEST', 'Ця папка в кошику Google Диска.');
  var top = driveChildren_([rootId], 'folders')[rootId];
  var groups = [], clients = [];
  var holders = [{ id: rootId, name: root.name }];   // папки, де фото не мають лежати (бланк, групи, «Електронні…»)
  var boxes = [];                                    // «Електронні фото + додатковий друк» від сортувальника
  var noGroup = { id: '', name: '', num: '' };
  function place(f, g) {
    if (isPrintFolder_(f.name)) return;                                   // спільний друк — не для клієнтів
    if (isDigitalBox_(f.name)) { boxes.push({ id: f.id, name: f.name, group: g }); return; }
    clients.push({ id: f.id, name: f.name, groupId: g.id, groupName: g.name, groupNum: g.num });
  }
  top.forEach(function (f) {
    if (isGroupFolder_(f.name)) groups.push({ id: f.id, name: f.name, num: groupNum_(f.name) });
    else place(f, noGroup);
  });
  if (groups.length) {
    var sub = driveChildren_(groups.map(function (g) { return g.id; }), 'folders');
    groups.forEach(function (g) {
      holders.push({ id: g.id, name: g.name });
      sub[g.id].forEach(function (f) { place(f, g); });
    });
  }
  if (boxes.length) {
    var inBox = driveChildren_(boxes.map(function (b) { return b.id; }), 'folders');
    boxes.forEach(function (b) {
      holders.push({ id: b.id, name: (b.group.name ? b.group.name + ' / ' : '') + b.name });
      inBox[b.id].forEach(function (f) {
        clients.push({ id: f.id, name: f.name, groupId: b.group.id, groupName: b.group.name, groupNum: b.group.num });
      });
    });
  }
  if (clients.length > DELIVERY.MAX_FOLDERS) fail_('TOO_MANY', 'Забагато папок (' + clients.length + '). Розділіть бланк на кілька папок.');
  var loose = [];
  if (withCounts) {
    // фото клієнта: у його папці та в підпапках («Друк + електронне фото 10x15» від сортувальника)
    var ids = clients.map(function (c) { return c.id; });
    var files = driveChildren_(ids, 'images');
    var subs = driveChildren_(ids, 'folders');
    var subIds = [];
    ids.forEach(function (id) { subs[id].forEach(function (f) { subIds.push(f.id); }); });
    var subFiles = subIds.length ? driveChildren_(subIds, 'images') : {};
    clients.forEach(function (c) {
      var names = files[c.id].map(function (f) { return f.name; });
      subs[c.id].forEach(function (f) { (subFiles[f.id] || []).forEach(function (x) { names.push(x.name); }); });
      c.count = uniquePhotoNames_(names).length;
    });
    // фото, що лежать просто в папці групи чи бланка, а не в папці клієнта
    var lf = driveChildren_(holders.map(function (x) { return x.id; }), 'images');
    holders.forEach(function (x) {
      if (lf[x.id].length) loose.push({ name: x.name, count: lf[x.id].length });
    });
  }
  groups.sort(function (a, b) { return (Number(a.num) || 99) - (Number(b.num) || 99) || (a.name < b.name ? -1 : 1); });
  return { root: { id: root.id, name: root.name }, groups: groups, clients: clients, loose: loose };
}

/** Чи відкрита папка всім, хто має посилання. */
function drivePublic_(id) {
  return viaDrive_(function () {
    var d = driveGet_('files/' + id, { fields: 'permissions(type,role)', supportsAllDrives: true });
    return (d.permissions || []).some(function (p) { return p.type === 'anyone'; });
  }, function () {
    var a = appFolder_(id).getSharingAccess();
    return a === DriveApp.Access.ANYONE_WITH_LINK || a === DriveApp.Access.ANYONE;
  });
}

/** Відкриває папки клієнтів для перегляду за посиланням (без появи в пошуку). Повертає кількість невдалих. */
function driveShare_(ids) {
  if (DELIVERY.viaApp) return appShare_(ids);
  var failed = 0;
  for (var i = 0; i < ids.length; i += DELIVERY.SHARE_BATCH) {
    var reqs = ids.slice(i, i + DELIVERY.SHARE_BATCH).map(function (id) {
      return driveRequest_('files/' + id + '/permissions', { supportsAllDrives: true, sendNotificationEmail: false },
        { method: 'post', payload: { role: 'reader', type: 'anyone', allowFileDiscovery: false } });
    });
    var res = UrlFetchApp.fetchAll(reqs);
    if (res.some(function (r) { return r.getResponseCode() === 403 && /accessNotConfigured|SERVICE_DISABLED/i.test(r.getContentText() || ''); })) {
      DELIVERY.viaApp = true;
      return appShare_(ids);
    }
    res.forEach(function (r) { if (r.getResponseCode() >= 400) failed++; });
  }
  return failed;
}

function appShare_(ids) {
  var failed = 0;
  ids.forEach(function (id) {
    try { DriveApp.getFolderById(id).setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { failed++; }
  });
  return failed;
}

/** Закриває доступ за посиланням. */
function driveUnshare_(id) {
  var app = function () {
    try { DriveApp.getFolderById(id).setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); return true; } catch (e) { return false; }
  };
  if (DELIVERY.viaApp) return app();
  var r = driveRequest_('files/' + id + '/permissions/anyoneWithLink', { supportsAllDrives: true }, { method: 'delete' });
  var res = UrlFetchApp.fetch(r.url, r);
  var code = res.getResponseCode();
  if (code === 403 && /accessNotConfigured|SERVICE_DISABLED/i.test(res.getContentText() || '')) { DELIVERY.viaApp = true; return app(); }
  return code < 400 || code === 404;
}

// ---------------------------------------------------------------
// Адміністратор
// ---------------------------------------------------------------

function deliveryAlbum_(req) {
  var album = findAlbum_(req.albumId);
  if (!album) fail_('NOT_FOUND', 'Бланк не знайдено');
  return album;
}

/** Замовлення бланка з ознаками для звіряння. */
function deliveryOrders_(album) {
  var items = {};
  readAll_(SHEETS.ITEMS).forEach(function (i) { (items[i.orderId] = items[i.orderId] || []).push(i); });
  var users = {};
  allUsers_().forEach(function (u) { users[u.id] = u; });
  return readAll_(SHEETS.ORDERS).filter(function (o) { return o.albumId === album.id; }).map(function (o) {
    var u = o.userId ? users[o.userId] : null;
    return {
      id: o.id, clientName: o.clientName, groupName: o.groupName, groupNum: groupNum_(o.groupName),
      digital: orderDigital_(o, items[o.id] || []), userId: u && u.status !== 'blocked' ? u.id : '',
      phone: o.phone, createdAt: o.createdAt, status: o.status
    };
  });
}

function activeDeliveries_(albumId) {
  var by = {};
  readAll_(SHEETS.DELIVERIES).forEach(function (d) {
    if (d.albumId === albumId && d.status === 'sent') by[d.orderId] = d;
  });
  return by;
}

function deliveryLink_(token) { return 'photos.html?k=' + token; }

/**
 * Перевірка папки бланка: що збіглося із замовленнями.
 * req: { albumId, folder — посилання або ID (порожньо — збережена раніше) }.
 */
function apiDeliveryScan_(req) {
  var album = deliveryAlbum_(req);
  var rootId = req.folder ? driveFolderId_(req.folder) : prop_(DELIVERY.PROP_PREFIX + album.id);
  if (!rootId) fail_('BAD_REQUEST', 'Вставте посилання на папку Google Диска з електронними фото цього бланка');
  var tree = scanDigitalTree_(rootId, true);
  setProp_(DELIVERY.PROP_PREFIX + album.id, rootId);

  var orders = deliveryOrders_(album);
  var m = matchFolders_(tree.clients, orders);
  var sent = activeDeliveries_(album.id);
  var byOrder = {};
  orders.forEach(function (o) { byOrder[o.id] = o; });

  var folders = tree.clients.map(function (c, i) {
    var mm = m.matches[i];
    return {
      id: c.id, name: c.name, groupName: c.groupName, groupNum: c.groupNum, count: c.count,
      orderIds: mm.orderIds, level: mm.level, otherGroup: mm.otherGroup, conflict: m.conflicts.indexOf(i) >= 0
    };
  });
  var taken = {};
  folders.forEach(function (f) { f.orderIds.forEach(function (id) { taken[id] = true; }); });

  var warnings = [];
  tree.loose.forEach(function (l) { warnings.push('У папці «' + l.name + '» є фото поза папками клієнтів (' + l.count + ') — їх ніхто не отримає.'); });
  try {
    if (drivePublic_(rootId)) warnings.push('Папка бланка відкрита всім, хто має посилання. Тоді за посиланням на неї видно фото всіх клієнтів — закрийте доступ (програма відкриває кожному лише його папку).');
    tree.groups.forEach(function (g) {
      if (drivePublic_(g.id)) warnings.push('Папка «' + g.name + '» відкрита всім, хто має посилання — закрийте доступ до неї.');
    });
  } catch (e) { /* перевірка доступу не обов'язкова */ }

  return {
    album: { id: album.id, title: album.title, kindergarten: album.kindergarten },
    root: tree.root, url: 'https://drive.google.com/drive/folders/' + tree.root.id,
    groups: tree.groups.map(function (g) { return { name: g.name, num: g.num }; }),
    folders: folders,
    orders: orders.map(function (o) {
      var d = sent[o.id];
      return {
        id: o.id, clientName: o.clientName, groupName: o.groupName, groupNum: o.groupNum, digital: o.digital,
        account: !!o.userId, matched: !!taken[o.id],
        sent: d ? { at: d.sentAt, folderId: d.folderId, link: deliveryLink_(d.token), opens: d.opens || 0, openedAt: d.openedAt } : null
      };
    }),
    warnings: warnings
  };
}

/**
 * Надсилання посилань. req: { albumId, pairs: [{ folderId, orderIds: [...] }], resend }.
 * Папки перевіряються ще раз: вони мають лежати в папці бланка.
 */
function apiDeliverySend_(req) {
  var album = deliveryAlbum_(req);
  var rootId = prop_(DELIVERY.PROP_PREFIX + album.id);
  if (!rootId) fail_('BAD_REQUEST', 'Спершу перевірте папку з електронними фото');
  var pairs = Array.isArray(req.pairs) ? req.pairs : [];
  if (!pairs.length) fail_('BAD_REQUEST', 'Не вибрано жодної папки');
  if (pairs.length > DELIVERY.MAX_FOLDERS) fail_('BAD_REQUEST', 'Забагато папок за раз');

  var tree = scanDigitalTree_(rootId, true);
  var byFolder = {};
  tree.clients.forEach(function (c) { byFolder[c.id] = c; });
  var orders = {};
  deliveryOrders_(album).forEach(function (o) { orders[o.id] = o; });

  var seenOrder = {};
  var clean = pairs.map(function (p) {
    var f = byFolder[String(p && p.folderId || '')];
    if (!f) fail_('BAD_REQUEST', 'Папки немає в папці бланка (можливо, її перемістили). Перевірте ще раз.');
    var ids = (Array.isArray(p.orderIds) ? p.orderIds : []).map(String).filter(function (id) { return orders[id]; });
    if (!ids.length) fail_('BAD_REQUEST', 'Для папки «' + f.name + '» не вибрано замовлення');
    ids.forEach(function (id) {
      if (seenOrder[id]) fail_('BAD_REQUEST', 'Замовлення «' + orders[id].clientName + '» вибрано для двох папок');
      seenOrder[id] = true;
    });
    return { folder: f, ids: ids };
  });
  var empty = clean.filter(function (c) { return !c.folder.count; }).map(function (c) { return c.folder.name; });
  if (empty.length && !req.allowEmpty) fail_('EMPTY_FOLDERS', 'У папках немає фото: ' + empty.join(', '));

  var failed = driveShare_(clean.map(function (c) { return c.folder.id; }));
  if (failed === clean.length) fail_('DRIVE', 'Не вдалося відкрити папки для перегляду. Спробуйте ще раз.');

  var now = iso_();
  var results = [];
  var notes = [];
  withLock_(function () {
    var existing = readAll_(SHEETS.DELIVERIES);
    var active = {};
    existing.forEach(function (d) { if (d.albumId === album.id && d.status === 'sent') active[d.orderId] = d; });
    var add = [];
    clean.forEach(function (c) {
      c.ids.forEach(function (id) {
        var o = orders[id];
        var d = active[id];
        if (d && d.folderId === c.folder.id && !req.resend) {
          results.push({ orderId: id, clientName: o.clientName, status: 'skipped', link: deliveryLink_(d.token) });
          return;
        }
        if (d && d.folderId !== c.folder.id) { d.status = 'revoked'; writeRow_(SHEETS.DELIVERIES, d); d = null; }
        if (d) {
          d.sentAt = now; d.count = c.folder.count; d.folderName = c.folder.name; d.notified = (d.notified || 0) + (o.userId ? 1 : 0);
          writeRow_(SHEETS.DELIVERIES, d);
        } else {
          d = {
            id: newId_(), token: newSecret_() + newSecret_().slice(0, 8), albumId: album.id, orderId: id, userId: o.userId,
            clientName: o.clientName, groupName: o.groupName, folderId: c.folder.id, folderName: c.folder.name,
            count: c.folder.count, createdAt: now, sentAt: now, notified: o.userId ? 1 : 0, openedAt: '', opens: 0, status: 'sent'
          };
          add.push(d);
        }
        results.push({ orderId: id, clientName: o.clientName, status: o.userId ? 'sent' : 'no_account', link: deliveryLink_(d.token) });
        if (o.userId) notes.push({ userId: o.userId, delivery: d });
      });
    });
    appendRows_(SHEETS.DELIVERIES, add);
  });

  // сповіщення: одній людині — одне на кожне замовлення (посилання різні)
  var users = {};
  allUsers_().forEach(function (u) { users[u.id] = u; });
  // усі сповіщення — одним записом (а не читанням аркуша сповіщень на кожне замовлення)
  var total = notifyMany_(notes.map(function (n) {
    var d = n.delivery;
    return {
      user: users[n.userId],
      n: {
        type: 'photos', pref: 'photos',
        title: 'Ваші електронні фото готові',
        body: 'Фото зі свята «' + album.title + '» (' + d.count + ' фото) можна переглянути й завантажити за посиланням.',
        link: deliveryLink_(d.token), key: 'ph:' + d.id + ':' + (d.notified || 1)
      }
    };
  }), { force: true });

  return {
    results: results, notified: total, shareFailed: failed,
    sent: results.filter(function (r) { return r.status === 'sent'; }).length,
    noAccount: results.filter(function (r) { return r.status === 'no_account'; }).length,
    skipped: results.filter(function (r) { return r.status === 'skipped'; }).length
  };
}

/** Відкликати посилання (і закрити папку, якщо її більше ніхто не отримує). */
function apiDeliveryRevoke_(req) {
  var id = String(req.orderId || '');
  var album = deliveryAlbum_(req);
  var folderId = '';
  var still = false;
  withLock_(function () {
    var all = readAll_(SHEETS.DELIVERIES);
    all.forEach(function (d) {
      if (d.albumId === album.id && d.orderId === id && d.status === 'sent') {
        d.status = 'revoked'; folderId = d.folderId; writeRow_(SHEETS.DELIVERIES, d);
      }
    });
    if (folderId) still = all.some(function (d) { return d.folderId === folderId && d.status === 'sent'; });
  });
  if (!folderId) fail_('NOT_FOUND', 'Посилання не знайдено');
  var closed = !still && driveUnshare_(folderId);
  return { ok: true, closed: closed };
}

// ---------------------------------------------------------------
// Клієнт: сторінка за особистим посиланням
// ---------------------------------------------------------------

function apiDeliveryGet_(req) {
  var k = String(req.k || '');
  if (!/^[a-f0-9]{24,64}$/.test(k)) fail_('NOT_FOUND', 'Посилання недійсне. Перевірте, що скопіювали його повністю.');
  var found = null;
  readAll_(SHEETS.DELIVERIES).some(function (d) { if (d.token && safeEqual_(d.token, k)) { found = d; return true; } return false; });
  if (!found) {
    // бланк перенесено в архів — фото показуємо й далі (без лічильника відкриттів)
    var arch = archiveFindDelivery_(k);
    if (arch && arch.delivery.status === 'sent') {
      var d = arch.delivery, a = arch.album || {};
      return { clientName: d.clientName, groupName: d.groupName, title: a.title || '', kindergarten: a.kindergarten || '',
        folderId: d.folderId, count: d.count, sentAt: d.sentAt };
    }
    if (arch) found = arch.delivery;
  }
  if (!found) fail_('NOT_FOUND', 'Посилання недійсне. Перевірте, що скопіювали його повністю.');
  if (found.status !== 'sent') fail_('REVOKED', 'Це посилання більше не діє. Зверніться до студії — вам надішлють нове.');
  // перше відкриття й кількість відкриттів (не частіше разу на 10 хвилин з одного посилання)
  var cache = CacheService.getScriptCache();
  if (!cache.get('dopen:' + found.id)) {
    cache.put('dopen:' + found.id, '1', 600);
    try {
      withLock_(function () {
        var rows = readAll_(SHEETS.DELIVERIES);
        rows.some(function (d) {
          if (d.id !== found.id) return false;
          d.opens = (d.opens || 0) + 1; if (!d.openedAt) d.openedAt = iso_();
          writeRow_(SHEETS.DELIVERIES, d); return true;
        });
      });
    } catch (e) { /* лічильник не обов'язковий */ }
  }
  var album = findAlbum_(found.albumId);
  return {
    clientName: found.clientName, groupName: found.groupName,
    title: album ? album.title : '', kindergarten: album ? album.kindergarten : '',
    folderId: found.folderId, count: found.count, sentAt: found.sentAt
  };
}

/** Посилання на електронні фото замовлення (для власника замовлення). */
function orderPhotosLink_(orderId) {
  var link = '';
  readAll_(SHEETS.DELIVERIES).forEach(function (d) { if (d.orderId === orderId && d.status === 'sent') link = deliveryLink_(d.token); });
  return link;
}
