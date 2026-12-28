/**
 * Archive.gs — запобіжники бази даних.
 *
 *  - Заповненість: Google Таблиця вміщує обмежену кількість клітинок на ВЕСЬ файл (усі аркуші разом;
 *    порожні клітинки теж рахуються). Адмінка показує, скільки зайнято, і попереджає заздалегідь.
 *  - Стискання: зайві порожні колонки й рядки в кінці аркушів прибираються щодня (dailyNotifications).
 *  - Архів: замовлення старих закритих бланків переносяться в окремий файл «AZART — архів замовлень»
 *    (поруч з основною таблицею). Посилання клієнтів на замовлення й електронні фото далі працюють,
 *    бланк можна повернути з архіву однією кнопкою. Коли архів заповниться, створюється наступний файл.
 */

var STORE = {
  CELL_LIMIT: 20000000,       // клітинок на файл: Google підняв ліміт з 10 до 20 млн у вересні 2026
  WARN_PERCENT: 70,           // попереджати, коли зайнято стільки відсотків
  WARN_ORDERS: 10000,         // стільки замовлень в основній таблиці — сайт помітно повільнішає
  WARN_ITEMS: 60000,          // ... або стільки рядків фото в замовленнях
  SPARE_ROWS: 100,            // запас порожніх рядків наприкінці аркуша
  ARCHIVE_MIN_DAYS: 14,       // бланк можна архівувати щонайменше через 14 днів після закриття
  ARCHIVE_FULL_PERCENT: 80,   // архів заповнений — нові бланки йдуть у наступний файл
  ALERT_EVERY_DAYS: 14,       // лист адміністратору про заповненість — не частіше
  FULL_ALERT_HOURS: 6,        // лист «таблиця заповнена, дані не зберігаються» — не частіше
  USAGE_CACHE_SEC: 600,
  ARCHIVE_NAME: 'AZART — архів замовлень',
  PROP_FILES: 'ARCHIVE_FILES',
  PROP_ALERT: 'DB_ALERT_AT',
  PROP_FULL_ALERT: 'DB_FULL_ALERT_AT'
};

/** Аркуші, що переносяться в архів разом із бланком. */
function archiveSheets_() { return [SHEETS.ALBUMS, SHEETS.ORDERS, SHEETS.ITEMS, SHEETS.DELIVERIES]; }

// ---------------------------------------------------------------
// Заповненість
// ---------------------------------------------------------------

/** Клітинки файлу (усі аркуші, разом із порожніми) і рядки даних у головних аркушах. */
function dbUsage_(fresh) {
  var cache = CacheService.getScriptCache();
  if (!fresh) {
    var hit = cache.get('dbUsage');
    if (hit) { try { return JSON.parse(hit); } catch (e) { /* перерахувати */ } }
  }
  var u = sheetUsage_(ss_());
  var rows = {};
  u.sheets.forEach(function (s) { rows[s.name] = s.rows; });
  u.orders = rows[SHEETS.ORDERS] || 0;
  u.items = rows[SHEETS.ITEMS] || 0;
  u.archives = archiveIds_().length;
  u.warn = u.percent >= STORE.WARN_PERCENT ? 'full'
    : (u.orders >= STORE.WARN_ORDERS || u.items >= STORE.WARN_ITEMS) ? 'slow' : '';
  cache.put('dbUsage', JSON.stringify(u), STORE.USAGE_CACHE_SEC);
  return u;
}

function sheetUsage_(ss) {
  var cells = 0;
  var sheets = ss.getSheets().map(function (sh) {
    var c = sh.getMaxRows() * sh.getMaxColumns();
    cells += c;
    return { name: sh.getName(), rows: Math.max(sh.getLastRow() - 1, 0), cells: c };
  });
  sheets.sort(function (a, b) { return b.cells - a.cells; });
  return {
    cells: cells, limit: STORE.CELL_LIMIT,
    percent: Math.round(cells / STORE.CELL_LIMIT * 1000) / 10,
    sheets: sheets
  };
}

function forgetUsage_() { try { CacheService.getScriptCache().remove('dbUsage'); } catch (e) { /* не страшно */ } }

// ---------------------------------------------------------------
// Стискання аркушів: зайві порожні колонки й рядки в кінці
// ---------------------------------------------------------------

/** Повертає, скільки клітинок звільнено. Чіпає лише аркуші сайту, власні аркуші — ні. */
function compactSheets_(ss) {
  var freed = 0;
  ss = ss || ss_();
  Object.keys(SHEETS).forEach(function (k) {
    var sh = ss.getSheetByName(SHEETS[k]);
    if (sh) freed += compactSheet_(sh);
  });
  return freed;
}

function compactSheet_(sh) {
  var freed = 0;
  var lastCol = Math.max(sh.getLastColumn(), 1);
  var maxCol = sh.getMaxColumns();
  if (maxCol > lastCol) {
    freed += (maxCol - lastCol) * sh.getMaxRows();
    sh.deleteColumns(lastCol + 1, maxCol - lastCol);
  }
  var keep = Math.max(sh.getLastRow(), 1) + STORE.SPARE_ROWS;
  var maxRow = sh.getMaxRows();
  if (maxRow > keep + STORE.SPARE_ROWS) {
    freed += (maxRow - keep) * sh.getMaxColumns();
    sh.deleteRows(keep + 1, maxRow - keep);
  }
  return freed;
}

/** Щоденне обслуговування: стиснути аркуші, перерахувати заповненість, за потреби — лист адміністратору. */
function dbMaintenance_() {
  var freed = withLock_(function () { return compactSheets_(); });
  forgetUsage_();
  var u = dbUsage_(true);
  var mailed = dbAlert_(u);
  return 'База: ' + u.percent + '% (звільнено клітинок: ' + freed + ')' + (mailed ? ', надіслано попередження' : '');
}

// ---------------------------------------------------------------
// Попередження адміністратору
// ---------------------------------------------------------------

function adminMail_(subject, lines) {
  var to = adminEmails_();
  if (!to.length) return false;
  var link = siteUrl_() + 'admin.html';
  try {
    MailApp.sendEmail({
      to: to.join(','), subject: subject, name: 'AZART',
      body: lines.join('\n\n') + '\n\n' + link,
      htmlBody: lines.map(function (l) { return '<p>' + escHtml_(l) + '</p>'; }).join('') +
        '<p><a href="' + escHtml_(link) + '" style="display:inline-block;padding:10px 18px;background:#2266f2;color:#fff;border-radius:10px;text-decoration:none">Відкрити адмінку</a></p>'
    });
    return true;
  } catch (e) {
    console.error('Лист адміністратору не надіслано: ' + (e && e.message));
    return false;
  }
}

/** Лист, коли таблиця заповнюється (не частіше ніж раз на ALERT_EVERY_DAYS). */
function dbAlert_(u) {
  if (!u.warn) return false;
  var last = Number(prop_(STORE.PROP_ALERT)) || 0;
  if (Date.now() - last < STORE.ALERT_EVERY_DAYS * 86400000) return false;
  var lines = u.warn === 'full'
    ? ['Таблиця бази даних сайту заповнена на ' + u.percent + '%.',
       'Коли вона заповниться повністю, нові замовлення не збережуться. Перенесіть старі бланки в архів: Адмінка → «Архів» → «Перенести в архів».']
    : ['В основній таблиці вже ' + u.orders + ' замовлень і ' + u.items + ' рядків фото — сайт може працювати повільніше.',
       'Перенесіть старі бланки в архів: Адмінка → «Архів» → «Перенести в архів». Замовлення не зникнуть, посилання клієнтів працюватимуть.'];
  if (!adminMail_('AZART: база даних заповнена на ' + u.percent + '%', lines)) return false;
  setProp_(STORE.PROP_ALERT, String(Date.now()));
  return true;
}

/** Таблиця вже заповнена: запис не вдався — лист одразу (не частіше ніж раз на FULL_ALERT_HOURS). */
function dbFullAlert_() {
  try {
    var last = Number(prop_(STORE.PROP_FULL_ALERT)) || 0;
    if (Date.now() - last < STORE.FULL_ALERT_HOURS * 3600000) return;
    setProp_(STORE.PROP_FULL_ALERT, String(Date.now()));
    forgetUsage_();
    adminMail_('AZART: таблиця бази даних заповнена — замовлення не зберігаються',
      ['Google відмовився записати нові дані: файл таблиці досяг ліміту клітинок.',
       'Негайно перенесіть старі бланки в архів: Адмінка → «Архів» → «Перенести в архів». Після цього сайт знову прийматиме замовлення.']);
  } catch (e) { console.error('dbFullAlert_: ' + (e && e.message)); }
}

// ---------------------------------------------------------------
// Файли архіву
// ---------------------------------------------------------------

function archiveIds_() {
  try {
    var a = JSON.parse(prop_(STORE.PROP_FILES) || '[]');
    return Array.isArray(a) ? a.filter(function (x) { return typeof x === 'string' && x; }) : [];
  } catch (e) { return []; }
}

/** Відкриті файли архіву (видалені чи недоступні пропускаються). */
function archiveFiles_() {
  var out = [];
  archiveIds_().forEach(function (id) {
    try { out.push(SpreadsheetApp.openById(id)); } catch (e) { console.warn('Архів ' + id + ' недоступний: ' + (e && e.message)); }
  });
  return out;
}

/** Файл, куди переносити зараз: останній, якщо в ньому є місце, інакше новий. */
function archiveTarget_() {
  var files = archiveFiles_();
  var last = files[files.length - 1];
  if (last && sheetUsage_(last).percent < STORE.ARCHIVE_FULL_PERCENT) return last;
  return archiveCreate_(archiveIds_().length + 1);
}

function archiveCreate_(n) {
  var ss = SpreadsheetApp.create(STORE.ARCHIVE_NAME + (n > 1 ? ' ' + n : ''));
  // поруч з основною таблицею (у тій самій папці Диска)
  try {
    var parents = DriveApp.getFileById(ss_().getId()).getParents();
    if (parents.hasNext()) DriveApp.getFileById(ss.getId()).moveTo(parents.next());
  } catch (e) { /* лишиться в корені Диска — не страшно */ }
  inDb_(ss, function () {
    archiveSheets_().forEach(function (name) { headers_(sheet_(name), name); });
    ss.getSheets().forEach(function (sh) {
      if (archiveSheets_().indexOf(sh.getName()) < 0 && sh.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sh);
    });
  });
  var ids = archiveIds_();
  ids.push(ss.getId());
  setProp_(STORE.PROP_FILES, JSON.stringify(ids));
  return ss;
}

// ---------------------------------------------------------------
// Коли бланк можна архівувати
// ---------------------------------------------------------------

function dayNum_(ymd) {
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
  return m ? Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000) : 0;
}

/** Остання дата замовлення по кожному бланку (YYYY-MM-DD). */
function lastOrderDays_(orders) {
  var by = {};
  orders.forEach(function (o) {
    var d = String(o.createdAt || '').slice(0, 10);
    if (d > (by[o.albumId] || '')) by[o.albumId] = d;
  });
  return by;
}

/**
 * { ok, idle, reason }: idle — днів від останньої події бланка (кінець прийому, останнє замовлення
 * або створення). Не можна архівувати бланк, що ще приймає замовлення, і щойно закритий.
 */
function archiveReady_(album, lastOrderDay) {
  var today = todayKyiv_();
  var deadline = lastDeadline_(album);              // найпізніша серед груп (у групи може бути своя дата)
  var last = [deadline, String(lastOrderDay || ''), String(album.createdAt || '').slice(0, 10)]
    .filter(Boolean).sort().pop() || today;
  var idle = Math.max(dayNum_(today) - dayNum_(last), 0);
  if (deadline && deadline >= today) return { ok: false, idle: idle, reason: 'ще приймає замовлення' };
  if (idle < STORE.ARCHIVE_MIN_DAYS) {
    return { ok: false, idle: idle, reason: 'закрився чи отримав замовлення менше ніж ' + STORE.ARCHIVE_MIN_DAYS + ' днів тому' };
  }
  return { ok: true, idle: idle, reason: '' };
}

// ---------------------------------------------------------------
// Перенесення в архів і назад
// ---------------------------------------------------------------

/** Рядки бланків (ids) у поточній базі: { albums, orders, items, deliveries }. */
function collectAlbums_(set) {
  var orders = readAll_(SHEETS.ORDERS).filter(function (o) { return set[o.albumId] === true; });
  var oset = {};
  orders.forEach(function (o) { oset[o.id] = true; });
  return {
    albums: readAll_(SHEETS.ALBUMS).filter(function (a) { return set[a.id] === true; }),
    orders: orders,
    items: readAll_(SHEETS.ITEMS).filter(function (i) { return oset[i.orderId] === true; }),
    deliveries: readAll_(SHEETS.DELIVERIES).filter(function (d) { return set[d.albumId] === true; }),
    oset: oset
  };
}

/** Дописує рядки в поточну базу, пропускаючи ті, що вже є (повтор після збою не дублює). */
function putRows_(data) {
  [[SHEETS.ALBUMS, data.albums], [SHEETS.ORDERS, data.orders], [SHEETS.ITEMS, data.items], [SHEETS.DELIVERIES, data.deliveries]]
    .forEach(function (p) {
      if (!p[1].length) return;
      var have = {};
      readAll_(p[0]).forEach(function (r) { have[r.id] = true; });
      var add = p[1].filter(function (r) { return !have[r.id]; });
      if (add.length) appendRows_(p[0], add);
    });
}

/** Видаляє з поточної бази рядки бланків set (і їхні замовлення). */
function dropRows_(set, oset) {
  deleteWhere_(SHEETS.ITEMS, function (i) { return oset[i.orderId] === true; });
  deleteWhere_(SHEETS.ORDERS, function (o) { return set[o.albumId] === true; });
  deleteWhere_(SHEETS.DELIVERIES, function (d) { return set[d.albumId] === true; });
  deleteWhere_(SHEETS.ALBUMS, function (a) { return set[a.id] === true; });
}

function apiArchiveAlbums_(req) {
  var ids = (Array.isArray(req.ids) ? req.ids : [req.id]).map(function (x) { return String(x || ''); })
    .filter(Boolean).slice(0, 300);
  if (!ids.length) fail_('BAD_REQUEST', 'Не вибрано жодного бланка');
  return withLock_(function () {
    var albums = loadAlbums_();
    var lastDay = lastOrderDays_(readAll_(SHEETS.ORDERS));
    var set = {};
    ids.forEach(function (id) {
      var a = albums.filter(function (x) { return x.id === id; })[0];
      if (!a) fail_('NOT_FOUND', 'Бланк не знайдено. Оновіть сторінку.');
      var r = archiveReady_(a, lastDay[id]);
      if (!r.ok) fail_('NOT_READY', 'Бланк «' + a.title + '» ' + r.reason + '.');
      set[id] = true;
    });
    var data = collectAlbums_(set);
    var now = iso_();
    data.albums.forEach(function (a) { a.archivedAt = now; });
    var arch = archiveTarget_();
    // спочатку записуємо в архів; лише якщо вдалося — прибираємо з основної таблиці
    inDb_(arch, function () { putRows_(data); });
    dropRows_(set, data.oset);
    compactSheets_();
    forgetUsage_();
    return {
      albums: data.albums.length, orders: data.orders.length, items: data.items.length,
      archive: { name: arch.getName(), url: arch.getUrl() }, usage: dbUsage_(true)
    };
  });
}

function apiArchiveRestore_(req) {
  var id = String(req.id || '');
  if (!id) fail_('BAD_REQUEST', 'Не вказано бланк');
  return withLock_(function () {
    if (findAlbum_(id)) fail_('CONFLICT', 'Цей бланк уже є серед звичайних бланків.');
    var set = {};
    set[id] = true;
    var from = null, data = null;
    archiveFiles_().some(function (ss) {
      var d = inDb_(ss, function () { return collectAlbums_(set); });
      if (!d.albums.length) return false;
      from = ss; data = d; return true;
    });
    if (!data) fail_('NOT_FOUND', 'Бланк не знайдено в архіві.');
    data.albums.forEach(function (a) { a.archivedAt = ''; });
    putRows_(data);
    inDb_(from, function () { dropRows_(set, data.oset); compactSheets_(from); });
    forgetUsage_();
    var album = findAlbum_(id);
    var p = albumPublic_(album);
    p.orderCount = data.orders.length;
    var r = archiveReady_(album, lastOrderDays_(data.orders)[id]);
    p.archivable = r.ok;
    p.idleDays = r.idle;
    return { album: p, usage: dbUsage_(true) };
  });
}

function apiArchiveList_() {
  var files = [], albums = [];
  archiveFiles_().forEach(function (ss) {
    var u = sheetUsage_(ss);
    files.push({ id: ss.getId(), name: ss.getName(), url: ss.getUrl(), percent: u.percent });
    inDb_(ss, function () {
      var counts = {};
      readAll_(SHEETS.ORDERS).forEach(function (o) { counts[o.albumId] = (counts[o.albumId] || 0) + 1; });
      readAll_(SHEETS.ALBUMS).forEach(function (a) {
        albums.push({
          id: a.id, title: a.title, kindergarten: a.kindergarten, deadline: lastDeadline_(albumFromRow_(a)),
          archivedAt: a.archivedAt, createdAt: a.createdAt, orderCount: counts[a.id] || 0, file: ss.getId()
        });
      });
    });
  });
  albums.sort(function (a, b) { return String(b.archivedAt || '').localeCompare(String(a.archivedAt || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
  return { usage: dbUsage_(true), files: files, albums: albums };
}

// ---------------------------------------------------------------
// Пошук в архіві: посилання клієнтів на замовлення й фото працюють і після перенесення
// ---------------------------------------------------------------

/** Замовлення з архіву: { order, items, album, photosLink } або null. */
function archiveFindOrder_(id) {
  var out = null;
  archiveFiles_().some(function (ss) {
    return inDb_(ss, function () {
      var order = null;
      readAll_(SHEETS.ORDERS).some(function (o) { if (o.id === id) { order = o; return true; } return false; });
      if (!order) return false;
      var album = null;
      readAll_(SHEETS.ALBUMS).some(function (a) { if (a.id === order.albumId) { album = albumFromRow_(a); return true; } return false; });
      out = {
        order: order, album: album,
        items: readAll_(SHEETS.ITEMS).filter(function (i) { return i.orderId === id; }),
        photosLink: orderPhotosLink_(id)
      };
      return true;
    });
  });
  return out;
}

/** Видача електронних фото з архіву за ключем посилання: { delivery, album } або null. */
function archiveFindDelivery_(k) {
  var out = null;
  archiveFiles_().some(function (ss) {
    return inDb_(ss, function () {
      var d = null;
      readAll_(SHEETS.DELIVERIES).some(function (x) { if (x.token && safeEqual_(x.token, k)) { d = x; return true; } return false; });
      if (!d) return false;
      var album = null;
      readAll_(SHEETS.ALBUMS).some(function (a) { if (a.id === d.albumId) { album = a; return true; } return false; });
      out = { delivery: d, album: album };
      return true;
    });
  });
  return out;
}

/**
 * Змінює замовлення в архіві (оплата, що прийшла після перенесення). fn(order) → true, якщо змінено.
 * fn виконується поза архівом: усередині inDb_ налаштування й ціни читалися б з файлу архіву.
 */
function archiveUpdateOrder_(id, fn) {
  var files = archiveFiles_();
  for (var i = 0; i < files.length; i++) {
    var order = inDb_(files[i], function () {
      var found = null;
      readAll_(SHEETS.ORDERS).some(function (o) { if (o.id === id) { found = o; return true; } return false; });
      return found;
    });
    if (!order) continue;
    if (fn(order)) inDb_(files[i], function () { writeRow_(SHEETS.ORDERS, order); });
    return true;
  }
  return false;
}

// ---------------------------------------------------------------
// Нещодавно видалене: копія на 24 години й відновлення
// ---------------------------------------------------------------

var TRASH_ = {
  KEEP_HOURS: 24,
  CHUNK: 40000          // символів у клітинці (Google дозволяє 50 000)
};

function trashCutoff_() { return iso_(new Date(Date.now() - TRASH_.KEEP_HOURS * 3600000)); }

/**
 * Кладе копію рядків в аркуш Trash. Викликається під замком ДО видалення: копію одразу перечитуємо,
 * і якщо вона неповна — помилка, видалення не починається.
 *   parts: [[аркуш, рядки], …]; info — що показати в адмінці. Повертає номер видалення (batch).
 */
function trashPut_(kind, ref, info, parts) {
  var batch = newId_();
  var at = iso_();
  var out = [], total = 0;
  parts.forEach(function (p) {
    var chunk = [], size = 0;
    var flush = function () {
      if (!chunk.length) return;
      out.push({ id: newId_(), batch: batch, at: at, kind: kind, ref: ref, info: out.length ? null : info, sheet: p[0], count: chunk.length, rows: chunk });
      chunk = []; size = 0;
    };
    p[1].forEach(function (r) {
      var c = {};
      Object.keys(r).forEach(function (k) { if (k !== '__row') c[k] = r[k]; });
      var len = JSON.stringify(c).length + 1;
      if (size + len > TRASH_.CHUNK) flush();
      chunk.push(c); size += len; total++;
    });
    flush();
  });
  appendRows_(SHEETS.TRASH, out);
  var saved = 0;
  readAll_(SHEETS.TRASH).forEach(function (t) { if (t.batch === batch && Array.isArray(t.rows)) saved += t.rows.length; });
  if (saved !== total) {
    deleteWhere_(SHEETS.TRASH, function (t) { return t.batch === batch; });
    fail_('INTERNAL', 'Не вдалося зберегти копію для відновлення, тому нічого не видалено. Спробуйте ще раз.');
  }
  return batch;
}

/** Що ще можна відновити (для адмінки), новіші — першими. */
function trashList_() {
  var cutoff = trashCutoff_();
  var by = {}, deletedAlbums = {};
  readAll_(SHEETS.TRASH).forEach(function (t) {
    if (!t.batch || !(t.at > cutoff)) return;
    if (!by[t.batch]) by[t.batch] = { batch: t.batch, kind: t.kind, ref: t.ref, at: t.at, until: iso_(new Date(Date.parse(t.at) + TRASH_.KEEP_HOURS * 3600000)) };
    var info = t.info;
    if (info) Object.keys(info).forEach(function (k) { by[t.batch][k] = info[k]; });
    if (t.kind === 'album') deletedAlbums[t.ref] = true;
  });
  var list = Object.keys(by).map(function (k) { return by[k]; });
  // замовлення видаленого свята: спершу повертають свято
  list.forEach(function (x) { if (x.kind === 'order' && deletedAlbums[x.albumId]) x.needAlbum = true; });
  return list.sort(function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : 0; });
}

/** Прибирає копії, старші за добу (кожні 30 хвилин разом зі звіркою оплат і в щоденному запуску). */
function trashPurge_() {
  var cutoff = trashCutoff_();
  if (!readAll_(SHEETS.TRASH).some(function (t) { return !(t.at > cutoff); })) return 0;
  return withLock_(function () { return deleteWhere_(SHEETS.TRASH, function (t) { return !(t.at > cutoff); }); });
}

/** { batch } — повернути видалене свято (з усіма замовленнями) або замовлення. */
function apiRestoreDeleted_(req) {
  var batch = String(req.batch || '');
  if (!batch) fail_('BAD_REQUEST', 'Не вказано, що відновити');
  return withLock_(function () {
    var cutoff = trashCutoff_();
    var rows = readAll_(SHEETS.TRASH).filter(function (t) { return t.batch === batch && t.at > cutoff; });
    if (!rows.length) fail_('NOT_FOUND', 'Відновити вже не можна: минуло понад ' + TRASH_.KEEP_HOURS + ' години або це вже відновлено.');
    var get = function (sheet) {
      return rows.filter(function (t) { return t.sheet === sheet; }).reduce(function (a, t) { return a.concat(Array.isArray(t.rows) ? t.rows : []); }, []);
    };
    var data = { albums: get(SHEETS.ALBUMS), orders: get(SHEETS.ORDERS), items: get(SHEETS.ITEMS), deliveries: get(SHEETS.DELIVERIES) };
    var kind = rows[0].kind, renamed = false, albumId;
    if (kind === 'album') {
      albumId = rows[0].ref;
      // за цей час могли створити бланк із такою самою назвою
      var norm = function (s) { return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase(); };
      var used = {};
      readAll_(SHEETS.ALBUMS).forEach(function (a) { if (a.id !== albumId) used[norm(a.title)] = true; });
      data.albums.forEach(function (a) {
        var base = a.title, n = 1;
        while (used[norm(a.title)]) { a.title = base + ' (відновлено' + (n > 1 ? ' ' + n : '') + ')'; n++; renamed = true; }
      });
    } else {
      albumId = data.orders.length ? data.orders[0].albumId : '';
      if (!findAlbum_(albumId)) fail_('CONFLICT', 'Свята, до якого належить це замовлення, зараз немає серед бланків. Спершу поверніть свято, а потім замовлення.');
    }
    putRows_(data);
    deleteWhere_(SHEETS.TRASH, function (t) { return t.batch === batch; });
    forgetUsage_();
    return { kind: kind, renamed: renamed, album: adminAlbum_(albumId), orders: data.orders.length, trash: trashList_() };
  });
}
