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
  try {
    var raw = (e && e.postData && e.postData.contents) || '';
    if (!raw) fail_('BAD_REQUEST', 'Порожній запит');
    if (raw.length > AZART.LIMITS.maxUploadBytes + 200000) fail_('TOO_LARGE', 'Запит завеликий');
    var req;
    try { req = JSON.parse(raw); } catch (err) { fail_('BAD_REQUEST', 'Некоректний JSON'); }
    if (!req || typeof req !== 'object') fail_('BAD_REQUEST', 'Некоректний запит');

    var action = String(req.action || '');
    var routes = routes_();
    var route = Object.prototype.hasOwnProperty.call(routes, action) ? routes[action] : null;
    if (!route) fail_('BAD_REQUEST', 'Невідома дія: ' + action.slice(0, 40));

    if (route.admin && !isAdmin_(req.token)) fail_('UNAUTHORIZED', 'Потрібен вхід адміністратора');

    var out = { ok: true, data: route.fn(req) };
    // Адміністратор працює — подовжуємо вхід, щоб не викидало посеред роботи.
    if (route.admin) { var renew = renewToken_(req.token); if (renew) out.renew = renew; }
    // Користувач заходить на сайт — подовжуємо його вхід (раз на добу), щоб не викидало ніколи.
    if (req.utoken) { var urenew = renewUserToken_(req); if (urenew) out.urenew = urenew; }
    return json_(out);
  } catch (err) {
    if (err instanceof ApiError_) {
      return json_({ ok: false, error: { code: err.code, message: err.message } });
    }
    console.error('API error: ' + (err && err.stack ? err.stack : err));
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
  clientCard:       { fn: apiClientCard_, admin: true },
  saveAlbum:        { fn: apiSaveAlbum_, admin: true },
  deleteAlbum:      { fn: apiDeleteAlbum_, admin: true },
  savePrices:       { fn: apiSavePrices_, admin: true },
  setOrderStatus:   { fn: apiSetOrderStatus_, admin: true },
  deleteOrder:      { fn: apiDeleteOrder_, admin: true },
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
  importData:       { fn: apiImportData_, admin: true },
  migrateWixPhotos: { fn: apiMigrateWixPhotos_, admin: true },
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

function rateLimit_(bucket, max, windowSec) {
  var cache = CacheService.getScriptCache();
  var key = 'rl:' + bucket;
  var n = Number(cache.get(key) || 0);
  if (n >= max) return false;
  cache.put(key, String(n + 1), windowSec);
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
  var credential = typeof req.credential === 'string' ? req.credential : '';
  if (!credential || credential.length > 4000) loginFailed_(cache, fails, 'BAD_CREDENTIAL', 'Не вдалося перевірити вхід Google. Спробуйте ще раз.');

  var info = googleTokenInfo_(credential);
  if (!info) loginFailed_(cache, fails, 'BAD_CREDENTIAL', 'Не вдалося перевірити вхід Google. Спробуйте ще раз.');
  if (String(info.aud) !== clientId) {
    loginFailed_(cache, fails, 'BAD_CREDENTIAL', 'Вхід призначений для іншого застосунку: GOOGLE_CLIENT_ID на сервері не збігається з config.js сайту.');
  }
  var iss = String(info.iss || '');
  var exp = Number(info.exp || 0);
  if ((iss !== 'accounts.google.com' && iss !== 'https://accounts.google.com') || !(exp > Math.floor(Date.now() / 1000))) {
    loginFailed_(cache, fails, 'BAD_CREDENTIAL', 'Вхід Google застарів. Спробуйте ще раз.');
  }
  var email = String(info.email || '').toLowerCase();
  var verified = info.email_verified === true || info.email_verified === 'true';
  if (!email || !verified || admins.indexOf(email) < 0) {
    loginFailed_(cache, fails, 'FORBIDDEN', 'Акаунт ' + (email || '(без адреси)') + ' не має доступу адміністратора.');
  }
  cache.remove('loginFails');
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
  if (k) for (var i = 0; i < list.length; i++) if (groupKey_(list[i].group) === k) return list[i].deadline;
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
    isPortrait: isPortraitAlbum_(a), open: isOpen_(a), createdAt: a.createdAt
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

function orderSummary_(o, nameMode) {
  return {
    id: o.id,
    clientName: nameMode === 'short' ? maskName_(o.clientName) : o.clientName,
    totalPrice: o.totalPrice, totalPhotos: o.totalPhotos, status: o.status,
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
  summary.due = st.due;
  summary.dueMethod = st.dueMethod;
  summary.payMethod = o.payMethod || '';
  summary.editedAt = o.editedAt || '';
  return summary;
}

/** Чи може клієнт змінити замовлення: поки його група приймає замовлення (адміністратор — завжди). */
function canEditOrder_(album, admin, groupName) {
  return !!album && (admin || isOpenFor_(album, groupName));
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
  var list = loadAlbums_().filter(function (a) { return !kg || a.kindergarten === kg; });
  list = sortByCreatedDesc_(list).map(albumPublic_);
  return { albums: list };
}

function apiGetAlbum_(req) {
  var a = findAlbum_(req.id);
  if (!a) fail_('NOT_FOUND', 'Бланк не знайдено');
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
  var mode = getSettings_().publicNameMode;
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
  return { orders: out, admin: admin };
}

function apiGetOrder_(req) {
  var id = String(req.id || '');
  if (!id) fail_('BAD_REQUEST', 'Не вказано замовлення');
  var order = null;
  readAll_(SHEETS.ORDERS).some(function (o) { if (o.id === id) { order = o; return true; } return false; });
  // старі бланки переносяться в архів — посилання на замовлення має працювати й далі
  var arch = order ? null : archiveFindOrder_(id);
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
  var summary = orderSummary_(order, full ? 'full' : getSettings_().publicNameMode);
  summary.phone = full ? order.phone : maskPhone_(order.phone);
  summary.comment = full ? order.comment : '';
  summary.commentHidden = !full && !!order.comment;
  summary.items = items;
  summary.canSeeAll = full;
  summary.admin = admin;
  if (full) {
    withPaid_(summary, order);
    summary.shareKey = order.secret;     // для QR-коду замовлення: посилання, що відкриває його на іншому пристрої
    summary.payments = arch ? { card: false, test: false } : paymentsInfo_(order);
    summary.photosLink = arch ? arch.photosLink : orderPhotosLink_(order.id);
    summary.canEdit = !arch && canEditOrder_(album, admin, order.groupName);
  }
  if (arch) summary.archived = true;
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

function apiCreateOrder_(req) {
  var input = req.order;
  if (!input || typeof input !== 'object') fail_('BAD_REQUEST', 'Порожнє замовлення');
  var reqId = req.requestId ? String(req.requestId) : '';
  if (reqId && !/^[\w-]{8,64}$/.test(reqId)) fail_('BAD_REQUEST', 'Некоректний requestId');
  if (!rateLimit_('createOrder', 90, 60)) fail_('TOO_MANY', 'Забагато запитів. Спробуйте за хвилину.');
  var admin = isAdmin_(req.token);
  var user = req.utoken ? currentUser_(req) : null;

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
    if (!album) fail_('NOT_FOUND', 'Бланк не знайдено');
    // кінцева дата — для групи замовлення (у групи може бути своя)
    if (!admin && !isOpenFor_(album, cleanGroupName_(str_(input.groupName, AZART.LIMITS.maxGroupName))) &&
        getSettings_().acceptAfterDeadline !== 'yes') {
      fail_('CLOSED', 'Прийом замовлень за цим бланком завершено');
    }

    var clean = validateOrder_(album, input);
    var calc = calcOrder_(getPrices_(), album, clean.items, clean.isFullSession);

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
        requestId: reqId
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
  if (!rateLimit_('updateOrder', 90, 60)) fail_('TOO_MANY', 'Забагато запитів. Спробуйте за хвилину.');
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
    if (!canEditOrder_(album, admin, order.groupName)) fail_('CLOSED', 'Прийом замовлень за цим бланком завершено — змінити замовлення вже не можна');

    // група та сама: фото обирали з її папки
    var data = {};
    for (var k in input) if (Object.prototype.hasOwnProperty.call(input, k)) data[k] = input[k];
    data.groupFolderId = order.groupFolderId;
    data.groupName = order.groupName;
    var clean = validateOrder_(album, data);
    clean.groupFolderId = order.groupFolderId;
    clean.groupName = order.groupName;
    var calc = calcOrder_(getPrices_(), album, clean.items, clean.isFullSession);

    var prevTotal = Number(order.totalPrice) || 0;
    // замовлення, оплачене до появи змін: запам'ятовуємо, скільки саме сплачено
    if (order.payStatus === 'paid' && !(Number(order.payAmount) > 0)) order.payAmount = prevTotal;

    // спершу нові позиції, потім прибираємо старі: збій посередині не лишить замовлення порожнім
    var oldIds = {};
    readAll_(SHEETS.ITEMS).forEach(function (i) { if (i.orderId === order.id) oldIds[i.id] = true; });
    appendRows_(SHEETS.ITEMS, calc.items.map(function (it, i) {
      return {
        id: newId_(), orderId: order.id, photoNumber: it.photoNumber, photoType: it.photoType,
        photoSize: it.photoSize, photoFormat: it.savedFormat, position: i + 1,
        count: it.count, price: it.price
      };
    }));
    deleteWhere_(SHEETS.ITEMS, function (i) { return oldIds[i.id] === true; });

    order.clientName = clean.clientName;
    order.phone = clean.phone;
    order.comment = clean.comment;
    order.totalPrice = calc.total;
    order.totalPhotos = calc.totalPhotos;
    order.isFullSession = calc.fullSession;
    order.editedAt = iso_();
    if (dueOf_(order) <= 0) order.dueMethod = '';
    writeRow_(SHEETS.ORDERS, order);

    var st = payState_(order);
    var result = {
      id: order.id, totalPrice: calc.total, totalPhotos: calc.totalPhotos, prevTotal: prevTotal,
      gift: calc.gift, percent: calc.percent, fullSession: calc.fullSession, editedAt: order.editedAt,
      method: order.payMethod || '', paid: st.paid, paidAmount: st.paidAmount, due: st.due, dueMethod: st.dueMethod,
      payments: paymentsInfo_(order)
    };
    if (reqId) cache.put('ru:' + reqId, JSON.stringify(result), AZART.IDEMPOTENCY_TTL_SEC);
    return result;
  });
}
