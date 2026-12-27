/**
 * Notify.gs — сповіщення батькам.
 *
 *  • «Сповіщення» на сайті: аркуш Notifications (рядок на кожного отримувача, прочитане/непрочитане).
 *  • Власні повідомлення адміністратора: усім, садочку, групі або одній людині (аркуш Broadcasts).
 *  • Фільтри типів: адміністратор вимикає автоматичні типи для всіх, батьки — для себе.
 *  • Дублювання: Telegram-бот, push від браузера (Web Push), email.
 *  • Адміністратору: напередодні кінця прийому — окремо про кожну групу (лист і Telegram, adminDeadlineAlerts_).
 *  • Події: новий бланк садочка; нагадування за 3 дні й в останній день прийому замовлень
 *    (щоденний тригер dailyNotifications, ставить setup()); тип 'photos' — посилання на електронні фото (Photos.gs)
 *    «посилання на електронні фото».
 *
 * Канали надсилаються після запису в скриньку; якщо канал не спрацював, сповіщення все одно
 * лишається на сайті.
 */

var NOTIFY = {
  LIST_LIMIT: 60,             // скільки останніх показувати в «Скриньці»
  KEEP_DAYS: 180,             // старші — прибирає щоденний тригер
  MAIL_RESERVE: 20,           // стільки листів на добу лишаємо для кодів відновлення пароля
  INLINE_MAX: 10,             // до стількох отримувачів — канали одразу, більше — окремим запуском за хвилину
  PENDING_MAX_AGE_H: 30,      // старіші невідправлені — не надсилаємо (уже неактуальні)
  MAX_TRIES: 5,               // спроб доставки, якщо канал тимчасово не працює (вичерпано ліміт листів тощо)
  CLAIM_MIN: 15,              // запуск доставки, що «взяв» сповіщення й обірвався, — через стільки хвилин повторюємо
  RETRY_MIN: 120,             // невдалу доставку повторюємо приблизно через стільки хвилин
  TG_CODE_TTL_SEC: 30 * 60,
  PUSH_HOSTS: /^https:\/\/([a-z0-9-]+\.)*(fcm\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com|push\.api\.chromium\.org)\//i
};

// ---------------------------------------------------------------
// Типи сповіщень і фільтри
// ---------------------------------------------------------------

// pref — ключ фільтра: blank — новий бланк, dl3 — за 3 дні до кінця прийому, dl0 — останній день,
// photos — посилання на електронні фото (Photos.gs), manual — повідомлення від студії.
var NOTIFY_TYPES = ['blank', 'dl3', 'dl0', 'photos', 'manual'];
var NOTIFY_AUTO = ['blank', 'dl3', 'dl0', 'photos'];   // ці адміністратор може вимкнути для всіх

function splitList_(s) {
  return String(s || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
}

/** Що вимкнув адміністратор: { auto: усі автоматичні увімкнено?, off: [вимкнені типи] }. */
function notifyGlobal_() {
  var st = getSettings_();
  return { auto: st.notifyAuto !== 'off', off: splitList_(st.notifyOff).filter(function (t) { return NOTIFY_AUTO.indexOf(t) >= 0; }) };
}

function notifyTypeOn_(pref) {
  if (!pref || NOTIFY_AUTO.indexOf(pref) < 0) return true;      // власні повідомлення й перевірка — завжди
  var g = notifyGlobal_();
  return g.auto && g.off.indexOf(pref) < 0;
}

function userWants_(u, pref) {
  return !pref || splitList_(u.notifyOff).indexOf(pref) < 0;
}

// ---------------------------------------------------------------
// Адреса сайту (для кнопок у Telegram і посилань у листах)
// ---------------------------------------------------------------

function siteUrl_() {
  var u = prop_(PROPS.SITE_URL) || AZART.SITE_URL;
  return /\/$/.test(u) ? u : u + '/';
}

/** Посилання з ознакою сповіщення: сайт позначить його прочитаним, коли людина перейде. */
function linkWithId_(link, id) {
  var base = link || 'index.html';
  return base + (base.indexOf('?') >= 0 ? '&' : '?') + 'ntf=' + encodeURIComponent(id);
}

function absLink_(link) {
  if (!link) return siteUrl_();
  if (/^https?:\/\//i.test(link)) return link;
  return siteUrl_() + String(link).replace(/^\/+/, '');
}

// ---------------------------------------------------------------
// Сповіщення на сайті: читання та позначки
// ---------------------------------------------------------------

function notifCacheKey_(userId) {
  var cache = CacheService.getScriptCache();
  var ver = cache.get('ntfv') || '0';
  return 'ntf:' + ver + ':' + userId;
}

function notifPublic_(n) {
  return { id: n.id, type: n.type, title: n.title, body: n.body, link: n.link, createdAt: n.createdAt, read: !!n.readAt };
}

function inboxOf_(userId) {
  var cache = CacheService.getScriptCache();
  var key = notifCacheKey_(userId);
  var hit = cache.get(key);
  if (hit) { try { return JSON.parse(hit); } catch (e) { /* перечитуємо */ } }
  // новіші — вгорі (за однакового часу — ті, що записані пізніше)
  var mine = readAll_(SHEETS.NOTIFS).filter(function (n) { return n.userId === userId; }).reverse();
  mine.sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0; });
  var out = {
    unread: mine.filter(function (n) { return !n.readAt; }).length,
    items: mine.slice(0, NOTIFY.LIST_LIMIT).map(notifPublic_)
  };
  try { cache.put(key, JSON.stringify(out), 300); } catch (e) { /* завеликий — без кешу */ }
  return out;
}

function apiNotifList_(req) {
  var me = requireUser_(req);
  var box = inboxOf_(me.id);
  if (req.unreadOnly) return { unread: box.unread, items: box.items.filter(function (n) { return !n.read; }).slice(0, 5) };
  // tg — чи підключено Telegram (сайт не пропонує «увімкнути сповіщення», якщо вже є)
  return { unread: box.unread, items: box.items, tg: !!me.tgChatId, tgAvail: !!prop_(PROPS.TELEGRAM_BOT_TOKEN) };
}

/** Позначити прочитаними: { ids: [...] } або { all: true }. */
function apiNotifRead_(req) {
  var me = requireUser_(req);
  var ids = {};
  (Array.isArray(req.ids) ? req.ids : []).slice(0, 200).forEach(function (id) { ids[String(id)] = true; });
  var all = req.all === true;
  if (!all && !Object.keys(ids).length) return inboxOf_(me.id);
  withLock_(function () {
    var now = iso_();
    updateColumn_(SHEETS.NOTIFS, 'readAt', function (n) {
      return n.userId === me.id && !n.readAt && (all || ids[n.id]) ? now : undefined;
    });
  });
  CacheService.getScriptCache().remove(notifCacheKey_(me.id));
  return inboxOf_(me.id);
}

/**
 * Змінює одну колонку в багатьох рядках за один запис.
 * fn(obj) повертає нове значення або undefined (лишити як є). Повертає кількість змінених.
 */
function updateColumn_(name, column, fn) {
  forget_(name);
  var sh = sheet_(name);
  var hs = headers_(sh, name);
  var col = hs.indexOf(column);
  var lastRow = sh.getLastRow();
  if (col < 0 || lastRow < 2) return 0;
  var types = typeMap_(name);
  var values = sh.getRange(2, 1, lastRow - 1, hs.length).getValues();
  var out = [];
  var changed = 0;
  for (var i = 0; i < values.length; i++) {
    var o = {};
    for (var c = 0; c < hs.length; c++) { if (hs[c]) o[hs[c]] = coerce_(types[hs[c]] || 's', values[i][c]); }
    var v = o.id ? fn(o) : undefined;
    if (v === undefined) out.push([values[i][col]]);
    else { out.push([ser_(types[column] || 's', v)]); changed++; }
  }
  if (changed) {
    if (isTextType_(types[column])) sh.getRange(2, col + 1, out.length, 1).setNumberFormat('@');
    sh.getRange(2, col + 1, out.length, 1).setValues(out);
  }
  return changed;
}

// ---------------------------------------------------------------
// Створення сповіщень
// ---------------------------------------------------------------

/**
 * Записує сповіщення на сайт кожному з users і надсилає по каналах.
 * n: { type, title, body, link, key } — key (необов'язково) не дає надіслати те саме двічі.
 * Повертає кількість нових сповіщень.
 */
function notifyUsers_(users, n, opts) {
  opts = opts || {};
  if (n.pref && !notifyTypeOn_(n.pref)) return 0;                 // тип вимкнув адміністратор
  users = (users || []).filter(function (u) {
    return u && u.id && u.status !== 'blocked' && (opts.force || userWants_(u, n.pref));
  });
  if (!users.length) return 0;
  var rows = withLock_(function () {
    var seen = {};
    if (n.key) readAll_(SHEETS.NOTIFS).forEach(function (x) { if (x.key === n.key) seen[x.userId] = true; });
    var now = iso_();
    var out = users.filter(function (u) { return !seen[u.id]; }).map(function (u) {
      return {
        id: newId_(), userId: u.id, type: String(n.type || 'info'), title: String(n.title || '').slice(0, 200),
        body: String(n.body || '').slice(0, 1000), link: String(n.link || '').slice(0, 300), key: n.key || '',
        createdAt: now, readAt: '', sent: ''
      };
    });
    appendRows_(SHEETS.NOTIFS, out);
    return out;
  });
  if (!rows.length) return 0;
  // усім отримувачам — свіжий список при наступному відкритті сайту
  var cache = CacheService.getScriptCache();
  cache.put('ntfv', Utilities.getUuid().slice(0, 8), 21600);
  if (opts.deliver === false) return rows.length;
  if (opts.inline || rows.length <= NOTIFY.INLINE_MAX) deliverPending();
  else scheduleDelivery_();
  return rows.length;
}

/**
 * Багато різних сповіщень за один запис (наприклад, кожному клієнту — його посилання на електронні фото).
 * entries: [{ user, n: { type, pref, title, body, link, key } }]. Аркуш читається й дописується один раз,
 * а не на кожне сповіщення: так видача на сотні замовлень не впирається в ліміт часу Apps Script.
 */
function notifyMany_(entries, opts) {
  opts = opts || {};
  var list = (entries || []).filter(function (e) {
    return e && e.user && e.user.id && e.user.status !== 'blocked' && (!e.n.pref || notifyTypeOn_(e.n.pref)) &&
      (opts.force || userWants_(e.user, e.n.pref));
  });
  if (!list.length) return 0;
  var rows = withLock_(function () {
    var seen = {};
    readAll_(SHEETS.NOTIFS).forEach(function (x) { if (x.key) seen[x.key + '|' + x.userId] = true; });
    var now = iso_();
    var out = [];
    list.forEach(function (e) {
      var n = e.n;
      if (n.key && seen[n.key + '|' + e.user.id]) return;
      if (n.key) seen[n.key + '|' + e.user.id] = true;
      out.push({
        id: newId_(), userId: e.user.id, type: String(n.type || 'info'), title: String(n.title || '').slice(0, 200),
        body: String(n.body || '').slice(0, 1000), link: String(n.link || '').slice(0, 300), key: n.key || '',
        createdAt: now, readAt: '', sent: ''
      });
    });
    appendRows_(SHEETS.NOTIFS, out);
    return out;
  });
  if (!rows.length) return 0;
  CacheService.getScriptCache().put('ntfv', Utilities.getUuid().slice(0, 8), 21600);
  if (opts.deliver !== false) { if (rows.length <= NOTIFY.INLINE_MAX) deliverPending(); else scheduleDelivery_(); }
  return rows.length;
}

/** Новий бланк — батькам цього садочка (якщо прийом замовлень відкритий). Кожному — дата його групи. */
function notifyNewAlbum_(album) {
  if (!album || !isOpen_(album)) return 0;
  var by = {};
  allUsers_().forEach(function (u) {
    // діти в цьому садочку (їх може бути кілька в різних групах): найближча ще відкрита дата
    var dates = userKids_(u).filter(function (k) { return k.kindergarten === album.kindergarten; })
      .map(function (k) { return userDeadline_(album, k); })
      .filter(function (d) { return dateOpen_(d); }).sort();
    if (!dates.length) return;                         // у груп дітей прийом уже завершено (або дітей тут немає)
    var d = dates[0];
    (by[d] = by[d] || []).push(u);
  });
  var sent = 0;
  Object.keys(by).forEach(function (d) {
    var body = 'Відкрито прийом замовлень для ' + kgLabel_(album.kindergarten) + '.';
    if (d) body += ' Замовлення приймаються до ' + dateUk_(d) + '.';
    sent += notifyUsers_(by[d], {
      type: 'blank', pref: 'blank', title: 'Нове свято: ' + album.title, body: body,
      link: 'orders.html', key: 'new:' + album.id
    });
  });
  return sent;
}

/** Номер групи з назви папки: «Група 5», «5 група», «група №5 Сонечко», «5» → 5; інакше 0 (як groupNo на сайті). */
function groupNo_(name) {
  var s = String(name || '');
  var m = s.match(/груп[аи]\D{0,4}(\d{1,2})(?!\d)/i) || s.match(/(?:^|\D)(\d{1,2})\s*-?\s*(?:а\s*)?груп/i) ||
    s.match(/^\D*?(\d{1,2})\D*$/);
  return m ? Number(m[1]) : 0;
}

/** Кінцева дата для батьків: окрема дата їхньої групи (за номером групи з профілю) або загальна дата бланка. */
function userDeadline_(album, user) {
  var n = /^\d{1,2}$/.test(String(user.groupName || '')) ? Number(user.groupName) : 0;
  if (n) {
    var found = (album.groupDeadlines || []).filter(function (g) { return groupNo_(g.group) === n; });
    if (found.length === 1) return found[0].deadline;
  }
  return String(album.deadline || '').slice(0, 10);
}

/**
 * Хто вже замовив у бланку (акаунт або телефон) — тим не нагадуємо.
 * ordered(u, n): n — номер групи дитини; замовлення в іншій групі (для іншої дитини) не рахується.
 * Без номера (n = 0) — будь-яке замовлення в бланку.
 */
function orderedIn_(albumId, orders) {
  var ordered = {};
  var mark = function (key, n) { (ordered[key] = ordered[key] || {})[n] = true; };
  orders.forEach(function (o) {
    if (o.albumId !== albumId) return;
    var n = groupNo_(o.groupName);
    if (o.userId) mark('u:' + o.userId, n);
    var p = normPhone_(o.phone);
    if (p) mark('p:' + p, n);
  });
  var hit = function (set, n) { return !!set && (!n || set[n] === true || set[0] === true); };
  return function (u, n) {
    n = Number(n) || 0;
    return hit(ordered['u:' + u.id], n) || (!!u.phone && hit(ordered['p:' + u.phone], n));
  };
}

/** Чи є в користувача дитина в цьому садочку й групі (номер). */
function hasKidIn_(u, kindergarten, n) {
  return userKids_(u).some(function (k) { return k.kindergarten === kindergarten && String(k.groupName) === String(n); });
}

/**
 * Адміністратор задав чи змінив окрему дату для групи (наприклад, додав пізніше групи 5–7) —
 * повідомити батьків цих груп, які ще не замовили. before — окремі дати до збереження.
 */
function notifyGroupDeadlines_(album, before) {
  var old = {};
  (before || []).forEach(function (g) { old[groupKey_(g.group)] = g.deadline; });
  var changed = (album.groupDeadlines || []).filter(function (g) {
    return old[groupKey_(g.group)] !== g.deadline && dateOpen_(g.deadline) && groupNo_(g.group);
  });
  if (!changed.length) return 0;
  var users = allUsers_();
  var ordered = orderedIn_(album.id, readAll_(SHEETS.ORDERS));
  var sent = 0;
  changed.forEach(function (g) {
    var n = groupNo_(g.group);
    var to = users.filter(function (u) {
      return hasKidIn_(u, album.kindergarten, n) && !ordered(u, n);
    });
    sent += notifyUsers_(to, {
      type: 'blank', pref: 'blank', title: 'Прийом замовлень: ' + album.title,
      body: 'Для групи ' + n + ' замовлення приймаються до ' + dateUk_(g.deadline) + '.',
      link: 'blanks.html?album=' + album.id, key: 'gdl:' + album.id + ':' + n + ':' + g.deadline
    });
  });
  return sent;
}

function kgLabel_(kg) {
  var s = String(kg || '').trim();
  return s.replace(/^сад(?:ок|очок)?(?=$|[\s\d№.,])\s*/i, function (m) { return m.length === s.length ? 'садочка' : 'садочка '; });
}

var MONTHS_GEN_ = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];

function dateUk_(ymd) {
  var m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? Number(m[3]) + ' ' + MONTHS_GEN_[Number(m[2]) - 1] : String(ymd || '');
}

function daysWord_(n) {
  var a = n % 10, b = n % 100;
  if (a === 1 && b !== 11) return n + ' день';
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return n + ' дні';
  return n + ' днів';
}

function daysBetween_(fromYmd, toYmd) {
  var a = Date.UTC(+fromYmd.slice(0, 4), +fromYmd.slice(5, 7) - 1, +fromYmd.slice(8, 10));
  var b = Date.UTC(+toYmd.slice(0, 4), +toYmd.slice(5, 7) - 1, +toYmd.slice(8, 10));
  return Math.round((b - a) / 86400000);
}

/** Нагадування про кінець прийому: за 3 дні (або менше, якщо бланк відкрили пізніше) і в останній день. */
function deadlineReminders_() {
  var today = todayKyiv_();
  if (!notifyTypeOn_('dl3') && !notifyTypeOn_('dl0')) return 0;
  var albums = readAll_(SHEETS.ALBUMS).map(albumFromRow_);
  var users = null, orders = null, sent = 0;
  var soon = function (d) { var x = d ? daysBetween_(today, d) : -1; return x >= 0 && x <= 3; };
  albums.forEach(function (a) {
    if (!a.deadline) return;
    // у груп може бути своя дата: нагадуємо кожному за датою його групи
    if (!soon(a.deadline) && !(a.groupDeadlines || []).some(function (g) { return soon(g.deadline); })) return;
    if (!users) {
      users = allUsers_();
      orders = readAll_(SHEETS.ORDERS);
    }
    // хто вже замовив у цьому бланку — тому не нагадуємо
    var ordered = orderedIn_(a.id, orders);
    var by = {};
    users.forEach(function (u) {
      // кожна дитина окремо: своя група — своя дата; уже замовили для цієї групи — не нагадуємо
      var mine = {};
      userKids_(u).forEach(function (k) {
        if (k.kindergarten !== a.kindergarten) return;
        if (ordered(u, Number(k.groupName) || 0)) return;
        var d = userDeadline_(a, k);
        if (soon(d) && !mine[d]) { mine[d] = true; (by[d] = by[d] || []).push(u); }
      });
    });
    Object.keys(by).forEach(function (d) {
      var days = daysBetween_(today, d);
      var tail = d === a.deadline ? '' : ':' + d;          // окрема дата групи — окреме нагадування
      var n = days === 0
        ? { title: 'Сьогодні останній день прийому замовлень', body: '«' + a.title + '» — встигніть оформити замовлення сьогодні.', key: 'dl0:' + a.id + tail }
        : { title: 'Скоро кінець прийому замовлень', body: '«' + a.title + '» — замовлення приймаються до ' + dateUk_(d) + '. ' + (days === 1 ? 'Лишився ' : 'Лишилось ') + daysWord_(days) + '.', key: 'dl3:' + a.id + tail };
      n.type = 'deadline';
      n.pref = days === 0 ? 'dl0' : 'dl3';
      n.link = 'orders.html';
      sent += notifyUsers_(by[d], n, { deliver: false });
    });
  });
  return sent;
}

// ---------------------------------------------------------------
// Сповіщення адміністратору: напередодні кінця прийому — окремо для кожної групи
// ---------------------------------------------------------------
// Батьки отримують нагадування своєї групи, а адміністратору зручно бачити всі групи:
// щодня (тригер dailyNotifications) для кожної групи, у якої завтра останній день прийому,
// приходить окреме повідомлення — скільки замовлень і скільки батьків ще не замовили.
// Канали: лист на адреси адміністраторів і Telegram (чати, підключені в адмінці).

var ADMIN_ALERT = {
  PROP_DL: 'ADMIN_ALERT_DL',          // 'off' — не надсилати
  PROP_EMAIL: 'ADMIN_ALERT_EMAIL',    // 'off' — без листів (лише Telegram)
  PROP_TG: 'ADMIN_TG_CHATS',          // [{ chat, name }] — підключені чати адміністратора
  PROP_TG_CODE: 'ADMIN_TG_CODE',      // 'КОД|до коли (мс)' — одноразовий код прив'язки
  PROP_SENT: 'ADMIN_ALERT_SENT',      // старе місце позначок «вже повідомлено» (тепер — аркуш Events)
  KEEP_DAYS: 14
};

function adminTgChats_() {
  try {
    var a = JSON.parse(prop_(ADMIN_ALERT.PROP_TG) || '[]');
    return Array.isArray(a) ? a.filter(function (x) { return x && x.chat; }) : [];
  } catch (e) { return []; }
}

function setAdminTgChats_(list) { setProp_(ADMIN_ALERT.PROP_TG, JSON.stringify(list || [])); }

function dropAdminChat_(chat) {
  var list = adminTgChats_();
  var left = list.filter(function (c) { return String(c.chat) !== String(chat); });
  if (left.length !== list.length) setAdminTgChats_(left);
  return list.length - left.length;
}

function adminAlertsOut_() {
  return {
    deadlines: prop_(ADMIN_ALERT.PROP_DL) !== 'off',
    email: prop_(ADMIN_ALERT.PROP_EMAIL) !== 'off',
    emails: adminEmails_(),
    telegram: !!prop_(PROPS.TELEGRAM_BOT_TOKEN),
    tg: adminTgChats_().map(function (c) { return { name: c.name || '' }; })
  };
}

/** Чи є куди надсилати адміністратору. */
function adminHasChannel_() {
  return (!!prop_(PROPS.TELEGRAM_BOT_TOKEN) && adminTgChats_().length > 0) ||
    (prop_(ADMIN_ALERT.PROP_EMAIL) !== 'off' && adminEmails_().length > 0);
}

/** Одне повідомлення адміністратору: { title, lines: [...], link, button } → { tg, mail }. */
function adminSend_(n) {
  var out = { tg: 0, mail: 0 };
  var url = absLink_(n.link || 'admin.html');
  if (prop_(PROPS.TELEGRAM_BOT_TOKEN)) {
    adminTgChats_().forEach(function (c) {
      var p = { chat_id: c.chat, text: '<b>' + escHtml_(n.title) + '</b>\n' + n.lines.map(escHtml_).join('\n'), parse_mode: 'HTML', disable_web_page_preview: true };
      if (/^https:\/\//.test(url)) p.reply_markup = { inline_keyboard: [[{ text: n.button || 'Відкрити', url: url }]] };
      try {
        var r = tgApi_('sendMessage', p);
        if (r.ok) out.tg++;
        else if (r.status === 403) dropAdminChat_(c.chat);          // бота заблокували
      } catch (e) { console.error('Telegram адміністратору: ' + (e && e.message)); logEvent_('warn', 'tg', 'Telegram адміністратору не надіслано', String((e && e.message) || e), ''); }
    });
  }
  var to = prop_(ADMIN_ALERT.PROP_EMAIL) !== 'off' ? adminEmails_() : [];
  if (to.length) {
    var left = 0;
    try { left = MailApp.getRemainingDailyQuota(); } catch (e) { left = 0; }
    if (left > NOTIFY.MAIL_RESERVE) {
      try {
        MailApp.sendEmail({
          to: to.join(','), subject: 'AZART: ' + n.title, name: 'AZART',
          body: n.lines.join('\n') + '\n\n' + url,
          htmlBody: '<p><b>' + escHtml_(n.title) + '</b></p>' + n.lines.map(function (l) { return '<p>' + escHtml_(l) + '</p>'; }).join('') +
            '<p><a href="' + escHtml_(url) + '" style="display:inline-block;padding:10px 18px;background:#2266f2;color:#fff;border-radius:10px;text-decoration:none">' + escHtml_(n.button || 'Відкрити') + '</a></p>'
        });
        out.mail = to.length;
      } catch (e) { console.error('Лист адміністратору не надіслано: ' + (e && e.message)); logEvent_('error', 'mail', 'Лист адміністратору не надіслано', String((e && e.message) || e), ''); }
    } else {
      logEvent_('warn', 'mail', 'Лист адміністратору не надіслано: закінчився денний ліміт листів', n.title, '');
    }
  }
  return out;
}

function addDaysYmd_(ymd, n) {
  var d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) + n * 86400000);
  return d.toISOString().slice(0, 10);
}

/**
 * Групи бланка: підпапки на Google Диску (якщо потрібні всі групи), а також групи із замовлень
 * і з окремих дат — щоб не пропустити групу, якої вже чи ще немає в папці.
 */
function adminAlbumGroups_(a, orders, withDrive) {
  var list = [], seen = {};
  var add = function (name, id) {
    name = cleanGroupName_(name);
    var k = groupKey_(name);
    if (seen[k]) { if (id && !seen[k].id) seen[k].id = id; return; }
    seen[k] = { name: name, id: id || '' };
    list.push(seen[k]);
  };
  if (withDrive && a.driveFolderId) {
    try {
      (driveChildren_([a.driveFolderId], 'folders')[a.driveFolderId] || []).forEach(function (f) { add(f.name, f.id); });
    } catch (e) { console.warn('Групи бланка «' + a.title + '» з Диска: ' + (e && e.message)); }
  }
  orders.forEach(function (o) { if (o.albumId === a.id) add(o.groupName || '', o.groupFolderId); });
  (a.groupDeadlines || []).forEach(function (g) { add(g.group, ''); });
  // замовлення без групи — лише якщо в бланку взагалі немає груп
  if (list.length > 1) list = list.filter(function (g) { return g.name; });
  return list.sort(function (x, y) {
    var nx = groupNo_(x.name) || 999, ny = groupNo_(y.name) || 999;
    return nx - ny || String(x.name).localeCompare(String(y.name), 'uk');
  });
}

/** Текст повідомлення про одну групу. */
function adminGroupAlert_(a, g, d, isToday, orders, users) {
  var mine = orders.filter(function (o) {
    return o.albumId === a.id && (g.id ? o.groupFolderId === g.id || groupKey_(o.groupName) === groupKey_(g.name) : groupKey_(o.groupName) === groupKey_(g.name));
  });
  var sum = mine.reduce(function (s, o) { return s + (Number(o.totalPrice) || 0); }, 0);
  var who = g.name ? ' · ' + g.name : '';
  var lines = [
    (a.kindergarten || '') + who + '. Замовлення приймаються до ' + dateUk_(d) + ' включно — ' +
      (isToday ? 'сьогодні' : 'завтра') + ' останній день.',
    mine.length ? 'Замовлень у групі: ' + mine.length + ' на ' + formatUah_(sum) + ' грн.' : 'Замовлень у групі поки немає.'
  ];
  var n = groupNo_(g.name);
  if (n) {
    var ordered = orderedIn_(a.id, orders);
    var parents = users.filter(function (u) { return u.status !== 'blocked' && hasKidIn_(u, a.kindergarten, n); });
    var waiting = parents.filter(function (u) { return !ordered(u, n); }).length;
    if (parents.length) lines.push('Батьків цієї групи з акаунтом на сайті: ' + parents.length + ', ще не замовили: ' + waiting + '.');
  }
  var link = g.id
    ? 'album-orders.html?album=' + encodeURIComponent(a.id) + '&group=' + encodeURIComponent(g.id) + '&groupName=' + encodeURIComponent(g.name)
    : 'album-orders.html?album=' + encodeURIComponent(a.id);
  return {
    title: '«' + a.title + '»' + (g.name ? ' — ' + g.name : '') + ': ' + (isToday ? 'сьогодні' : 'завтра') + ' останній день прийому',
    lines: lines, link: link, button: 'Замовлення групи'
  };
}

function formatUah_(n) {
  var s = String(Math.round((Number(n) || 0) * 100) / 100);
  var parts = s.split('.');
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return parts.join(',');
}

/**
 * Що вже повідомлено адміністратору: { 'бланк|група|дата': день }. Зберігається в аркуші Events
 * (подія kind='alert', ref — ключ), а не у властивості скрипта: та вміщує лише 9 КБ.
 * Старі позначки з властивості (до оновлення) теж враховуються.
 */
function adminSentMap_(today) {
  var map = {};
  try { map = JSON.parse(prop_(ADMIN_ALERT.PROP_SENT) || '{}') || {}; } catch (e) { map = {}; }
  var cutoff = addDaysYmd_(today, -ADMIN_ALERT.KEEP_DAYS);
  readAll_(SHEETS.EVENTS).forEach(function (ev) {
    if (ev.kind === 'alert' && ev.ref) map[ev.ref] = String(ev.at || '').slice(0, 10) || today;
  });
  Object.keys(map).forEach(function (k) { if (!(map[k] >= cutoff)) delete map[k]; });
  return map;
}

/** Позначка «повідомлено адміністратору» — рядок у журналі подій. */
function markAdminSent_(key, title) {
  withLock_(function () {
    appendRows_(SHEETS.EVENTS, [{ id: newId_(), at: iso_(), level: 'info', kind: 'alert', title: str_('Адміністратору: ' + title, 200), details: '', ref: str_(key, 100) }]);
  });
}

/**
 * Щоденно: для кожної групи, у якої завтра останній день прийому, — окреме повідомлення адміністратору.
 * Якщо дату поставили так, що напередодні вже минуло, — повідомлення в сам останній день.
 */
function adminDeadlineAlerts_() {
  if (prop_(ADMIN_ALERT.PROP_DL) === 'off' || !adminHasChannel_()) return 0;
  var today = todayKyiv_();
  var tomorrow = addDaysYmd_(today, 1);
  var soon = function (d) { return d === today || d === tomorrow; };
  var sent = adminSentMap_(today);
  var orders = null, users = null, count = 0;
  loadAlbums_().forEach(function (a) {
    var own = (a.groupDeadlines || []).some(function (g) { return soon(g.deadline); });
    if (!soon(a.deadline) && !own) return;
    if (!orders) { orders = readAll_(SHEETS.ORDERS); users = allUsers_(); }
    // загальна дата бланка завтра — потрібні всі групи (з Диска); інакше вистачить груп з окремими датами
    adminAlbumGroups_(a, orders, soon(a.deadline)).forEach(function (g) {
      var d = groupDeadline_(a, g.name);
      if (!soon(d)) return;
      var key = a.id + '|' + groupKey_(g.name) + '|' + d;
      if (sent[key]) return;
      var msg = adminGroupAlert_(a, g, d, d === today, orders, users);
      var r = adminSend_(msg);
      if (r.tg || r.mail) { sent[key] = today; markAdminSent_(key, msg.title); count++; }
    });
  });
  // стара властивість більше не потрібна (позначки — в аркуші)
  if (prop_(ADMIN_ALERT.PROP_SENT)) setProp_(ADMIN_ALERT.PROP_SENT, '');
  return count;
}

// --- налаштування в адмінці («Сповіщення» → «Для мене») ---------------------------------------

function apiAdminAlerts_() {
  return { alerts: adminAlertsOut_() };
}

/** { deadlines: true|false, email: true|false } */
function apiAdminSetAlerts_(req) {
  if (typeof req.deadlines === 'boolean') setProp_(ADMIN_ALERT.PROP_DL, req.deadlines ? 'on' : 'off');
  if (typeof req.email === 'boolean') setProp_(ADMIN_ALERT.PROP_EMAIL, req.email ? 'on' : 'off');
  return { alerts: adminAlertsOut_() };
}

/** Посилання «відкрити бота» з одноразовим кодом: чат, у якому натиснуть «Start», отримуватиме сповіщення адміністратора. */
function apiAdminTgLink_() {
  if (!rateLimit_('admtglink', 20, 3600)) fail_('TOO_MANY', 'Забагато спроб. Спробуйте пізніше.');
  var bot = tgBotName_();
  var code = 'adm' + randomCode_(24);
  setProp_(ADMIN_ALERT.PROP_TG_CODE, code + '|' + (Date.now() + NOTIFY.TG_CODE_TTL_SEC * 1000));
  return { url: 'https://t.me/' + bot + '?start=' + code, bot: bot };
}

/** Сайт питає, чи вже натиснули «Start». */
function apiAdminTgCheck_() {
  if (rateLimit_('admtgpoll', 1, 2)) {
    try { tgProcessUpdates_(); } catch (e) { console.error('Telegram: ' + (e && e.message)); }
  }
  return { alerts: adminAlertsOut_() };
}

function apiAdminTgUnlink_() {
  var chats = adminTgChats_();
  setAdminTgChats_([]);
  setProp_(ADMIN_ALERT.PROP_TG_CODE, '');
  chats.forEach(function (c) {
    try { tgApi_('sendMessage', { chat_id: c.chat, text: 'Сповіщення адміністратора AZART вимкнено.' }); } catch (e) { /* не критично */ }
  });
  return { alerts: adminAlertsOut_() };
}

/** Перевірка: пробне повідомлення на всі канали адміністратора. */
function apiAdminAlertTest_() {
  if (!rateLimit_('admalerttest', 5, 600)) fail_('TOO_MANY', 'Забагато перевірок. Спробуйте за кілька хвилин.');
  if (!adminHasChannel_()) fail_('NOT_CONFIGURED', 'Немає куди надсилати: увімкніть листи або підключіть Telegram.');
  var r = adminSend_({
    title: 'Перевірка сповіщень адміністратора',
    lines: ['Так виглядатимуть повідомлення напередодні кінця прийому замовлень — окремо для кожної групи.'],
    link: 'admin.html', button: 'Відкрити адмінку'
  });
  return { tg: r.tg, mail: r.mail, alerts: adminAlertsOut_() };
}

/**
 * Щоденний запуск (тригер ставить setup(), ≈ 9:00 за Києвом): нагадування, доставка відкладеного,
 * сповіщення адміністратору, Telegram (підключення / відписки), звірка оплат, прибирання старого,
 * обслуговування бази. Кожна частина — окремо: збій однієї (наприклад, таблиця зайнята) не скасовує інші,
 * а адміністратор бачить його в «Звітах».
 */
function dailyNotifications() {
  var out = [];
  var part = function (name, fn) {
    try {
      var r = fn();
      if (r !== undefined && r !== null && r !== '') out.push(name + ': ' + (typeof r === 'object' ? JSON.stringify(r) : r));
    } catch (e) {
      out.push(name + ': ПОМИЛКА ' + ((e && e.message) || e));
      logEvent_('error', 'daily', 'Щоденний запуск: «' + name + '» не виконано', String((e && e.message) || e), '');
    }
  };
  part('Події з черги', function () { return withLock_(flushEvents_) || ''; });
  part('Нагадування батькам', deadlineReminders_);
  part('Доставка', function () { return deliverPending().sent; });
  // адміністратору — окремо про кожну групу, у якої завтра останній день прийому
  part('Адміністратору', adminDeadlineAlerts_);
  part('Telegram', tgProcessUpdates_);
  part('Звірка оплат', payReconcile);
  part('Старі сповіщення', function () {
    var cutoff = iso_(new Date(Date.now() - NOTIFY.KEEP_DAYS * 86400000));
    return withLock_(function () { return deleteWhere_(SHEETS.NOTIFS, function (n) { return n.createdAt && n.createdAt < cutoff; }); });
  });
  part('Старі події', function () {
    var cutoff = iso_(new Date(Date.now() - EVENTS_.KEEP_DAYS * 86400000));
    return withLock_(function () { return deleteWhere_(SHEETS.EVENTS, function (n) { return n.at && n.at < cutoff; }); });
  });
  part('Звіти', function () { return typeof reportsDue_ === 'function' ? reportsDue_() : ''; });
  // стиснути аркуші, перевірити заповненість таблиці, за потреби — лист адміністратору (Archive.gs)
  part('Обслуговування бази', dbMaintenance_);
  part('Фонові запуски', function () { return ensureTriggers_().join('; '); });
  var text = out.join('. ');
  console.log(text);
  return text;
}

// ---------------------------------------------------------------
// Доставка по каналах
// ---------------------------------------------------------------

/** Відкладена доставка — окремим запуском приблизно за хвилину (щоб адмінка не чекала) або пізніше (повтор). */
function scheduleDelivery_(afterMin) {
  try {
    var exists = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'deliverPending'; });
    if (!exists) ScriptApp.newTrigger('deliverPending').timeBased().after((afterMin || 1) * 60 * 1000).create();
  } catch (e) {
    // немає дозволу на тригери — надсилаємо одразу (але не повтор, щоб не зациклитись)
    console.error('Тригер доставки: ' + (e && e.message));
    if (!afterMin) deliverPending();
  }
}

/**
 * Стан доставки сповіщення (колонка sent):
 *   ''  — ще не надсилали; 'y' — доставлено; 'old' — застаріло;
 *   'r:<спроб>:<канали>:<мітка часу>' — частину каналів не доставлено, повторити (канали: t — Telegram, p — push, m — лист);
 *   'w:<мітка часу>:<спроб>:<канали>' — саме зараз надсилається (якщо запуск обірвався — повторимо згодом).
 */
function deliveryState_(v) {
  var s = String(v || '');
  if (s === 'y' || s === 'old') return { final: true };
  var m = /^r:(\d+):([tpm]*)(?::(\d+))?$/.exec(s);
  if (m) return { tries: Number(m[1]), done: m[2], last: Number(m[3] || 0) };
  m = /^w:(\d+):(\d+):([tpm]*)$/.exec(s);
  if (m) return { claimed: Number(m[1]), tries: Number(m[2]), done: m[3] };
  return { tries: 0, done: '' };
}

/**
 * Надсилає всі ще не надіслані сповіщення (Telegram, push, email).
 * Позначка «доставлено» ставиться лише після успіху: якщо закінчилась денна квота листів чи запуск обірвався,
 * решта піде наступного разу (до NOTIFY.MAX_TRIES спроб, поки сповіщення ще актуальне).
 */
function deliverPending() {
  // разовий тригер прибираємо, щоб не накопичувались
  try {
    ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'deliverPending') ScriptApp.deleteTrigger(t); });
  } catch (e) { /* немає дозволу — не страшно */ }
  var now = Date.now();
  var minAt = iso_(new Date(now - NOTIFY.PENDING_MAX_AGE_H * 3600000));
  var expired = 0, waiting = 0;
  var pending = withLock_(function () {
    var list = [];
    updateColumn_(SHEETS.NOTIFS, 'sent', function (n) {
      var st = deliveryState_(n.sent);
      if (st.final) return undefined;
      if (st.claimed && now - st.claimed < NOTIFY.CLAIM_MIN * 60000) return undefined;   // надсилається іншим запуском
      if (n.createdAt < minAt || st.tries >= NOTIFY.MAX_TRIES) { if (st.tries) expired++; return 'old'; }
      // невдала спроба була нещодавно — повторимо пізніше, не витрачаючи спроби
      if (st.last && now - st.last < NOTIFY.RETRY_MIN * 60000 * 0.9) { waiting++; return undefined; }
      list.push({ n: n, tries: st.tries, done: st.done });
      return 'w:' + now + ':' + st.tries + ':' + st.done;
    });
    return list;
  });
  if (expired) logEvent_('error', 'notify', 'Не доставлено сповіщень: ' + expired, 'Після кількох спроб частину сповіщень так і не вдалося надіслати (Telegram, push чи листом). На сайті вони є.', '');
  if (!pending.length) { if (waiting) scheduleDelivery_(NOTIFY.RETRY_MIN); return { sent: 0 }; }
  var users = {};
  allUsers_().forEach(function (u) { users[u.id] = u; });
  var subs = {};
  readAll_(SHEETS.PUSH).forEach(function (s) { (subs[s.userId] = subs[s.userId] || []).push(s); });

  var tg = [], push = [], mail = [];
  pending.forEach(function (p) {
    var u = users[p.n.userId];
    p.need = '';
    if (!u || u.status === 'blocked') return;
    if (u.tgChatId) { p.need += 't'; if (p.done.indexOf('t') < 0) tg.push({ u: u, n: p.n, p: p }); }
    if (subs[u.id]) { p.need += 'p'; if (p.done.indexOf('p') < 0) subs[u.id].forEach(function (s) { push.push({ u: u, n: p.n, s: s, p: p }); }); }
    if (u.email && u.emailNotify !== 'off') { p.need += 'm'; if (p.done.indexOf('m') < 0) mail.push({ u: u, n: p.n, p: p, other: !!(u.tgChatId || subs[u.id]) }); }
  });
  var r = { sent: pending.length, tg: 0, push: 0, mail: 0, retry: 0 };
  try { r.tg = tgSendMany_(tg); } catch (e) { logEvent_('error', 'tg', 'Telegram: сповіщення не надіслано', String((e && e.message) || e), ''); }
  try { r.push = pushSendMany_(push); } catch (e) { logEvent_('warn', 'push', 'Push: сповіщення не надіслано', String((e && e.message) || e), ''); }
  try { r.mail = mailSendMany_(mail); } catch (e) { logEvent_('error', 'mail', 'Листи: сповіщення не надіслано', String((e && e.message) || e), ''); }

  // канал доставлено, якщо вдалося (або отримувач більше недоступний: заблокував бота, підписка недійсна)
  var res = {};
  pending.forEach(function (p) { res[p.n.id] = p; p.ok = {}; });
  tg.forEach(function (x) { if (x.ok !== false) x.p.ok.t = true; });
  var pushOk = {};
  push.forEach(function (x) { if (pushOk[x.p.n.id] !== false) pushOk[x.p.n.id] = x.ok !== false; });
  Object.keys(pushOk).forEach(function (id) { if (pushOk[id]) res[id].ok.p = true; });
  mail.forEach(function (x) { if (x.ok === true) x.p.ok.m = true; });
  withLock_(function () {
    updateColumn_(SHEETS.NOTIFS, 'sent', function (n) {
      var p = res[n.id];
      if (!p) return undefined;
      var done = '';
      'tpm'.split('').forEach(function (c) {
        if (p.need.indexOf(c) < 0 || p.done.indexOf(c) >= 0 || p.ok[c]) done += c;
      });
      if (done.length === 3) return 'y';
      r.retry++;
      return 'r:' + (p.tries + 1) + ':' + done + ':' + Date.now();
    });
  });
  if (r.retry || waiting) scheduleDelivery_(NOTIFY.RETRY_MIN);
  return r;
}

// --- email -------------------------------------------------------------------

function escHtml_(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function mailSendMany_(list) {
  if (!list.length) return 0;
  // спершу ті, кому більше нічим не повідомити
  list.sort(function (a, b) { return (a.other ? 1 : 0) - (b.other ? 1 : 0); });
  var sent = 0;
  for (var i = 0; i < list.length; i++) {
    var left = 0;
    try { left = MailApp.getRemainingDailyQuota(); } catch (e) { left = 0; }
    if (left <= NOTIFY.MAIL_RESERVE) {
      logEvent_('error', 'mail', 'Закінчився денний ліміт листів: не надіслано ' + (list.length - i),
        'Листи підуть пізніше автоматично. Частину ліміту залишено для кодів відновлення пароля.', '');
      break;
    }
    var n = list[i].n;
    var url = absLink_(linkWithId_(n.link, n.id));
    var settings = absLink_('settings.html#notify');
    try {
      MailApp.sendEmail({
        to: list[i].u.email,
        subject: n.title,
        name: 'AZART',
        body: n.title + '\n\n' + n.body + '\n\n' + url + '\n\n—\nВимкнути листи: ' + settings,
        htmlBody: '<p style="font-size:16px;font-weight:600">' + escHtml_(n.title) + '</p>' +
          '<p>' + escHtml_(n.body) + '</p>' +
          '<p><a href="' + escHtml_(url) + '" style="display:inline-block;padding:10px 18px;background:#2266f2;color:#fff;border-radius:10px;text-decoration:none">Відкрити на сайті</a></p>' +
          '<p style="color:#888;font-size:12px">Вимкнути листи: <a href="' + escHtml_(settings) + '">Налаштування → Сповіщення</a></p>'
      });
      sent++;
      list[i].ok = true;
    } catch (e) {
      console.error('Лист не надіслано: ' + (e && e.message));
      logEvent_('error', 'mail', 'Лист не надіслано', String((e && e.message) || e), '');
      break;   // найчастіше — вичерпано ліміт; решту надішлемо пізніше
    }
  }
  return sent;
}

// ---------------------------------------------------------------
// Налаштування сповіщень користувача
// ---------------------------------------------------------------

function notifySettingsOf_(u) {
  var subs = readAll_(SHEETS.PUSH).filter(function (s) { return s.userId === u.id; }).length;
  return {
    telegram: { available: !!prop_(PROPS.TELEGRAM_BOT_TOKEN), linked: !!u.tgChatId, name: u.tgName || '' },
    push: { devices: subs },
    email: { address: u.email || '', on: !!u.email && u.emailNotify !== 'off' },
    // типи, які можна вимкнути (без вимкнених адміністратором), і вимкнені цією людиною
    types: { available: NOTIFY_TYPES.filter(notifyTypeOn_), off: splitList_(u.notifyOff) }
  };
}

function apiNotifSettings_(req) {
  var me = requireUser_(req);
  return { settings: notifySettingsOf_(me) };
}

/** { email: true|false } */
function apiNotifPrefs_(req) {
  var me = requireUser_(req);
  var u = withLock_(function () {
    var x = findUser_('id', me.id);
    if (typeof req.email === 'boolean') x.emailNotify = req.email ? '' : 'off';
    if (Array.isArray(req.off)) x.notifyOff = req.off.map(String).filter(function (t) { return NOTIFY_TYPES.indexOf(t) >= 0; }).join(',');
    saveUser_(x);
    return x;
  });
  return { settings: notifySettingsOf_(u) };
}

/** Перевірочне сповіщення собі — на сайт і по всіх підключених каналах. */
function apiNotifTest_(req) {
  var me = requireUser_(req);
  if (!rateLimit_('ntest:' + me.id, 5, 3600)) fail_('TOO_MANY', 'Забагато перевірок. Спробуйте за годину.');
  notifyUsers_([me], { type: 'test', title: 'Перевірка сповіщень', body: 'Усе працює: так виглядатимуть сповіщення від AZART.', link: 'settings.html#notify' }, { inline: true });
  return inboxOf_(me.id);
}

// ---------------------------------------------------------------
// Telegram
// ---------------------------------------------------------------

function tgApi_(method, params) {
  var token = prop_(PROPS.TELEGRAM_BOT_TOKEN);
  if (!token) fail_('NOT_CONFIGURED', 'Telegram-бот ще не налаштовано');
  var res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/' + method, {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(params || {}), muteHttpExceptions: true
  });
  var json = {};
  try { json = JSON.parse(res.getContentText()); } catch (e) { json = { ok: false }; }
  json.status = res.getResponseCode();
  return json;
}

function tgBotName_() {
  var name = prop_(PROPS.TELEGRAM_BOT_NAME);
  if (name) return name;
  var r = tgApi_('getMe');
  if (!r.ok || !r.result || !r.result.username) fail_('NOT_CONFIGURED', 'Не вдалося підключитися до Telegram-бота. Перевірте TELEGRAM_BOT_TOKEN.');
  setProp_(PROPS.TELEGRAM_BOT_NAME, r.result.username);
  return r.result.username;
}

function randomCode_(len) {
  var abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid());
  var s = '';
  for (var i = 0; i < len; i++) s += abc[((bytes[i % bytes.length] + 256) % 256) % abc.length];
  return s;
}

/** Посилання «відкрити бота» з одноразовим кодом прив'язки. */
function apiTgLink_(req) {
  var me = requireUser_(req);
  if (!rateLimit_('tglink:' + me.id, 20, 3600)) fail_('TOO_MANY', 'Забагато спроб. Спробуйте пізніше.');
  var bot = tgBotName_();
  var code = randomCode_(24);
  withLock_(function () {
    var u = findUser_('id', me.id);
    u.tgCode = code;
    u.tgCodeExp = Date.now() + NOTIFY.TG_CODE_TTL_SEC * 1000;
    saveUser_(u);
  });
  return { url: 'https://t.me/' + bot + '?start=' + code, bot: bot };
}

/** Сайт питає, чи вже натиснули «Start» у боті. */
function apiTgCheck_(req) {
  var me = requireUser_(req);
  if (!me.tgChatId && rateLimit_('tgpoll', 1, 2)) {
    try { tgProcessUpdates_(); } catch (e) { console.error('Telegram: ' + (e && e.message)); }
  }
  var u = findUser_('id', me.id) || me;
  return { settings: notifySettingsOf_(u) };
}

function apiTgUnlink_(req) {
  var me = requireUser_(req);
  var chat = '';
  var u = withLock_(function () {
    var x = findUser_('id', me.id);
    chat = x.tgChatId;
    x.tgChatId = ''; x.tgName = ''; x.tgCode = ''; x.tgCodeExp = 0;
    saveUser_(x);
    return x;
  });
  if (chat) { try { tgApi_('sendMessage', { chat_id: chat, text: 'Сповіщення AZART вимкнено. Підключити знову можна на сайті: Налаштування → Сповіщення.' }); } catch (e) { /* не критично */ } }
  return { settings: notifySettingsOf_(u) };
}

/** Читає нові повідомлення бота: /start КОД — прив'язка, /stop або блокування бота — відв'язка. */
function tgProcessUpdates_() {
  if (!prop_(PROPS.TELEGRAM_BOT_TOKEN)) return 0;
  var offset = Number(prop_(PROPS.TELEGRAM_OFFSET) || 0);
  var r = tgApi_('getUpdates', { offset: offset, timeout: 0, limit: 100, allowed_updates: ['message', 'my_chat_member'] });
  if (!r.ok || !r.result || !r.result.length) return 0;
  var replies = [];
  withLock_(function () {
    var users = allUsers_();
    // інший одночасний запуск міг уже обробити ці оновлення
    var done = Number(prop_(PROPS.TELEGRAM_OFFSET) || 0);
    offset = Math.max(offset, done);
    r.result.filter(function (upd) { return Number(upd.update_id) >= done; }).forEach(function (upd) {
      offset = Math.max(offset, Number(upd.update_id) + 1);
      var msg = upd.message;
      var member = upd.my_chat_member;
      if (member && member.chat && member.new_chat_member && /kicked|left/.test(member.new_chat_member.status)) {
        tgUnlinkChat_(users, String(member.chat.id));
        dropAdminChat_(String(member.chat.id));
        return;
      }
      if (!msg || !msg.chat || typeof msg.text !== 'string') return;
      var chat = String(msg.chat.id);
      var text = msg.text.trim();
      var m = text.match(/^\/start(?:@\w+)?\s+([A-Za-z0-9]{10,64})$/);
      // код з адмінки: цей чат отримуватиме сповіщення адміністратора
      var adm = String(prop_(ADMIN_ALERT.PROP_TG_CODE) || '').split('|');
      if (m && adm[0] && m[1] === adm[0]) {
        if (Number(adm[1]) > Date.now()) {
          var chats = adminTgChats_().filter(function (c) { return String(c.chat) !== chat; });
          chats.push({ chat: chat, name: String((msg.from && (msg.from.username ? '@' + msg.from.username : msg.from.first_name)) || '').slice(0, 60) });
          setAdminTgChats_(chats);
          setProp_(ADMIN_ALERT.PROP_TG_CODE, '');
          replies.push({ chat_id: chat, text: '✅ Готово! Сюди надходитимуть сповіщення адміністратора AZART: напередодні кінця прийому замовлень — окремо для кожної групи.' });
        } else {
          replies.push({ chat_id: chat, text: 'Посилання застаріло. Відкрийте в адмінці «Сповіщення» → «Для мене» і натисніть «Підключити Telegram» ще раз.' });
        }
      } else if (m) {
        var u = users.filter(function (x) { return x.tgCode && x.tgCode === m[1] && Number(x.tgCodeExp) > Date.now(); })[0];
        if (u) {
          tgUnlinkChat_(users, chat, u.id);       // один чат — один акаунт
          u.tgChatId = chat;
          u.tgName = String((msg.from && (msg.from.username ? '@' + msg.from.username : msg.from.first_name)) || '').slice(0, 60);
          u.tgCode = ''; u.tgCodeExp = 0;
          saveUser_(u);
          replies.push({ chat_id: chat, text: '✅ Готово! Сповіщення AZART для «' + u.name + '» тепер надходитимуть сюди.' });
        } else {
          replies.push({ chat_id: chat, text: 'Посилання застаріло. Відкрийте на сайті «Налаштування» → «Сповіщення» і натисніть «Підключити Telegram» ще раз.' });
        }
      } else if (/^\/stop/.test(text)) {
        if (tgUnlinkChat_(users, chat) + dropAdminChat_(chat)) replies.push({ chat_id: chat, text: 'Сповіщення AZART вимкнено.' });
      } else if (/^\/start/.test(text)) {
        replies.push({ chat_id: chat, text: 'Це бот сповіщень AZART. Щоб підключити його, відкрийте на сайті «Налаштування» → «Сповіщення» → «Підключити Telegram».' });
      }
    });
    setProp_(PROPS.TELEGRAM_OFFSET, String(offset));
  });
  replies.forEach(function (p) { try { tgApi_('sendMessage', p); } catch (e) { /* не критично */ } });
  return r.result.length;
}

function tgUnlinkChat_(users, chat, exceptId) {
  var n = 0;
  users.forEach(function (u) {
    if (u.tgChatId === chat && u.id !== exceptId) { u.tgChatId = ''; u.tgName = ''; saveUser_(u); n++; }
  });
  return n;
}

function tgSendMany_(list) {
  if (!list.length || !prop_(PROPS.TELEGRAM_BOT_TOKEN)) return 0;
  var token = prop_(PROPS.TELEGRAM_BOT_TOKEN);
  var ok = 0, blocked = {};
  for (var i = 0; i < list.length; i += 25) {           // Telegram: до ~30 повідомлень на секунду
    if (i) Utilities.sleep(1100);
    var part = list.slice(i, i + 25);
    var reqs = part.map(function (x) {
      var url = absLink_(linkWithId_(x.n.link, x.n.id));
      var p = { chat_id: x.u.tgChatId, text: '<b>' + escHtml_(x.n.title) + '</b>\n' + escHtml_(x.n.body), parse_mode: 'HTML', disable_web_page_preview: true };
      if (/^https:\/\//.test(url)) p.reply_markup = { inline_keyboard: [[{ text: 'Відкрити на сайті', url: url }]] };
      return { url: 'https://api.telegram.org/bot' + token + '/sendMessage', method: 'post', contentType: 'application/json', payload: JSON.stringify(p), muteHttpExceptions: true };
    });
    var res;
    try { res = UrlFetchApp.fetchAll(reqs); }
    catch (e) { part.forEach(function (x) { x.ok = false; }); logEvent_('warn', 'tg', 'Telegram недоступний', String((e && e.message) || e), ''); continue; }
    res.forEach(function (r, k) {
      var code = r.getResponseCode();
      if (code === 200) ok++;
      else if (code === 403) blocked[part[k].u.id] = true;      // бота заблокували
      else if (code === 429 || code >= 500) part[k].ok = false; // тимчасово — повторимо
    });
  }
  if (list.some(function (x) { return x.ok === false; })) {
    logEvent_('warn', 'tg', 'Telegram: частину повідомлень не надіслано з першої спроби', 'Буде повтор автоматично.', '');
  }
  var ids = Object.keys(blocked);
  if (ids.length) {
    withLock_(function () { allUsers_().forEach(function (u) { if (blocked[u.id]) { u.tgChatId = ''; u.tgName = ''; saveUser_(u); } }); });
  }
  return ok;
}

// ---------------------------------------------------------------
// Push від браузера (Web Push без вмісту + VAPID)
// Сервер лише «будить» браузер; service worker сайту сам читає нові сповіщення з сервера.
// ---------------------------------------------------------------

function apiPushKey_() {
  return { publicKey: vapidKeys_().pub };
}

/** { sub: { endpoint, keys: { p256dh, auth } } } — підписка цього пристрою. */
function apiPushSubscribe_(req) {
  var me = requireUser_(req);
  var s = req.sub || {};
  var endpoint = String(s.endpoint || '');
  if (endpoint.length > 1000 || !NOTIFY.PUSH_HOSTS.test(endpoint)) fail_('BAD_REQUEST', 'Цей браузер не підтримує сповіщення');
  var keys = s.keys || {};
  withLock_(function () {
    deleteWhere_(SHEETS.PUSH, function (x) { return x.endpoint === endpoint; });
    // не більше 10 пристроїв на акаунт
    var mine = readAll_(SHEETS.PUSH).filter(function (x) { return x.userId === me.id; });
    if (mine.length >= 10) {
      mine.sort(function (a, b) { return a.createdAt < b.createdAt ? -1 : 1; });
      var drop = mine[0].id;
      deleteWhere_(SHEETS.PUSH, function (x) { return x.id === drop; });
    }
    appendRows_(SHEETS.PUSH, [{
      id: newId_(), userId: me.id, endpoint: endpoint,
      p256dh: String(keys.p256dh || '').slice(0, 200), auth: String(keys.auth || '').slice(0, 100),
      createdAt: iso_(), ua: String(req.ua || '').slice(0, 120)
    }]);
  });
  return { settings: notifySettingsOf_(findUser_('id', me.id) || me) };
}

function apiPushUnsubscribe_(req) {
  var me = requireUser_(req);
  var endpoint = String(req.endpoint || '');
  withLock_(function () { deleteWhere_(SHEETS.PUSH, function (x) { return x.userId === me.id && (!endpoint || x.endpoint === endpoint); }); });
  return { settings: notifySettingsOf_(me) };
}

function pushSendMany_(list) {
  if (!list.length) return 0;
  var keys = vapidKeys_();
  var reqs = list.map(function (x) {
    var aud = x.s.endpoint.match(/^https:\/\/[^/]+/)[0];
    return {
      url: x.s.endpoint, method: 'post', payload: '', muteHttpExceptions: true,
      headers: { Authorization: 'vapid t=' + vapidJwt_(aud, keys) + ', k=' + keys.pub, TTL: '86400', Urgency: 'high' }
    };
  });
  var ok = 0, gone = {};
  for (var i = 0; i < reqs.length; i += 50) {
    var res;
    try { res = UrlFetchApp.fetchAll(reqs.slice(i, i + 50)); }
    catch (e) { list.slice(i, i + 50).forEach(function (x) { x.ok = false; }); continue; }
    res.forEach(function (r, k) {
      var code = r.getResponseCode();
      if (code >= 200 && code < 300) ok++;
      else if (code === 404 || code === 410 || code === 403) gone[list[i + k].s.endpoint] = true;   // підписка більше не діє
      else if (code === 429 || code >= 500) list[i + k].ok = false;
    });
  }
  if (Object.keys(gone).length) withLock_(function () { deleteWhere_(SHEETS.PUSH, function (x) { return gone[x.endpoint] === true; }); });
  return ok;
}

// --- VAPID: ключі й підпис ES256 (P-256) ---------------------------------------

function b64url_(bytes) {
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

function bytesToBig_(bytes) {
  return BigInt('0x' + (toHex_(bytes) || '0'));
}

function bigToBytes_(x, len) {
  var hex = x.toString(16);
  while (hex.length < len * 2) hex = '0' + hex;
  var out = [];
  for (var i = 0; i < len; i++) { var v = parseInt(hex.substr(i * 2, 2), 16); out.push(v > 127 ? v - 256 : v); }
  return out;
}

var P256_ = null;
function p256_() {
  if (P256_) return P256_;
  P256_ = {
    p: BigInt('0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff'),
    n: BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551'),
    G: [BigInt('0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'),
      BigInt('0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5')]
  };
  return P256_;
}

function bmod_(a, m) { var r = a % m; return r < BigInt(0) ? r + m : r; }

function binv_(a, m) {
  var lm = BigInt(1), hm = BigInt(0), low = bmod_(a, m), high = m;
  while (low > BigInt(1)) {
    var r = high / low;
    var nm = hm - lm * r, nw = high - low * r;
    hm = lm; lm = nm; high = low; low = nw;
  }
  return bmod_(lm, m);
}

function ecAdd_(P, Q) {
  var c = p256_(), p = c.p;
  if (!P) return Q;
  if (!Q) return P;
  var l;
  if (P[0] === Q[0]) {
    if (bmod_(P[1] + Q[1], p) === BigInt(0)) return null;
    l = bmod_((BigInt(3) * P[0] * P[0] - BigInt(3)) * binv_(BigInt(2) * P[1], p), p);   // a = -3
  } else {
    l = bmod_((Q[1] - P[1]) * binv_(Q[0] - P[0], p), p);
  }
  var x = bmod_(l * l - P[0] - Q[0], p);
  var y = bmod_(l * (P[0] - x) - P[1], p);
  return [x, y];
}

function ecMul_(k, P) {
  var R = null, A = P;
  while (k > BigInt(0)) {
    if (k & BigInt(1)) R = ecAdd_(R, A);
    A = ecAdd_(A, A);
    k = k >> BigInt(1);
  }
  return R;
}

/** Випадкове число 1..n-1 (SHA-256 від кількох UUID і додаткових даних). */
function randScalar_(extra) {
  var n = p256_().n;
  var seed = Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid() + Date.now() + (extra || '');
  var d = bytesToBig_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed));
  return bmod_(d, n - BigInt(1)) + BigInt(1);
}

/** Ключі VAPID: створюються один раз і зберігаються у властивостях скрипта. */
function vapidKeys_() {
  var priv = prop_(PROPS.VAPID_PRIVATE), pub = prop_(PROPS.VAPID_PUBLIC);
  if (priv && pub) return { priv: priv, pub: pub };
  return withLock_(function () {
    priv = prop_(PROPS.VAPID_PRIVATE); pub = prop_(PROPS.VAPID_PUBLIC);
    if (priv && pub) return { priv: priv, pub: pub };
    var d = randScalar_('vapid');
    var Q = ecMul_(d, p256_().G);
    priv = b64url_(bigToBytes_(d, 32));
    pub = b64url_([4].concat(bigToBytes_(Q[0], 32), bigToBytes_(Q[1], 32)));
    setProp_(PROPS.VAPID_PRIVATE, priv);
    setProp_(PROPS.VAPID_PUBLIC, pub);
    return { priv: priv, pub: pub };
  });
}

/** Підпис ES256: повертає r||s (64 байти). */
function ecdsaSign_(msgBytes, privB64) {
  var c = p256_(), n = c.n;
  var dBytes = Utilities.base64DecodeWebSafe(privB64 + '==='.slice((privB64.length + 3) % 4));
  var d = bytesToBig_(dBytes);
  var e = bytesToBig_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, msgBytes));
  for (var tries = 0; tries < 10; tries++) {
    var kb = Utilities.computeHmacSha256Signature(msgBytes.concat(Utilities.newBlob(Utilities.getUuid() + tries).getBytes()), dBytes);
    var k = bmod_(bytesToBig_(kb), n - BigInt(1)) + BigInt(1);
    var R = ecMul_(k, c.G);
    var r = bmod_(R[0], n);
    if (r === BigInt(0)) continue;
    var s = bmod_(binv_(k, n) * (e + r * d), n);
    if (s === BigInt(0)) continue;
    return bigToBytes_(r, 32).concat(bigToBytes_(s, 32));
  }
  throw new Error('ECDSA');
}

/** JWT для push-сервісу (aud — його адреса); кешується на 11 годин. */
function vapidJwt_(aud, keys) {
  var cache = CacheService.getScriptCache();
  var ck = 'vapid:' + keys.pub.slice(0, 16) + ':' + aud;
  var hit = cache.get(ck);
  if (hit) return hit;
  var enc = function (o) { return b64url_(Utilities.newBlob(JSON.stringify(o)).getBytes()); };
  var head = enc({ typ: 'JWT', alg: 'ES256' });
  var body = enc({ aud: aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: siteUrl_().replace(/\/$/, '') });
  var input = head + '.' + body;
  var jwt = input + '.' + b64url_(ecdsaSign_(Utilities.newBlob(input).getBytes(), keys.priv));
  cache.put(ck, jwt, 11 * 3600);
  return jwt;
}

// ---------------------------------------------------------------
// Адміністратор: власні повідомлення, історія, типи
// ---------------------------------------------------------------

/** Кому: { kind: 'all' | 'kg' | 'group' | 'user', kindergarten, group, userId }. */
function cleanAudience_(input) {
  var a = input || {};
  var kind = String(a.kind || '');
  if (['all', 'kg', 'group', 'user'].indexOf(kind) < 0) fail_('BAD_REQUEST', 'Оберіть, кому надіслати');
  var out = { kind: kind };
  if (kind === 'kg' || kind === 'group') {
    out.kindergarten = str_(a.kindergarten, 60).trim();
    if (!out.kindergarten) fail_('BAD_REQUEST', 'Оберіть садочок');
  }
  if (kind === 'group') {
    out.group = /^\d{1,2}$/.test(String(a.group || '').trim()) ? String(Number(a.group)) : '';
    if (!out.group || out.group === '0') fail_('BAD_REQUEST', 'Оберіть групу');
  }
  if (kind === 'user') {
    out.userId = str_(a.userId, 60).trim();
    var u = out.userId ? userById_(out.userId) : null;
    if (!u) fail_('BAD_REQUEST', 'Оберіть людину');
    out.name = u.name;
  }
  return out;
}

function audienceUsers_(a) {
  return allUsers_().filter(function (u) {
    if (u.status === 'blocked') return false;
    if (a.kind === 'all') return true;
    if (a.kind === 'kg') return userKids_(u).some(function (k) { return k.kindergarten === a.kindergarten; });
    if (a.kind === 'group') return hasKidIn_(u, a.kindergarten, a.group);
    return u.id === a.userId;
  });
}

/** Посилання: сторінка сайту (orders.html, prices.html?…) або https://… */
function cleanLink_(v) {
  var s = String(v || '').trim().replace(/ /g, '%20');
  if (!s) return '';
  if (s.length > 300 || !(/^[a-z0-9-]+\.html([?#][^\s<>"']*)?$/i.test(s) || /^https:\/\/[^\s<>"']+$/i.test(s))) {
    fail_('BAD_REQUEST', 'Посилання має бути сторінкою сайту або адресою https://');
  }
  return s;
}

function apiAdminNotify_(req) {
  var a = cleanAudience_(req.audience);
  var personal = a.kind === 'user';
  var all = audienceUsers_(a);
  var to = personal ? all : all.filter(function (u) { return userWants_(u, 'manual'); });
  if (req.dryRun) return { count: to.length, muted: all.length - to.length };
  var title = str_(req.title, 120).replace(/\s+/g, ' ').trim();
  if (!title) fail_('BAD_REQUEST', 'Вкажіть заголовок');
  var body = str_(req.body, 1000).replace(/\r/g, '').trim();
  var link = cleanLink_(req.link);
  if (!to.length) fail_('NO_RECIPIENTS', 'Немає кому надіслати: тут ще ніхто не зареєструвався або всі вимкнули повідомлення від студії.');
  if (!rateLimit_('adminNotify', 30, 3600)) fail_('TOO_MANY', 'Забагато розсилок за годину. Спробуйте пізніше.');
  var id = newId_();
  withLock_(function () {
    appendRows_(SHEETS.BROADCASTS, [{ id: id, title: title, body: body, link: link, audience: a, createdAt: iso_(), total: to.length }]);
  });
  var sent = notifyUsers_(to, { type: 'manual', pref: personal ? '' : 'manual', title: title, body: body, link: link, key: 'man:' + id }, { force: personal });
  return { id: id, sent: sent };
}

function apiAdminNotifyHistory_() {
  var stats = {};
  readAll_(SHEETS.NOTIFS).forEach(function (n) {
    if (!n.key || n.key.indexOf('man:') !== 0) return;
    var s = stats[n.key] || (stats[n.key] = { left: 0, read: 0 });
    s.left++;
    if (n.readAt) s.read++;
  });
  var items = sortByCreatedDesc_(readAll_(SHEETS.BROADCASTS)).slice(0, 50).map(function (b) {
    var s = stats['man:' + b.id] || { left: 0, read: 0 };
    return { id: b.id, title: b.title, body: b.body, link: b.link, audience: b.audience || {}, createdAt: b.createdAt, total: b.total, read: s.read, left: s.left };
  });
  return { items: items };
}

/** Прибрати повідомлення з «Сповіщень» усіх отримувачів (у Telegram і листах воно лишиться). */
function apiAdminNotifyDelete_(req) {
  var id = String(req.id || '');
  if (!id) fail_('BAD_REQUEST', 'Не вказано повідомлення');
  var removed = withLock_(function () {
    var n = deleteWhere_(SHEETS.NOTIFS, function (x) { return x.key === 'man:' + id; });
    deleteWhere_(SHEETS.BROADCASTS, function (x) { return x.id === id; });
    return n;
  });
  CacheService.getScriptCache().put('ntfv', Utilities.getUuid().slice(0, 8), 21600);
  return { removed: removed };
}

function notifyConfigOut_() {
  var g = notifyGlobal_();
  return {
    auto: g.auto, off: g.off,
    telegram: !!prop_(PROPS.TELEGRAM_BOT_TOKEN),
    users: allUsers_().filter(function (u) { return u.status !== 'blocked'; }).length
  };
}

function apiAdminNotifyConfig_() {
  return { config: notifyConfigOut_() };
}

/** { auto: true|false, off: ['dl3', …] } — що з автоматичних сповіщень надсилати. */
function apiAdminSetNotifyConfig_(req) {
  withLock_(function () {
    if (typeof req.auto === 'boolean') putSetting_('notifyAuto', req.auto ? 'on' : 'off');
    if (Array.isArray(req.off)) putSetting_('notifyOff', req.off.map(String).filter(function (t) { return NOTIFY_AUTO.indexOf(t) >= 0; }).join(','));
  });
  return { config: notifyConfigOut_() };
}
