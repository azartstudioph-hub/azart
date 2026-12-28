/**
 * Db.gs — робота з Google Таблицею як з базою даних.
 *
 * Принципи:
 *  - колонки читаються за назвами з першого рядка (порядок колонок не важливий);
 *  - текстові колонки завжди мають формат "@" (щоб телефон 0959... не став числом);
 *  - усі записи роблять під скриптовим замком (withLock_);
 *  - відсутні колонки/аркуші створюються автоматично.
 */

// memo — значення аркушів, уже прочитані в цьому запиті сайту (memoOn вмикає doPost): сторінка замовлення
// чи список не читають ті самі аркуші по кілька разів. Скидається після будь-якого запису в аркуш
// і при вході під замок (під замком дані завжди свіжі — інший запит міг щойно щось записати).
var DB_ = { ss: null, headers: {}, memo: {}, memoOn: false };

function ApiError_(code, message) {
  this.name = 'ApiError';
  this.code = code;
  this.message = message || code;
}
ApiError_.prototype = Object.create(Error.prototype);
ApiError_.prototype.constructor = ApiError_;

function fail_(code, message) {
  throw new ApiError_(code, message);
}

// ---------------------------------------------------------------
// Підключення до таблиці
// ---------------------------------------------------------------

function ss_() {
  if (DB_.ss) return DB_.ss;
  var id = prop_(PROPS.SHEET_ID);
  var ss = null;
  if (id) {
    ss = SpreadsheetApp.openById(id);
  } else {
    try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { ss = null; }
  }
  if (!ss) fail_('NOT_CONFIGURED', 'Таблицю не налаштовано. Запустіть функцію setup() у редакторі Apps Script.');
  DB_.ss = ss;
  return ss;
}

function typeMap_(name) {
  var map = {};
  SCHEMAS[name].forEach(function (c) { map[c[0]] = c[1]; });
  return map;
}

function isTextType_(t) { return t === 's' || t === 'j'; }

function sheet_(name) {
  var sh = ss_().getSheetByName(name);
  if (!sh) sh = createSheet_(name);
  return sh;
}

function createSheet_(name) {
  var schema = SCHEMAS[name];
  if (!schema) fail_('INTERNAL', 'Невідомий аркуш ' + name);
  var sh;
  try {
    sh = ss_().insertSheet(name);
  } catch (e) {
    // два запити водночас створюють новий аркуш (перший захід після оновлення сервера): інший устиг раніше.
    // Відкриваємо таблицю наново — цей запит міг запам'ятати, що аркуша ще немає; заголовки перевірить headers_
    SpreadsheetApp.flush();
    var fresh = SpreadsheetApp.openById(ss_().getId());
    sh = fresh.getSheetByName(name);
    if (!sh) throw e;
    DB_.ss = fresh;
    delete DB_.headers[name];
    return sh;
  }
  var names = schema.map(function (c) { return c[0]; });
  // Новий аркуш має 26 колонок, а кожна клітинка, навіть порожня, рахується в ліміт файлу
  if (sh.getMaxColumns() > names.length) sh.deleteColumns(names.length + 1, sh.getMaxColumns() - names.length);
  else if (sh.getMaxColumns() < names.length) sh.insertColumnsAfter(sh.getMaxColumns(), names.length - sh.getMaxColumns());
  sh.getRange(1, 1, 1, names.length).setValues([names]).setFontWeight('bold');
  sh.setFrozenRows(1);
  // Текстовий формат для всіх рядків, що вже існують в аркуші (далі - при додаванні).
  var rows = Math.max(sh.getMaxRows() - 1, 1);
  var types = typeMap_(name);
  var runs = textRuns_(names, types);
  runs.forEach(function (r) { sh.getRange(2, r[0], rows, r[1]).setNumberFormat('@'); });
  delete DB_.headers[name];
  return sh;
}

/** Повертає назви колонок аркуша; додає у кінець колонки зі схеми, яких бракує. */
function headers_(sh, name) {
  if (DB_.headers[name]) return DB_.headers[name];
  var lastCol = Math.max(sh.getLastColumn(), 1);
  var raw = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (v) { return String(v || '').trim(); });
  var missing = SCHEMAS[name].map(function (c) { return c[0]; }).filter(function (n) { return raw.indexOf(n) < 0; });
  if (missing.length) {
    // Перша порожня колонка в кінці заголовків
    var firstEmpty = raw.length;
    while (firstEmpty > 0 && !raw[firstEmpty - 1]) firstEmpty--;
    var need = firstEmpty + missing.length;
    if (need > sh.getMaxColumns()) sh.insertColumnsAfter(sh.getMaxColumns(), need - sh.getMaxColumns());
    sh.getRange(1, firstEmpty + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
    raw = raw.slice(0, firstEmpty).concat(missing);
  }
  DB_.headers[name] = raw;
  return raw;
}

/** Безперервні відрізки текстових колонок: [[початок(1-based), довжина], ...]. */
function textRuns_(headers, types) {
  var runs = [];
  var cur = null;
  for (var i = 0; i < headers.length; i++) {
    var t = types[headers[i]];
    if (t && isTextType_(t)) {
      if (cur && cur[0] + cur[1] === i + 1) cur[1]++;
      else { cur = [i + 1, 1]; runs.push(cur); }
    }
  }
  return runs;
}

// ---------------------------------------------------------------
// Серіалізація
// ---------------------------------------------------------------

function iso_(d) {
  return Utilities.formatDate(d || new Date(), 'UTC', "yyyy-MM-dd'T'HH:mm:ss'Z'");
}

function coerce_(type, v) {
  switch (type) {
    case 'n':
      if (v === '' || v === null || v === undefined) return 0;
      var n = Number(v);
      return isFinite(n) ? n : 0;
    case 'b':
      return v === true || String(v).toLowerCase() === 'true';
    case 'j':
      if (v === '' || v === null || v === undefined) return null;
      try { return JSON.parse(v); } catch (e) { return null; }
    default:
      if (v instanceof Date) return iso_(v);
      return v === null || v === undefined ? '' : String(v);
  }
}

function ser_(type, v) {
  switch (type) {
    case 'n': var n = Number(v); return isFinite(n) ? n : 0;
    case 'b': return !!v;
    case 'j': return JSON.stringify(v === undefined ? null : v);
    default: return v === null || v === undefined ? '' : String(v);
  }
}

// ---------------------------------------------------------------
// Читання / запис
// ---------------------------------------------------------------

/** Сирі значення аркуша (з кешу цього запиту, якщо аркуш ще не змінювали). */
function sheetValues_(name) {
  if (!DB_.memo) DB_.memo = {};
  var hit = DB_.memoOn ? DB_.memo[name] : null;
  if (hit) return hit;
  var sh = sheet_(name);
  var hs = headers_(sh, name);
  var lastRow = sh.getLastRow();
  var values = lastRow < 2 ? [] : sh.getRange(2, 1, lastRow - 1, hs.length).getValues();
  var out = { hs: hs, values: values };
  if (DB_.memoOn) DB_.memo[name] = out;
  return out;
}

/** Виконати запит сайту з кешем читань (після — кеш порожній). */
function withMemo_(fn) {
  DB_.memo = {};
  DB_.memoOn = true;
  try { return fn(); } finally { DB_.memoOn = false; DB_.memo = {}; }
}

/** Аркуш змінено — наступне читання йде в таблицю. */
function forget_(name) {
  if (DB_.memo) delete DB_.memo[name];
  if (HOT_SHEETS_[name] && !DB_.alt) {
    try { CacheService.getScriptCache().put('rowsv:' + name, Utilities.getUuid().slice(0, 8), 21600); } catch (e) { /* кеш недоступний — не страшно */ }
  }
}

// Невеликі аркуші, які читає майже кожна сторінка батьків (список свят, сторінка свята, фото груп).
// Між запитами вони тримаються в кеші до хвилини; будь-який запис через сайт кеш одразу скидає,
// а ручна правка в таблиці стане видно на сайті не пізніше ніж за хвилину.
var HOT_SHEETS_ = { Albums: true, GroupPhotos: true };
var HOT_TTL_SEC_ = 60;

function hotVersion_(cache, name) {
  var v = cache.get('rowsv:' + name);
  if (!v) { v = Utilities.getUuid().slice(0, 8); cache.put('rowsv:' + name, v, 21600); }
  return v;
}

/** Усі рядки аркуша як об'єкти (з __row - номер рядка в таблиці). Щоразу нові об'єкти — їх можна змінювати. */
function readAll_(name) {
  // запит сайту поза замком: невеликі «гарячі» аркуші — з кешу між запитами (див. HOT_SHEETS_)
  var hot = DB_.memoOn && !DB_.locked && !DB_.alt && HOT_SHEETS_[name];
  var cache = null, key = '';
  if (hot) {
    try {
      cache = CacheService.getScriptCache();
      // версію беремо ДО читання таблиці: якщо хтось запише між ними, наш знімок ляже під стару версію й не знадобиться
      key = 'rows:' + name + ':' + hotVersion_(cache, name);
      var raw = cache.get(key);
      if (raw) return JSON.parse(raw);
    } catch (e) { cache = null; }
  }
  var list = readSheet_(name);
  if (cache) {
    try { var s = JSON.stringify(list); if (s.length < 90000) cache.put(key, s, HOT_TTL_SEC_); } catch (e2) { /* завеликий — без кешу */ }
  }
  return list;
}

function readSheet_(name) {
  var cached = sheetValues_(name);
  var hs = cached.hs;
  var values = cached.values;
  if (!values.length) return [];
  var types = typeMap_(name);
  var keyName = SCHEMAS[name][0][0];
  var keyIdx = hs.indexOf(keyName);
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    if (row[keyIdx] === '' || row[keyIdx] === null) continue;
    var o = { __row: i + 2 };
    for (var c = 0; c < hs.length; c++) {
      if (!hs[c]) continue;
      o[hs[c]] = coerce_(types[hs[c]] || 's', row[c]);
    }
    out.push(o);
  }
  return out;
}

function toRow_(hs, types, obj) {
  return hs.map(function (h) {
    return h && Object.prototype.hasOwnProperty.call(obj, h) ? ser_(types[h] || 's', obj[h]) : '';
  });
}

function appendRows_(name, objs) {
  if (!objs.length) return;
  forget_(name);
  var sh = sheet_(name);
  var hs = headers_(sh, name);
  var types = typeMap_(name);
  var rows = objs.map(function (o) { return toRow_(hs, types, o); });
  var start = Math.max(sh.getLastRow(), 1) + 1;
  var need = start + rows.length - 1;
  try {
    if (need > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), need - sh.getMaxRows() + 200);
    textRuns_(hs, types).forEach(function (r) {
      sh.getRange(start, r[0], rows.length, r[1]).setNumberFormat('@');
    });
    sh.getRange(start, 1, rows.length, hs.length).setValues(rows);
  } catch (e) {
    if (isCellLimitError_(e)) { dbFullAlert_(); fail_('DB_FULL', 'Сервер тимчасово не може зберегти дані. Ми вже знаємо про це — спробуйте, будь ласка, пізніше.'); }
    throw e;
  }
}

/** Google відмовив: файл таблиці досяг ліміту клітинок. */
function isCellLimitError_(e) {
  return /limit of [\d,. ]+ cells|above the limit|ліміт.*клітин/i.test(String((e && e.message) || e));
}

/**
 * Виконує fn з іншою таблицею як базою (архів): readAll_, appendRows_ тощо працюють з нею.
 * Після виконання повертає основну таблицю.
 */
function inDb_(ss, fn) {
  var prev = { ss: DB_.ss, headers: DB_.headers, memo: DB_.memo, alt: DB_.alt };
  DB_.ss = ss;
  DB_.headers = {};
  DB_.memo = {};
  DB_.alt = true;                                     // інша таблиця (архів): спільний кеш не чіпаємо
  try { return fn(); } finally { DB_.ss = prev.ss; DB_.headers = prev.headers; DB_.memo = prev.memo; DB_.alt = prev.alt; }
}

/**
 * Повністю переписує рядок (об'єкт має містити __row з readAll_).
 * Текстові колонки щоразу отримують формат «@»: інакше в старих рядках колонок, доданих пізніше,
 * ім'я на кшталт «=IMPORTDATA(...)» стало б формулою, а телефон — числом.
 */
function writeRow_(name, obj) {
  forget_(name);
  var sh = sheet_(name);
  var hs = headers_(sh, name);
  var types = typeMap_(name);
  var row = toRow_(hs, types, obj);
  textRuns_(hs, types).forEach(function (r) { sh.getRange(obj.__row, r[0], 1, r[1]).setNumberFormat('@'); });
  sh.getRange(obj.__row, 1, 1, hs.length).setValues([row]);
}

/**
 * Видаляє рядки, для яких shouldDelete(obj) === true. Повертає кількість видалених.
 * Рядки видаляються саме як рядки (знизу вгору, суцільними блоками), а аркуш не переписується:
 * ваші формули у власних колонках, кольори й нотатки лишаються при своїх рядках, а ручна правка
 * в інших рядках у цей момент не губиться.
 */
function deleteWhere_(name, shouldDelete) {
  var sh = sheet_(name);
  var hs = headers_(sh, name);
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return 0;
  var types = typeMap_(name);
  var values = sh.getRange(2, 1, lastRow - 1, hs.length).getValues();
  var del = [];
  var keep = [];
  for (var i = 0; i < values.length; i++) {
    var o = {};
    for (var c = 0; c < hs.length; c++) { if (hs[c]) o[hs[c]] = coerce_(types[hs[c]] || 's', values[i][c]); }
    if (shouldDelete(o)) del.push(i + 2);
    else keep.push(values[i]);
  }
  if (!del.length) return 0;
  forget_(name);
  var pieces = 0;
  for (var q = 0; q < del.length; q++) { if (q === 0 || del[q - 1] !== del[q] - 1) pieces++; }
  if (pieces > 150) {
    // дуже розкидані рядки (сотні окремих шматків) — один перезапис швидший за сотні видалень
    if (keep.length) {
      textRuns_(hs, types).forEach(function (r) { sh.getRange(2, r[0], keep.length, r[1]).setNumberFormat('@'); });
      sh.getRange(2, 1, keep.length, hs.length).setValues(keep);
    }
    sh.getRange(2 + keep.length, 1, values.length - keep.length, hs.length).clearContent();
    return del.length;
  }
  // суцільні блоки знизу вгору: номери вищих рядків не зсуваються
  var blocks = [];
  for (var k = del.length - 1; k >= 0; k--) {
    var end = del[k], start = end;
    while (k > 0 && del[k - 1] === start - 1) { start--; k--; }
    blocks.push([start, end - start + 1]);
  }
  blocks.forEach(function (b) {
    // аркуш не може лишитися зовсім без рядків під заголовком — останній рядок очищуємо, а не видаляємо
    if (b[0] + b[1] - 1 >= sh.getMaxRows() && b[0] === 2) {
      if (b[1] > 1) sh.deleteRows(3, b[1] - 1);
      sh.getRange(2, 1, 1, sh.getMaxColumns()).clearContent();
    } else {
      sh.deleteRows(b[0], b[1]);
    }
  });
  return del.length;
}

// ---------------------------------------------------------------
// Замок і ідемпотентність
// ---------------------------------------------------------------

function withLock_(fn) {
  if (DB_.locked) return fn();                  // уже під замком (вкладений виклик)
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(AZART.LOCK_WAIT_MS)) fail_('BUSY', 'Сервер зайнятий, спробуйте ще раз за кілька секунд.');
  DB_.locked = true;
  DB_.memo = {};                                  // під замком читаємо свіже
  try {
    return fn();
  } finally {
    DB_.locked = false;
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------
// Журнал подій для адміністратора (аркуш Events)
// ---------------------------------------------------------------

var EVENTS_ = { QUEUE_PROP: 'EVENTS_QUEUE', QUEUE_MAX: 25, PER_HOUR: 150, DEDUPE_SEC: 600, KEEP_DAYS: 120 };

/**
 * Записує подію: збій оплати, пошти, Telegram, фонового запуску тощо. Адміністратор бачить їх у «Звітах».
 * Ніколи не кидає винятків. Однакова подія частіше ніж раз на 10 хвилин не дублюється.
 * Якщо таблиця зайнята, подія чекає в черзі (властивість скрипта) і запишеться наступним разом.
 */
function logEvent_(level, kind, title, details, ref) {
  try {
    console.log('[' + level + '] ' + kind + ': ' + title + (details ? ' — ' + details : ''));
    var cache = CacheService.getScriptCache();
    var sig = 'ev:' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, kind + '|' + title + '|' + (ref || ''))).slice(0, 22);
    if (cache.get(sig)) return false;
    cache.put(sig, '1', EVENTS_.DEDUPE_SEC);
    if (!rateLimit_('events', EVENTS_.PER_HOUR, 3600)) return false;
    var row = {
      id: newId_(), at: iso_(), level: level === 'error' || level === 'warn' ? level : 'info',
      kind: str_(kind, 20), title: str_(title, 200), details: str_(details, 1000), ref: str_(ref, 100)
    };
    if (DB_.locked) { appendRows_(SHEETS.EVENTS, [row]); return true; }
    var lock = LockService.getScriptLock();
    if (lock.tryLock(3000)) {
      DB_.locked = true;
      try { appendRows_(SHEETS.EVENTS, queuedEvents_(true).concat([row])); }
      finally { DB_.locked = false; lock.releaseLock(); }
      return true;
    }
    var q = queuedEvents_(false);
    q.push(row);
    setProp_(EVENTS_.QUEUE_PROP, JSON.stringify(q.slice(-EVENTS_.QUEUE_MAX)));
    return true;
  } catch (e) {
    try { console.error('Подію не записано: ' + (e && e.message)); } catch (e2) { /* нічого */ }
    return false;
  }
}

/** Події, що чекали в черзі; take — забрати їх із черги. */
function queuedEvents_(take) {
  var raw = prop_(EVENTS_.QUEUE_PROP);
  if (!raw) return [];
  var q = [];
  try { q = JSON.parse(raw) || []; } catch (e) { q = []; }
  if (take) setProp_(EVENTS_.QUEUE_PROP, '');
  return Array.isArray(q) ? q : [];
}

/** Записати події з черги (викликати під withLock_). */
function flushEvents_() {
  var q = queuedEvents_(true);
  if (q.length) appendRows_(SHEETS.EVENTS, q);
  return q.length;
}

function newId_() { return Utilities.getUuid(); }

function newSecret_() { return Utilities.getUuid().replace(/-/g, '').slice(0, 24); }

// ---------------------------------------------------------------
// Ціни та налаштування (аркуші key/value)
// ---------------------------------------------------------------

function getPrices_() {
  var out = {};
  Object.keys(PRICE_DEFAULTS).forEach(function (k) { out[k] = PRICE_DEFAULTS[k]; });
  readAll_(SHEETS.PRICES).forEach(function (r) {
    if (Object.prototype.hasOwnProperty.call(PRICE_DEFAULTS, r.key)) out[r.key] = r.value;
  });
  return out;
}

function savePrices_(input) {
  var rows = readAll_(SHEETS.PRICES);
  var byKey = {};
  rows.forEach(function (r) { byKey[r.key] = r; });
  var toAppend = [];
  Object.keys(PRICE_DEFAULTS).forEach(function (k) {
    if (!Object.prototype.hasOwnProperty.call(input, k)) return;
    // порожнє поле — «не змінювати», а не 0 грн (інакше стерта випадково ціна зробила б фото безкоштовними)
    if (input[k] === '' || input[k] === null || input[k] === undefined) return;
    var n = Number(input[k]);
    if (!isFinite(n) || n < 0 || n > 1000000) fail_('BAD_REQUEST', 'Некоректне значення ціни: ' + k);
    n = Math.round(n * 100) / 100;
    if (byKey[k]) { byKey[k].value = n; writeRow_(SHEETS.PRICES, byKey[k]); }
    else toAppend.push({ key: k, value: n });
  });
  if (toAppend.length) appendRows_(SHEETS.PRICES, toAppend);
  return getPrices_();
}

/** Записати одне налаштування (аркуш Settings). Викликати під withLock_. */
function putSetting_(key, value) {
  var row = null;
  readAll_(SHEETS.SETTINGS).some(function (r) { if (r.key === key) { row = r; return true; } return false; });
  if (row) { row.value = String(value); writeRow_(SHEETS.SETTINGS, row); }
  else appendRows_(SHEETS.SETTINGS, [{ key: key, value: String(value) }]);
}

function getSettings_() {
  var out = {};
  Object.keys(SETTINGS_DEFAULTS).forEach(function (k) { out[k] = SETTINGS_DEFAULTS[k]; });
  readAll_(SHEETS.SETTINGS).forEach(function (r) {
    if (Object.prototype.hasOwnProperty.call(SETTINGS_DEFAULTS, r.key)) out[r.key] = r.value;
  });
  if (out.publicNameMode !== 'hidden') out.publicNameMode = 'short';
  return out;
}
