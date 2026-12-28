/**
 * Api.gs — вхідні точки веб-застосунку, авторизація, публічні дії.
 *
 * Протокол: POST (Content-Type: text/plain) з JSON-тілом
 *   { "action": "...", ...параметри, "token": "..." }
 * Відповідь: { ok: true, data: ... } або { ok: false, error: { code, message } }
 */

// ---------------------------------------------------------------
// Вхідні точки
// ---------------------------------------------------------------

function doGet(e) {
  return json_({ ok: true, data: { service: 'azart-api', version: AZART.VERSION, time: iso_() } });
}

function doPost(e) {
  // повідомлення від LiqPay приходять формою (data + signature), а не JSON
  var form = formFields_(e);
  if (form.data && form.signature) {
    try { return liqpayCallback_(form.data, form.signature); }
    catch (err) { console.error('LiqPay callback: ' + (err && err.stack ? err.stack : err)); return ContentService.createTextOutput('error'); }
  }
  var actionName = '';
  try {
    var raw = (e && e.postData && e.postData.contents) || '';
    if (!raw) fail_('BAD_REQUEST', 'Порожній запит');
    if (raw.length > AZART.LIMITS.maxUploadBytes + 200000) fail_('TOO_LARGE', 'Запит завеликий');
    var req;
    try { req = JSON.parse(raw); } catch (err) { fail_('BAD_REQUEST', 'Некоректний JSON'); }
    if (!req || typeof req !== 'object') fail_('BAD_REQUEST', 'Некоректний запит');

    var action = String(req.action || '');
    actionName = action.slice(0, 40);
    var routes = routes_();
    var route = Object.prototype.hasOwnProperty.call(routes, action) ? routes[action] : null;
    if (!route) fail_('BAD_REQUEST', 'Невідома дія: ' + action.slice(0, 40));

    if (route.admin && !isAdmin_(req.token)) fail_('UNAUTHORIZED', 'Потрібен вхід адміністратора');

    var out = { ok: true, data: withMemo_(function () { return route.fn(req); }) };
    // Адміністратор працює — подовжуємо вхід, щоб не викидало посеред роботи.
    if (route.admin) { var renew = renewToken_(req.token); if (renew) out.renew = renew; }
    // Користувач заходить на сайт — подовжуємо його вхід (раз на добу), щоб не викидало ніколи.
    if (req.utoken) { var urenew = renewUserToken_(req); if (urenew) out.urenew = urenew; }
    return json_(out);
  } catch (err) {
    if (err instanceof ApiError_) {
      // таблиця довго зайнята — ознака перевантаження: адміністратор має про це знати
      if (err.code === 'BUSY') logEvent_('warn', 'api', 'Сервер був зайнятий понад 25 с', 'Дія: ' + actionName + '. Якщо таке повторюється — замовлень стало забагато для однієї таблиці або завис фоновий запуск.', '');
      return json_({ ok: false, error: { code: err.code, message: err.message } });
    }
    console.error('API error: ' + (err && err.stack ? err.stack : err));
    logEvent_('error', 'api', 'Помилка сервера: ' + String((err && err.message) || err).slice(0, 120),
      String((err && err.stack) || '').slice(0, 900), '');
    return json_({ ok: false, error: { code: 'INTERNAL', message: 'Внутрішня помилка сервера' } });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// Таблицю маршрутів будуємо під час запиту, а не під час завантаження файлу:
// так не важливо, у якому порядку файли .gs стоять у проєкті Apps Script.
function routes_() { return {
  // публічні
  ping:             { fn: apiPing_ },
  whoami:           { fn: apiWhoami_ },
  login:            { fn: apiLogin_ },
  getPrices:        { fn: apiGetPrices_ },
  listAlbums:       { fn: apiListAlbums_ },
  getAlbum:         { fn: apiGetAlbum_ },
  groupOrderCounts: { fn: apiGroupOrderCounts_ },
  listGroupPhotos:  { fn: apiListGroupPhotos_ },
  listOrders:       { fn: apiListOrders_ },
  getOrder:         { fn: apiGetOrder_ },
  createOrder:      { fn: apiCreateOrder_ },
  checkRequest:     { fn: apiCheckRequest_ },
  updateOrder:      { fn: apiUpdateOrder_ },
  siteInfo:         { fn: apiSiteInfo_ },
  choosePayment:    { fn: apiChoosePayment_ },
  checkPayment:     { fn: apiCheckPayment_ },
  // акаунти батьків
  userRegister:     { fn: apiUserRegister_ },
  userLogin:        { fn: apiUserLogin_ },
  userGoogle:       { fn: apiUserGoogle_ },
  userMe:           { fn: apiUserMe_ },
  userUpdate:       { fn: apiUserUpdate_ },
  userPassword:     { fn: apiUserPassword_ },
  userLogoutAll:    { fn: apiUserLogoutAll_ },
  userResetRequest: { fn: apiUserResetRequest_ },
  userResetConfirm: { fn: apiUserResetConfirm_ },
  // сповіщення
  notifList:        { fn: apiNotifList_ },
  notifRead:        { fn: apiNotifRead_ },
  notifSettings:    { fn: apiNotifSettings_ },
  notifPrefs:       { fn: apiNotifPrefs_ },
  notifTest:        { fn: apiNotifTest_ },
  tgLink:           { fn: apiTgLink_ },
  tgCheck:          { fn: apiTgCheck_ },
  tgUnlink:         { fn: apiTgUnlink_ },
  pushKey:          { fn: apiPushKey_ },
  pushSubscribe:    { fn: apiPushSubscribe_ },
  pushUnsubscribe:  { fn: apiPushUnsubscribe_ },
  userPrivacy:      { fn: apiUserPrivacy_ },
  myOrders:         { fn: apiMyOrders_ },
  // адміністратор
  adminOverview:    { fn: apiAdminOverview_, admin: true },
  adminLogoutAll:   { fn: apiAdminLogoutAll_, admin: true },
  adminEvents:      { fn: apiAdminEvents_, admin: true },
  adminOrderMark:   { fn: apiAdminOrderMark_, admin: true },
  adminRemindGroup: { fn: apiAdminRemindGroup_, admin: true },
  adminReports:     { fn: apiAdminReports_, admin: true },
  adminSetReports:  { fn: apiAdminSetReports_, admin: true },
  publishAlbum:     { fn: apiPublishAlbum_, admin: true },
  clientCard:       { fn: apiClientCard_, admin: true },
  saveAlbum:        { fn: apiSaveAlbum_, admin: true },
  deleteAlbum:      { fn: apiDeleteAlbum_, admin: true },
  savePrices:       { fn: apiSavePrices_, admin: true },
  setOrderStatus:   { fn: apiSetOrderStatus_, admin: true },
  deleteOrder:      { fn: apiDeleteOrder_, admin: true },
  restoreDeleted:   { fn: apiRestoreDeleted_, admin: true },
  listOrdersFull:   { fn: apiListOrdersFull_, admin: true },
  adminNotify:          { fn: apiAdminNotify_, admin: true },
  adminNotifyHistory:   { fn: apiAdminNotifyHistory_, admin: true },
  adminNotifyDelete:    { fn: apiAdminNotifyDelete_, admin: true },
  adminNotifyConfig:    { fn: apiAdminNotifyConfig_, admin: true },
  adminSetNotifyConfig: { fn: apiAdminSetNotifyConfig_, admin: true },
  // сповіщення самому адміністратору (напередодні кінця прийому — по групах)
  adminAlerts:          { fn: apiAdminAlerts_, admin: true },
  adminSetAlerts:       { fn: apiAdminSetAlerts_, admin: true },
  adminTgLink:          { fn: apiAdminTgLink_, admin: true },
  adminTgCheck:         { fn: apiAdminTgCheck_, admin: true },
  adminTgUnlink:        { fn: apiAdminTgUnlink_, admin: true },
  adminAlertTest:       { fn: apiAdminAlertTest_, admin: true },
  uploadGroupPhoto: { fn: apiUploadGroupPhoto_, admin: true },
  exportData:       { fn: apiExportData_, admin: true },
  getSettings:      { fn: apiGetSettings_, admin: true },
  adminListUsers:   { fn: apiAdminListUsers_, admin: true },
  adminResetUserPassword: { fn: apiAdminResetUserPassword_, admin: true },
  saveSettings:     { fn: apiSaveSettings_, admin: true },
  deliveryScan:     { fn: apiDeliveryScan_, admin: true },
  deliverySend:     { fn: apiDeliverySend_, admin: true },
  deliveryRevoke:   { fn: apiDeliveryRevoke_, admin: true },
  deliveryGet:      { fn: apiDeliveryGet_ },
  archiveList:      { fn: apiArchiveList_, admin: true },
  archiveAlbums:    { fn: apiArchiveAlbums_, admin: true },
  archiveRestore:   { fn: apiArchiveRestore_, admin: true }
}; }

// ---------------------------------------------------------------
// Авторизація
// ---------------------------------------------------------------

function tokenKey_() {
  var secret = prop_(PROPS.TOKEN_SECRET);
  if (!secret) {
    secret = Utilities.getUuid() + Utilities.getUuid();
    setProp_(PROPS.TOKEN_SECRET, secret);
  }
  // Зміна ADMIN_EMAILS автоматично анулює всі видані входи. Береться саме властивість,
  // без пошуку власника скрипта: ключ має бути однаковим у кожному запиті.
  var emails = prop_(PROPS.ADMIN_EMAILS).toLowerCase().split(/[\s,;]+/).filter(Boolean).sort().join(',');
  return secret + '|' + emails;
}

function sign_(text) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(text, tokenKey_()));
}

function safeEqual_(a, b) {
  a = String(a); b = String(b);
  var diff = a.length ^ b.length;
  var len = Math.max(a.length, b.length);
  for (var i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function makeToken_() {
  var exp = Math.floor(Date.now() / 1000) + AZART.TOKEN_TTL_SEC;
  var payload = Utilities.base64EncodeWebSafe(JSON.stringify({ exp: exp, v: 1 }));
  return { token: payload + '.' + sign_(payload), expiresAt: exp * 1000 };
}

function isAdmin_(token) {
  if (!token || typeof token !== 'string' || token.length > 500) return false;
  var parts = token.split('.');
  if (parts.length !== 2) return false;
  if (!safeEqual_(sign_(parts[0]), parts[1])) return false;
  try {
    var payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
    return payload && payload.v === 1 && Number(payload.exp) > Math.floor(Date.now() / 1000);
  } catch (e) {
    return false;
  }
}

/** Новий токен замість чинного, якщо тому вже більше доби (інакше null). */
function renewToken_(token) {
  try {
    var payload = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(String(token).split('.')[0])).getDataAsString());
    var left = Number(payload.exp) - Math.floor(Date.now() / 1000);
    return left < AZART.TOKEN_TTL_SEC - AZART.TOKEN_RENEW_SEC ? makeToken_() : null;
  } catch (e) {
    return null;
  }
}

/**
 * Обмеження частоти: не більше max за фіксоване вікно windowSec (вікна рахуються від початку години/хвилини).
 * Лічильник не продовжується з кожним запитом: навіть при рівномірному потоці замовлень у вечір дедлайну
 * нове вікно починається з нуля.
 */
function rateLimit_(bucket, max, windowSec) {
  var cache = CacheService.getScriptCache();
  var slot = Math.floor(Date.now() / 1000 / windowSec);
  var key = 'rl:' + bucket + ':' + slot;
  var n = Number(cache.get(key) || 0);
  if (n >= max) return false;
  cache.put(key, String(n + 1), windowSec + 5);
  return true;
}

/** Адреси, яким дозволено вхід: ADMIN_EMAILS або (якщо порожньо) власник скрипта. */
function adminEmails_() {
  var list = prop_(PROPS.ADMIN_EMAILS).split(/[\s,;]+/)
    .map(function (e) { return e.trim().toLowerCase(); })
    .filter(function (e) { return e.indexOf('@') > 0; });
  if (list.length) return list;
  var owner = '';
  try { owner = String(Session.getEffectiveUser().getEmail() || '').toLowerCase(); } catch (e) { owner = ''; }
  return owner ? [owner] : [];
}

function loginFailed_(cache, fails, code, message) {
  cache.put('loginFails', String(fails + 1), AZART.LOGIN_WINDOW_SEC);
  Utilities.sleep(300);
  fail_(code, message);
}

/** Перевірка ID-токена Google через службу Google (підпис, термін дії). Повертає вміст токена. */
function googleTokenInfo_(credential) {
  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential),
    { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return null;
  try { return JSON.parse(res.getContentText()); } catch (e) { return null; }
}

function apiLogin_(req) {
  var cache = CacheService.getScriptCache();
  var fails = Number(cache.get('loginFails') || 0);
  if (fails >= AZART.LOGIN_MAX_FAILS) {
    fail_('TOO_MANY', 'Забагато невдалих спроб. Зачекайте кілька хвилин.');
  }

  // Вхід за паролем — лише в локальному емуляторі (DEV_PASSWORD_LOGIN), на сервері вимкнено.
  if (typeof req.password === 'string' && !req.credential) {
    var expected = prop_(PROPS.ADMIN_PASSWORD);
    if (prop_(PROPS.DEV_PASSWORD_LOGIN) !== '1' || !expected) {
      fail_('NOT_CONFIGURED', 'Вхід за паролем вимкнено: увійдіть через Google.');
    }
    var given = req.password.slice(0, 200);
    var a = Utilities.base64Encode(Utilities.computeHmacSha256Signature(given, 'azart-login'));
    var b = Utilities.base64Encode(Utilities.computeHmacSha256Signature(expected, 'azart-login'));
    if (!given || !safeEqual_(a, b)) loginFailed_(cache, fails, 'BAD_PASSWORD', 'Невірний пароль');
    cache.remove('loginFails');
    return makeToken_();
  }

  var clientId = prop_(PROPS.GOOGLE_CLIENT_ID);
  if (!clientId) {
    fail_('NOT_CONFIGURED', 'Вхід через Google не налаштовано: додайте властивість скрипта GOOGLE_CLIENT_ID.');
  }
  var admins = adminEmails_();
  if (!admins.length) {
    fail_('NOT_CONFIGURED', 'Не вдалося визначити адміністратора: додайте властивість скрипта ADMIN_EMAILS з вашою адресою Gmail.');
  }
  // Сміттєві чи застарілі токени не блокують вхід адміністратора: підробити підпис Google неможливо,
  // тож рахуємо лише справжні входи Google з чужого акаунта. Перевірки самі по собі обмежені за частотою.
  if (!rateLimit_('adminlogin', 60, 60)) fail_('TOO_MANY', 'Забагато спроб входу. Зачекайте хвилину.');
  var credential = typeof req.credential === 'string' ? req.credential : '';
  if (!credential || credential.length > 4000) fail_('BAD_CREDENTIAL', 'Не вдалося перевірити вхід Google. Спробуйте ще раз.');

  var info = googleTokenInfo_(credential);
  if (!info) fail_('BAD_CREDENTIAL', 'Не вдалося перевірити вхід Google. Спробуйте ще раз.');
  if (String(info.aud) !== clientId) {
    fail_('BAD_CREDENTIAL', 'Вхід призначений для іншого застосунку: GOOGLE_CLIENT_ID на сервері не збігається з config.js сайту.');
  }
  var iss = String(info.iss || '');
  var exp = Number(info.exp || 0);
  if ((iss !== 'accounts.google.com' && iss !== 'https://accounts.google.com') || !(exp > Math.floor(Date.now() / 1000))) {
    fail_('BAD_CREDENTIAL', 'Вхід Google застарів. Спробуйте ще раз.');
  }
  var email = String(info.email || '').toLowerCase();
  var verified = info.email_verified === true || info.email_verified === 'true';
  if (!email || !verified || admins.indexOf(email) < 0) {
    // чужий акаунт блокується окремо — адміністратора чужі спроби не зачіпають
    var key = 'loginFails:' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, email || '-')).slice(0, 22);
    var mine = Number(cache.get(key) || 0);
    if (mine >= AZART.LOGIN_MAX_FAILS) fail_('TOO_MANY', 'Забагато невдалих спроб. Зачекайте кілька хвилин.');
    cache.put(key, String(mine + 1), AZART.LOGIN_WINDOW_SEC);
    Utilities.sleep(300);
    fail_('FORBIDDEN', 'Акаунт ' + (email || '(без адреси)') + ' не має доступу адміністратора.');
  }
  return makeToken_();
}

function apiWhoami_(req) {
  return { admin: isAdmin_(req.token) };
}

function apiPing_() {
  var ready = true;
  try { ss_(); } catch (e) { ready = false; }
  return {
    service: 'azart-api', version: AZART.VERSION, time: iso_(),
    ready: ready, googleLogin: !!prop_(PROPS.GOOGLE_CLIENT_ID)
  };
}

// ---------------------------------------------------------------
// Допоміжні
// ---------------------------------------------------------------

function groupKey_(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function cleanGroupName_(name) {
  return String(name || '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
}

function str_(v, max) {
  var s = v === null || v === undefined ? '' : String(v);
  s = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  return s.length > max ? s.slice(0, max) : s;
}

function todayKyiv_() {
  return Utilities.formatDate(new Date(), AZART.TZ, 'yyyy-MM-dd');
}

/** Дата прийому ще не минула (включно з цим днем); порожня — без обмеження. */
function dateOpen_(deadline) {
  return !deadline || String(deadline).slice(0, 10) >= todayKyiv_();
}

/**
 * Кінцева дата для групи: окрема (якщо адміністратор задав її для цієї групи) або загальна дата бланка.
 * Так групи, додані пізніше, можуть приймати замовлення довше.
 */
function groupDeadline_(album, groupName) {
  var k = groupKey_(groupName);
  var list = album.groupDeadlines || [];
  if (k) {
    var i;
    for (i = 0; i < list.length; i++) if (groupKey_(list[i].group) === k) return list[i].deadline;
    // «Група1», «група №1», «Група 1 » — та сама група: порівнюємо без пробілів і знаків
    var compact = function (x) { return groupKey_(x).replace(/[^0-9a-zа-яіїєґ]/g, ''); };
    var c = compact(groupName);
    for (i = 0; i < list.length; i++) if (c && compact(list[i].group) === c) return list[i].deadline;
    // інакше — за номером групи, якщо такий номер в окремих датах один
    var n = groupNo_(groupName);
    if (n) {
      var same = list.filter(function (g) { return groupNo_(g.group) === n; });
      if (same.length === 1) return same[0].deadline;
    }
  }
  return String(album.deadline || '').slice(0, 10);
}

/** Чи приймає група замовлення. */
function isOpenFor_(album, groupName) {
  return dateOpen_(groupDeadline_(album, groupName));
}

/** Найпізніша кінцева дата бланка серед усіх груп ('' — без обмеження). */
function lastDeadline_(album) {
  var last = String(album.deadline || '').slice(0, 10);
  if (!last) return '';
  (album.groupDeadlines || []).forEach(function (g) { if (g.deadline > last) last = g.deadline; });
  return last;
}

/** Бланк відкритий, поки хоча б одна його група приймає замовлення. */
function isOpen_(album) {
  return dateOpen_(lastDeadline_(album));
}

/** Окремі дати груп: лише коректні, без повторів груп. */
function cleanGroupDeadlines_(list) {
  var out = [], seen = {};
  (Array.isArray(list) ? list : []).forEach(function (g) {
    if (!g || out.length >= AZART.LIMITS.maxGroupDeadlines) return;
    var group = cleanGroupName_(str_(g.group, AZART.LIMITS.maxGroupName));
    var d = String(g.deadline || '').slice(0, 10);
    if (!group || !validYmd_(d) || seen[groupKey_(group)]) return;
    seen[groupKey_(group)] = true;
    out.push({ group: group, deadline: d });
  });
  return out;
}

function validYmd_(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return false;
  var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

function normList_(arr, allowed, normalizer) {
  var out = [];
  (Array.isArray(arr) ? arr : []).forEach(function (v) {
    var n = normalizer ? normalizer(v) : String(v);
    if (allowed.indexOf(n) >= 0 && out.indexOf(n) < 0) out.push(n);
  });
  // зберігаємо канонічний порядок довідника
  return allowed.filter(function (a) { return out.indexOf(a) >= 0; });
}

/** Приводить рядок аркуша «Albums» до робочого вигляду (нормалізація розмірів тощо). */
function albumFromRow_(r) {
  var a = {
    id: r.id, title: r.title, kindergarten: r.kindergarten || AZART.KINDERGARTENS_DEFAULT[0],
    deadline: String(r.deadline || '').slice(0, 10),
    driveFolderId: r.driveFolderId || '',
    types: normList_(r.types, AZART.TYPES),
    sizes: normList_(r.sizes, AZART.SIZES, normSize_),
    formats: normList_(r.formats, AZART.FORMATS),
    typeRanges: Array.isArray(r.typeRanges) ? r.typeRanges : [],
    groupDeadlines: cleanGroupDeadlines_(r.groupDeadlines),
    discountEnabled: !!r.discountEnabled,
    draft: r.draft === true,
    createdAt: r.createdAt || '', updatedAt: r.updatedAt || '',
    __row: r.__row
  };
  return a;
}

function loadAlbums_() {
  return readAll_(SHEETS.ALBUMS).map(albumFromRow_);
}

function findAlbum_(id) {
  id = String(id || '');
  if (!id) return null;
  var all = loadAlbums_();
  for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
  return null;
}

function albumPublic_(a) {
  return {
    id: a.id, title: a.title, kindergarten: a.kindergarten, deadline: a.deadline,
    driveFolderId: a.driveFolderId, types: a.types, sizes: a.sizes, formats: a.formats,
    typeRanges: a.typeRanges, discountEnabled: a.discountEnabled,
    // окремі дати груп (open — чи ця група ще приймає); today — сьогодні за Києвом, щоб сайт рахував так само
    groupDeadlines: (a.groupDeadlines || []).map(function (g) { return { group: g.group, deadline: g.deadline, open: dateOpen_(g.deadline) }; }),
    lastDeadline: lastDeadline_(a), today: todayKyiv_(),
    isPortrait: isPortraitAlbum_(a), open: isOpen_(a) && !a.draft, draft: !!a.draft, createdAt: a.createdAt
  };
}

function maskName_(name) {
  var parts = String(name || '').trim().split(/[\s,]+/).filter(Boolean);
  if (!parts.length) return '';
  return parts[1] ? parts[0] + ' ' + parts[1].charAt(0).toUpperCase() + '.' : parts[0];
}

function maskPhone_(phone) {
  var s = String(phone || '');
  if (s.length <= 5) return s ? '•••' : '';
  return s.slice(0, 3) + new Array(s.length - 4).join('•') + s.slice(-2);
}

/**
 * Як показувати чужі замовлення тим, хто не адміністратор і не власник:
 * 'short' — «Прізвище І.» (за замовчуванням), 'hidden' — без імен, лише кількість.
 * Повні імена бачать лише адміністратор і сам власник замовлення.
 */
function publicNameMode_() {
  return getSettings_().publicNameMode === 'hidden' ? 'hidden' : 'short';
}

/** Коротко про замовлення. nameMode: 'full' — усе (адміністратор, власник); 'short' / 'hidden' — для сторонніх. */
function orderSummary_(o, nameMode) {
  var full = nameMode === 'full';
  return {
    id: o.id,
    clientName: full ? o.clientName : nameMode === 'hidden' ? '' : maskName_(o.clientName),
    // суму чужого замовлення стороннім не показуємо — лише кількість фото
    totalPrice: full ? o.totalPrice : null,
    totalPhotos: o.totalPhotos, status: o.status,
    groupFolderId: o.groupFolderId, groupName: o.groupName,
    isFullSession: o.isFullSession, createdAt: o.createdAt
  };
}

/**
 * Позначка «Оплачено» (карткою) і різниця після змін замовлення. Показуємо лише адміністратору та власнику.
 * paid — оплачено повністю; due > 0 — доплата (dueMethod 'cash' — готівкою при отриманні); due < 0 — повернути клієнту.
 */
function withPaid_(summary, o) {
  var st = payState_(o);
  summary.paid = st.paid;
  summary.paidAmount = st.paidAmount;
  summary.received = st.received;
  summary.due = st.due;
  summary.dueMethod = st.dueMethod;
  summary.payMethod = o.payMethod || '';
  summary.editedAt = o.editedAt || '';
  // видача: отримано готівку (разом і кожна відмітка окремо; від'ємна — повернуто різницю) і «видано»
  summary.cashAt = o.cashAt || '';
  summary.cashAmount = cashSum_(o);
  summary.cashLog = cashLog_(o);
  summary.issuedAt = o.issuedAt || '';
  summary.settle = settleOf_(o);
  return summary;
}

/**
 * Що лишилось розрахувати під час видачі: > 0 — зібрати готівкою, < 0 — повернути клієнту, 0 — розраховано.
 * Ураховує оплату карткою, уже відмічену готівку й зміни замовлення після оплати.
 */
function settleOf_(o) {
  return wasPaid_(o) ? dueOf_(o) : money2_(o.totalPrice);
}

/**
 * Чи може клієнт змінити замовлення: поки його група приймає замовлення й фото ще не видано
 * (адміністратор — завжди).
 */
function canEditOrder_(album, admin, order) {
  return !!album && (admin || (!order.issuedAt && isOpenFor_(album, order.groupName)));
}

function itemOut_(i) {
  return {
    photoNumber: i.photoNumber, photoType: i.photoType, photoSize: i.photoSize,
    photoFormat: i.photoFormat, count: i.count, price: i.price
  };
}

function sortByCreatedDesc_(arr) {
  return arr.sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0; });
}

// ---------------------------------------------------------------
// Публічні дії (читання)
// ---------------------------------------------------------------

/** Публічні дані для сторінок «Оферта», «Контакти» тощо та чи працює оплата карткою. */
function apiSiteInfo_() {
  var st = getSettings_();
  return {
    business: { name: st.fopName, taxId: st.fopTaxId, address: st.fopAddress, email: st.fopEmail },
    payments: paymentsInfo_(null)
  };
}

function apiGetPrices_() {
  return { prices: getPrices_() };
}

function apiListAlbums_(req) {
  var kg = req.kindergarten ? String(req.kindergarten) : '';
  var admin = isAdmin_(req.token);
  // чернетки бачить лише адміністратор
  var list = loadAlbums_().filter(function (a) { return (!kg || a.kindergarten === kg) && (admin || !a.draft); });
  list = sortByCreatedDesc_(list).map(albumPublic_);
  return { albums: list };
}

function apiGetAlbum_(req) {
  var a = findAlbum_(req.id);
  if (!a || (a.draft && !isAdmin_(req.token))) fail_('NOT_FOUND', 'Бланк не знайдено');
  return { album: albumPublic_(a) };
}

function apiGroupOrderCounts_(req) {
  var albumId = String(req.albumId || '');
  var counts = {};
  var hidden = isAdmin_(req.token) ? null : hiddenOrders_();
  readAll_(SHEETS.ORDERS).forEach(function (o) {
    if (o.albumId !== albumId) return;
    if (hidden && hidden(o)) return;
    counts[o.groupFolderId] = (counts[o.groupFolderId] || 0) + 1;
  });
  return { counts: counts };
}

function apiListGroupPhotos_(req) {
  var kg = String(req.kindergarten || '');
  var photos = {};
  readAll_(SHEETS.GROUP_PHOTOS).forEach(function (r) {
    if (kg && r.kindergarten !== kg) return;
    if (r.photoUrl) photos[r.groupKey] = r.photoUrl;
  });
  return { photos: photos };
}

/**
 * Замовлення батьків, які в налаштуваннях обрали «Приховати мої замовлення»:
 * повертає fn(order) → true, якщо його не можна показувати іншим. Визначається за акаунтом і за телефоном.
 */
function hiddenOrders_() {
  var byId = {}, byPhone = {}, any = false;
  allUsers_().forEach(function (u) {
    if (u.hideOrders !== true) return;
    any = true;
    byId[u.id] = true;
    if (u.phone) byPhone[u.phone] = true;
  });
  if (!any) return function () { return false; };
  return function (o) { return (o.userId && byId[o.userId] === true) || byPhone[normPhone_(o.phone)] === true; };
}

/** Чи це замовлення зроблено з акаунта того, хто зараз увійшов. Лише за акаунтом: телефон при реєстрації не перевіряється. */
function isMyOrder_(o, me) {
  return !!me && !!o.userId && o.userId === me.id;
}

function apiListOrders_(req) {
  var albumId = String(req.albumId || '');
  var groupId = req.groupFolderId === undefined || req.groupFolderId === null ? null : String(req.groupFolderId);
  var mode = publicNameMode_();
  var admin = isAdmin_(req.token);
  var hidden = admin ? null : hiddenOrders_();
  var me = !admin && req.utoken ? currentUser_(req) : null;
  var list = readAll_(SHEETS.ORDERS).filter(function (o) {
    return o.albumId === albumId && (groupId === null || o.groupFolderId === groupId);
  });
  var out = [];
  sortByCreatedDesc_(list).forEach(function (o) {
    var hide = hidden && hidden(o);
    var mine = isMyOrder_(o, me);
    if (hide && !mine) return;                       // приховане — бачать лише власник і адміністратор
    var s = orderSummary_(o, admin || mine ? 'full' : mode);
    if (admin) withPaid_(s, o);
    if (mine) { s.mine = true; s.hidden = !!hide; }
    out.push(s);
  });
  return { orders: out, admin: admin, nameMode: admin ? 'full' : mode };
}

function apiGetOrder_(req) {
  var id = String(req.id || '');
  if (!id || id.length > 64 || !/^[\w-]+$/.test(id)) fail_('BAD_REQUEST', 'Не вказано замовлення');
  var order = null;
  readAll_(SHEETS.ORDERS).some(function (o) { if (o.id === id) { order = o; return true; } return false; });
  // старі бланки переносяться в архів — посилання на замовлення має працювати й далі.
  // Пошук в архіві читає всі його файли, тому вигадані номери обмежені за частотою.
  var arch = null;
  if (!order) {
    if (!rateLimit_('archlookup', 60, 60)) fail_('TOO_MANY', 'Забагато запитів. Спробуйте за хвилину.');
    arch = archiveFindOrder_(id);
  }
  if (arch) order = arch.order;
  if (!order) fail_('NOT_FOUND', 'Замовлення не знайдено');

  var admin = isAdmin_(req.token);
  var owner = !!req.key && safeEqual_(String(req.key), order.secret);
  var me = req.utoken ? currentUser_(req) : null;
  var mine = isMyOrder_(order, me);
  var full = admin || owner || mine;
  if (!full && hiddenOrders_()(order)) fail_('NOT_FOUND', 'Замовлення не знайдено');

  var items = (arch ? arch.items : readAll_(SHEETS.ITEMS).filter(function (i) { return i.orderId === id; }))
    .sort(function (a, b) { return a.position - b.position; })
    .map(itemOut_);

  var album = arch ? arch.album : findAlbum_(order.albumId);
  var summary = orderSummary_(order, full ? 'full' : publicNameMode_());
  // стороннім — лише фото й кількість: без телефону, коментаря та цін
  summary.phone = full ? order.phone : '';
  summary.comment = full ? order.comment : '';
  summary.commentHidden = false;
  summary.items = full ? items : items.map(function (i) { var c = {}; for (var k in i) c[k] = i[k]; c.price = null; return c; });
  summary.canSeeAll = full;
  summary.admin = admin;
  if (full) {
    withPaid_(summary, order);
    summary.shareKey = order.secret;     // для QR-коду замовлення: посилання, що відкриває його на іншому пристрої
    summary.payments = arch ? { card: false, test: false } : paymentsInfo_(order);
    summary.photosLink = arch ? arch.photosLink : orderPhotosLink_(order.id);
    summary.canEdit = !arch && canEditOrder_(album, admin, order);
  }
  if (arch) summary.archived = true;
  // скільки годин після видалення замовлення можна відновити (текст у вікні «Видалити замовлення?»)
  if (admin) summary.keepDeletedHours = TRASH_.KEEP_HOURS;
  return {
    order: summary,
    album: album ? {
      id: album.id, title: album.title, kindergarten: album.kindergarten, isPortrait: isPortraitAlbum_(album),
      // кінцева дата саме для групи цього замовлення
      deadline: groupDeadline_(album, order.groupName), open: isOpenFor_(album, order.groupName)
    } : null
  };
}

// ---------------------------------------------------------------
// Створення замовлення
// ---------------------------------------------------------------

function validateOrder_(album, input) {
  var L = AZART.LIMITS;
  var name = str_(input.clientName, L.maxName).replace(/\s+/g, ' ').trim();
  if (!name) fail_('BAD_REQUEST', 'Вкажіть прізвище та ім\'я');
  var phone = str_(input.phone, L.maxPhone).trim();
  var digits = phone.replace(/\D/g, '');
  if (!/^[0-9+()\-.\s]+$/.test(phone) || digits.length < 7 || digits.length > 15) {
    fail_('BAD_PHONE', 'Вкажіть коректний номер телефону');
  }
  var comment = str_(input.comment, L.maxComment).trim();

  var groupFolderId = str_(input.groupFolderId, L.maxFolderId).trim();
  if (groupFolderId && !/^[\w-]+$/.test(groupFolderId)) fail_('BAD_REQUEST', 'Некоректна група');
  var groupName = cleanGroupName_(str_(input.groupName, L.maxGroupName));

  var rows = Array.isArray(input.items) ? input.items : [];
  if (!rows.length) fail_('BAD_REQUEST', 'Додайте хоча б одне фото');
  if (rows.length > L.maxItems) fail_('BAD_REQUEST', 'Забагато позицій у замовленні');

  var items = rows.map(function (r, idx) {
    var n = idx + 1;
    r = r || {};
    var photo = str_(r.photoNumber, L.maxPhotoName).trim();
    if (!photo) fail_('BAD_ITEM', 'Рядок ' + n + ': не вказано номер фото');
    var type = String(r.photoType || '');
    if (album.types.indexOf(type) < 0) fail_('BAD_ITEM', 'Рядок ' + n + ': недопустимий тип фото');
    var format = String(r.photoFormat || '');
    if (album.formats.indexOf(format) < 0) fail_('BAD_ITEM', 'Рядок ' + n + ': недопустимий формат');
    var size = normSize_(r.photoSize);
    var count = Math.floor(Number(r.count));
    if (format === AZART.FORMAT_DIGITAL) {
      size = '';
      count = 1;
    } else {
      if (album.sizes.indexOf(size) < 0) fail_('BAD_ITEM', 'Рядок ' + n + ': недопустимий розмір');
      if (!isFinite(count) || count < 1 || count > L.maxCount) fail_('BAD_ITEM', 'Рядок ' + n + ': кількість має бути від 1 до ' + L.maxCount);
    }
    return { photoNumber: photo, photoType: type, photoSize: size, photoFormat: format, count: count };
  });

  return {
    clientName: name, phone: phone, comment: comment,
    groupFolderId: groupFolderId, groupName: groupName,
    items: items, isFullSession: !!input.isFullSession
  };
}

/** Папки груп бланка на Google Диску (кеш 30 хв): [{ id, name }]; null — Диск зараз не відповів. */
function albumGroupFolders_(album, fresh) {
  if (!album || !album.driveFolderId) return null;
  var cache = CacheService.getScriptCache();
  var key = 'agf:' + album.driveFolderId;
  if (!fresh) {
    var hit = cache.get(key);
    if (hit) { try { return JSON.parse(hit); } catch (e) { /* перечитуємо */ } }
  }
  try {
    var list = (driveChildren_([album.driveFolderId], 'folders')[album.driveFolderId] || [])
      .map(function (f) { return { id: String(f.id), name: String(f.name || '') }; });
    try { cache.put(key, JSON.stringify(list), 1800); } catch (e) { /* завеликий — без кешу */ }
    return list;
  } catch (e) {
    console.warn('Групи бланка з Диска: ' + (e && e.message));
    return null;
  }
}

/**
 * Група замовлення: папка має справді належати бланку, а назва береться з Диска, а не з запиту.
 * Так кінцеву дату групи не обійти, вписавши «Група1» замість «Група 1».
 * Якщо Диск недоступний — довіряємо сторінці (замовлення важливіші), адміністратору — завжди.
 */
function resolveGroup_(album, folderId, name, admin) {
  var list = albumGroupFolders_(album, false);
  if (!list) return { folderId: folderId, name: name };
  var find = function (l) { for (var i = 0; i < (l || []).length; i++) if (l[i].id === folderId) return l[i]; return null; };
  if (folderId) {
    var g = find(list) || find(albumGroupFolders_(album, true));
    if (g) return { folderId: g.id, name: cleanGroupName_(g.name) };
    if (admin) return { folderId: folderId, name: name };
    fail_('BAD_GROUP', 'Групу не знайдено в цьому бланку. Оновіть сторінку й оберіть групу ще раз.');
  }
  if (list.length && !admin) fail_('BAD_GROUP', 'Оберіть свою групу й відкрийте форму ще раз.');
  return { folderId: '', name: name };
}

/** Знімок цін на момент оформлення: зміна замовлення рахується за ним. */
function priceSnapshot_(prices) {
  var out = {};
  Object.keys(PRICE_DEFAULTS).forEach(function (k) { out[k] = Number(prices[k]); });
  return out;
}

/** Ціни для перерахунку замовлення: ті, що діяли під час оформлення (нові ключі — поточні). */
function orderPrices_(order) {
  var now = getPrices_();
  var snap = order && order.priceSnap;
  if (!snap || typeof snap !== 'object') return now;
  var out = {};
  Object.keys(now).forEach(function (k) { out[k] = isFinite(Number(snap[k])) && snap[k] !== null && snap[k] !== undefined ? Number(snap[k]) : now[k]; });
  return out;
}

function apiCreateOrder_(req) {
  var input = req.order;
  if (!input || typeof input !== 'object') fail_('BAD_REQUEST', 'Порожнє замовлення');
  var reqId = req.requestId ? String(req.requestId) : '';
  if (reqId && !/^[\w-]{8,64}$/.test(reqId)) fail_('BAD_REQUEST', 'Некоректний requestId');
  var admin = isAdmin_(req.token);
  var user = req.utoken ? currentUser_(req) : null;
  // група — до замка: перевірка на Диску може тривати секунду
  var pre = findAlbum_(input.albumId);
  var group = pre ? resolveGroup_(pre, str_(input.groupFolderId, AZART.LIMITS.maxFolderId).trim(),
    cleanGroupName_(str_(input.groupName, AZART.LIMITS.maxGroupName)), admin) : null;

  return withLock_(function () {
    var cache = CacheService.getScriptCache();
    if (reqId) {
      var hit = cache.get('rq:' + reqId);
      if (hit) { var prev = JSON.parse(hit); prev.duplicate = true; return prev; }
      // повтор спроби з чернетки (після перезавантаження чи обриву зв'язку): замовлення могло бути створене давно
      if (req.resume) {
        var made = findOrderByRequest_(reqId);
        if (made) { var again = createdResult_(made); again.duplicate = true; return again; }
      }
    }

    var album = findAlbum_(input.albumId);
    if (!album || !group || (album.draft && !admin)) fail_('NOT_FOUND', 'Бланк не знайдено');
    // кінцева дата — для групи замовлення (у групи може бути своя)
    if (!admin && !isOpenFor_(album, group.name) && getSettings_().acceptAfterDeadline !== 'yes') {
      fail_('CLOSED', 'Прийом замовлень за цим бланком завершено');
    }

    var data = {};
    for (var k in input) if (Object.prototype.hasOwnProperty.call(input, k)) data[k] = input[k];
    data.groupFolderId = group.folderId;
    data.groupName = group.name;
    var clean = validateOrder_(album, data);
    // ліміт рахуємо лише для справжніх замовлень (після перевірки даних): сміттєві запити його не вичерпують
    if (!admin && !rateLimit_('createOrder', 120, 60)) fail_('TOO_MANY', 'Забагато замовлень за хвилину. Спробуйте ще раз за хвилину.');
    var prices = getPrices_();
    var calc = calcOrder_(prices, album, clean.items, clean.isFullSession);

    var id = newId_();
    var secret = newSecret_();
    var createdAt = iso_();
    var itemRows = calc.items.map(function (it, i) {
      return {
        id: newId_(), orderId: id, photoNumber: it.photoNumber, photoType: it.photoType,
        photoSize: it.photoSize, photoFormat: it.savedFormat, position: i + 1,
        count: it.count, price: it.price
      };
    });

    appendRows_(SHEETS.ITEMS, itemRows);
    try {
      appendRows_(SHEETS.ORDERS, [{
        id: id, secret: secret, albumId: album.id, clientName: clean.clientName, phone: clean.phone,
        comment: clean.comment, status: AZART.STATUSES[0], groupFolderId: clean.groupFolderId,
        groupName: clean.groupName, createdAt: createdAt, totalPrice: calc.total,
        totalPhotos: calc.totalPhotos, isFullSession: calc.fullSession, userId: user ? user.id : '',
        requestId: reqId, priceSnap: priceSnapshot_(prices)
      }]);
    } catch (e) {
      try { deleteWhere_(SHEETS.ITEMS, function (r) { return r.orderId === id; }); } catch (e2) { /* ignore */ }
      throw e;
    }

    var result = {
      id: id, secret: secret, totalPrice: calc.total, totalPhotos: calc.totalPhotos,
      status: AZART.STATUSES[0], createdAt: createdAt, gift: calc.gift, percent: calc.percent,
      fullSession: calc.fullSession,
      payments: paymentsInfo_({ totalPrice: calc.total })
    };
    if (reqId) cache.put('rq:' + reqId, JSON.stringify(result), AZART.IDEMPOTENCY_TTL_SEC);
    return result;
  });
}

/** Ті самі позиції в тому самому порядку (фото, тип, розмір, формат — як його збереже сервер, кількість). */
function sameItems_(oldItems, newItems) {
  if (oldItems.length !== newItems.length) return false;
  for (var i = 0; i < oldItems.length; i++) {
    var a = oldItems[i], b = newItems[i];
    if (String(a.photoNumber) !== String(b.photoNumber) || String(a.photoType) !== String(b.photoType) ||
        normSize_(a.photoSize) !== normSize_(b.photoSize) || String(a.photoFormat) !== String(b.savedFormat || b.photoFormat) ||
        Number(a.count) !== Number(b.count)) return false;
  }
  return true;
}

/** Замовлення, створене спробою з цим requestId (або null). */
function findOrderByRequest_(reqId) {
  if (!reqId) return null;
  var rows = readAll_(SHEETS.ORDERS);
  for (var i = rows.length - 1; i >= 0; i--) if (rows[i].requestId === reqId) return rows[i];
  return null;
}

/** Відповідь «замовлення оформлено» для вже створеного замовлення. */
function createdResult_(o) {
  return {
    id: o.id, secret: o.secret, totalPrice: Number(o.totalPrice) || 0, totalPhotos: Number(o.totalPhotos) || 0,
    status: o.status, createdAt: o.createdAt, fullSession: !!o.isFullSession,
    clientName: o.clientName, payments: paymentsInfo_(o)
  };
}

/**
 * { requestId } → { done, order? }. Форма питає це після перезавантаження сторінки, якщо попередня
 * відправка не дочекалась відповіді: чи замовлення вже створене. Під блокуванням — тож якщо той самий
 * запит саме обробляється, відповідь буде після нього.
 */
function apiCheckRequest_(req) {
  var reqId = String(req.requestId || '');
  if (!/^[\w-]{8,64}$/.test(reqId)) fail_('BAD_REQUEST', 'Некоректний requestId');
  if (!rateLimit_('checkRequest', 60, 60)) fail_('TOO_MANY', 'Забагато запитів. Спробуйте за хвилину.');
  return withLock_(function () {
    var hit = CacheService.getScriptCache().get('rq:' + reqId);
    var o = hit ? findOrderRow_(JSON.parse(hit).id) : null;
    if (!o) o = findOrderByRequest_(reqId);
    if (o) return { done: true, order: createdResult_(o) };
    return hit ? { done: true, order: JSON.parse(hit) } : { done: false };
  });
}

// ---------------------------------------------------------------
// Зміна замовлення клієнтом (поки прийом замовлень за бланком відкритий)
// ---------------------------------------------------------------

/**
 * { id, key | utoken | token, order: { clientName, phone, comment, items, isFullSession }, requestId }
 * Група лишається та сама. Сума рахується заново; якщо замовлення вже оплачене карткою —
 * у відповіді різниця: due > 0 — доплата (карткою зараз чи готівкою при отриманні), due < 0 — повернути при отриманні.
 */
function apiUpdateOrder_(req) {
  var input = req.order;
  if (!input || typeof input !== 'object') fail_('BAD_REQUEST', 'Порожнє замовлення');
  var reqId = req.requestId ? String(req.requestId) : '';
  if (reqId && !/^[\w-]{8,64}$/.test(reqId)) fail_('BAD_REQUEST', 'Некоректний requestId');
  var admin = isAdmin_(req.token);
  var user = req.utoken ? currentUser_(req) : null;

  return withLock_(function () {
    var cache = CacheService.getScriptCache();
    if (reqId) {
      var hit = cache.get('ru:' + reqId);
      if (hit) { var prev = JSON.parse(hit); prev.duplicate = true; return prev; }
    }

    var order = findOrderRow_(req.id);
    if (!order) {
      if (req.id && archiveFindOrder_(String(req.id))) fail_('CLOSED', 'Прийом замовлень за цим бланком завершено — змінити замовлення вже не можна');
      fail_('NOT_FOUND', 'Замовлення не знайдено');
    }
    var owner = (!!req.key && safeEqual_(String(req.key), order.secret)) || isMyOrder_(order, user);
    if (!owner && !admin) fail_('FORBIDDEN', 'Немає доступу до цього замовлення');
    var album = findAlbum_(order.albumId);
    if (!album) fail_('NOT_FOUND', 'Бланк не знайдено');
    if (!admin && order.issuedAt) fail_('CLOSED', 'Фото за цим замовленням уже видано — змінити його не можна. Напишіть фотографу.');
    if (!canEditOrder_(album, admin, order)) fail_('CLOSED', 'Прийом замовлень за цим бланком завершено — змінити замовлення вже не можна');

    // група та сама: фото обирали з її папки
    var data = {};
    for (var k in input) if (Object.prototype.hasOwnProperty.call(input, k)) data[k] = input[k];
    data.groupFolderId = order.groupFolderId;
    data.groupName = order.groupName;
    var clean = validateOrder_(album, data);
    clean.groupFolderId = order.groupFolderId;
    clean.groupName = order.groupName;
    if (!rateLimit_('updateOrder', 120, 60)) fail_('TOO_MANY', 'Забагато запитів. Спробуйте за хвилину.');

    var prevTotal = Number(order.totalPrice) || 0;
    // замовлення, оплачене до появи змін: запам'ятовуємо, скільки саме сплачено
    if (order.payStatus === 'paid' && !(Number(order.payAmount) > 0)) order.payAmount = prevTotal;

    var oldItems = readAll_(SHEETS.ITEMS).filter(function (i) { return i.orderId === order.id; })
      .sort(function (a, b) { return a.position - b.position; });
    // рахуємо за цінами на момент оформлення, а не за теперішніми
    var calc = calcOrder_(orderPrices_(order), album, clean.items, clean.isFullSession);
    // позиції ті самі (клієнт виправив лише ім'я, телефон чи коментар) — суму й позиції не чіпаємо взагалі
    var same = !!order.isFullSession === !!calc.fullSession && sameItems_(oldItems, calc.items);
    if (same) {
      calc.total = prevTotal;
      calc.totalPhotos = Number(order.totalPhotos) || 0;
    } else {
      // спершу нові позиції, потім прибираємо старі: збій посередині не лишить замовлення порожнім
      var oldIds = {};
      oldItems.forEach(function (i) { oldIds[i.id] = true; });
      appendRows_(SHEETS.ITEMS, calc.items.map(function (it, i) {
        return {
          id: newId_(), orderId: order.id, photoNumber: it.photoNumber, photoType: it.photoType,
          photoSize: it.photoSize, photoFormat: it.savedFormat, position: i + 1,
          count: it.count, price: it.price
        };
      }));
      deleteWhere_(SHEETS.ITEMS, function (i) { return oldIds[i.id] === true; });
    }

    order.clientName = clean.clientName;
    order.phone = clean.phone;
    order.comment = clean.comment;
    order.totalPrice = calc.total;
    order.totalPhotos = calc.totalPhotos;
    order.isFullSession = calc.fullSession;
    order.editedAt = iso_();
    // старе замовлення без знімка цін: далі рахуємо за цінами цієї зміни
    if (!order.priceSnap || typeof order.priceSnap !== 'object') order.priceSnap = priceSnapshot_(getPrices_());
    if (dueOf_(order) <= 0) order.dueMethod = '';
    writeRow_(SHEETS.ORDERS, order);

    var st = payState_(order);
    var result = {
      id: order.id, totalPrice: calc.total, totalPhotos: calc.totalPhotos, prevTotal: prevTotal,
      gift: calc.gift, percent: calc.percent, fullSession: calc.fullSession, editedAt: order.editedAt,
      method: order.payMethod || '', paid: st.paid, paidAmount: st.paidAmount, received: st.received, due: st.due, dueMethod: st.dueMethod,
      payments: paymentsInfo_(order)
    };
    if (reqId) cache.put('ru:' + reqId, JSON.stringify(result), AZART.IDEMPOTENCY_TTL_SEC);
    return result;
  });
}
