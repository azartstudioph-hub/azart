/**
 * Admin.gs — дії, доступні лише адміністратору (потрібен токен після login).
 */

// ---------------------------------------------------------------
// Огляд
// ---------------------------------------------------------------

function apiAdminOverview_(req) {
  // адреса сервера з config.js сайту — для повідомлень LiqPay (так вони не підуть на інше розгортання)
  try { if (req && req.apiUrl) rememberServerUrl_(req.apiUrl); } catch (e) { /* не критично */ }
  // фонові запуски (щоденні сповіщення, звірка оплат) — на місці; раз на 6 годин
  try {
    var cache = CacheService.getScriptCache();
    if (!cache.get('trgok')) { ensureTriggers_(); cache.put('trgok', '1', 21600); }
  } catch (e) { console.warn('Тригери: ' + (e && e.message)); }
  var counts = {};
  var orders = readAll_(SHEETS.ORDERS);
  orders.forEach(function (o) { counts[o.albumId] = (counts[o.albumId] || 0) + 1; });
  var lastDay = lastOrderDays_(orders);
  var users = allUsers_();
  var albums = sortByCreatedDesc_(loadAlbums_()).map(function (a) {
    var p = albumPublic_(a);
    p.orderCount = counts[a.id] || 0;
    var r = archiveReady_(a, lastDay[a.id]);
    p.archivable = r.ok;
    p.idleDays = r.idle;
    p.stats = albumStats_(a, orders, users);
    return p;
  });
  var db = null;
  try { db = dbUsage_(); } catch (e) { console.error('dbUsage_: ' + (e && e.message)); }
  return {
    albums: albums, totals: { albums: albums.length, orders: orders.length }, db: db,
    warnings: adminWarnings_(), reports: reportsUnseen_()
  };
}

/**
 * Статистика бланка для картки в адмінці: сума, оплачено карткою, зібрано готівкою, ще зібрати / повернути,
 * видано, і скільки батьків садочка з акаунтом ще не замовили.
 */
function albumStats_(a, orders, users) {
  var st = { sum: 0, card: 0, cash: 0, toCollect: 0, toRefund: 0, issued: 0, count: 0, waiting: 0, parents: 0 };
  orders.forEach(function (o) {
    if (o.albumId !== a.id) return;
    st.count++;
    st.sum += Number(o.totalPrice) || 0;
    st.card += paidSum_(o);
    if (o.cashAt) st.cash += Number(o.cashAmount) || 0;
    var left = settleOf_(o);
    if (left > 0) st.toCollect += left; else if (left < 0) st.toRefund += -left;
    if (o.issuedAt) st.issued++;
  });
  if (isOpen_(a) || orders.some(function (o) { return o.albumId === a.id; })) {
    var ordered = orderedIn_(a.id, orders);
    users.forEach(function (u) {
      if (u.status === 'blocked') return;
      var kids = userKids_(u).filter(function (k) { return k.kindergarten === a.kindergarten; });
      if (!kids.length) return;
      st.parents++;
      if (!kids.some(function (k) { return ordered(u, Number(k.groupName) || 0); })) st.waiting++;
    });
  }
  ['sum', 'card', 'cash', 'toCollect', 'toRefund'].forEach(function (k) { st[k] = money2_(st[k]); });
  return st;
}

/** Попередження в адмінці: оплату карткою ввімкнено, а дані ФОП для оферти не заповнені тощо. */
function adminWarnings_() {
  var out = [];
  var st = getSettings_();
  if (cardMode_() !== 'off') {
    var miss = ['fopName', 'fopTaxId', 'fopAddress', 'fopEmail'].filter(function (k) { return !String(st[k] || '').trim(); });
    if (miss.length) out.push({ code: 'FOP_MISSING', fields: miss });
    if (!liqpayServerUrl_()) out.push({ code: 'LIQPAY_URL' });
  }
  var errors = 0;
  var since = iso_(new Date(Date.now() - 2 * 86400000));
  try { readAll_(SHEETS.EVENTS).forEach(function (e) { if (e.level === 'error' && e.at >= since) errors++; }); } catch (e) { /* не критично */ }
  if (errors) out.push({ code: 'RECENT_ERRORS', count: errors });
  return out;
}

// ---------------------------------------------------------------
// Бланки
// ---------------------------------------------------------------

function validateAlbum_(a) {
  var L = AZART.LIMITS;
  var title = str_(a.title, L.maxTitle).replace(/\s+/g, ' ').trim();
  if (!title) fail_('BAD_REQUEST', 'Вкажіть назву бланка');
  var kindergarten = str_(a.kindergarten, 40).trim();
  if (!kindergarten) fail_('BAD_REQUEST', 'Оберіть садочок');

  var types = normList_(a.types, AZART.TYPES);
  if (!types.length) fail_('BAD_REQUEST', 'Оберіть хоча б один тип фото');
  if (types.indexOf(AZART.TYPE_PORTRAIT) >= 0 && types.length > 1) {
    fail_('BAD_REQUEST', 'Тип «Портрет» не можна поєднувати з іншими типами');
  }
  var sizes = normList_(a.sizes, AZART.SIZES, normSize_);
  if (!sizes.length) fail_('BAD_REQUEST', 'Оберіть хоча б один розмір');
  var formats = normList_(a.formats, AZART.FORMATS);
  if (!formats.length) fail_('BAD_REQUEST', 'Оберіть хоча б один формат');

  var deadline = String(a.deadline || '').trim();
  if (deadline && !validYmd_(deadline)) fail_('BAD_REQUEST', 'Некоректна кінцева дата');
  // окремі дати для груп (наприклад, групи, додані пізніше, приймають замовлення довше)
  var gd = Array.isArray(a.groupDeadlines) ? a.groupDeadlines : [];
  gd.forEach(function (g) {
    if (g && String(g.group || '').trim() && !validYmd_(String(g.deadline || ''))) {
      fail_('BAD_REQUEST', 'Некоректна дата для групи «' + str_(g.group, 60) + '»');
    }
  });
  var groupDeadlines = cleanGroupDeadlines_(gd);
  var folder = str_(a.driveFolderId, L.maxFolderId).trim();
  if (folder && !/^[\w-]+$/.test(folder)) fail_('BAD_REQUEST', 'Некоректний ID папки Google Drive');

  var ranges = [];
  (Array.isArray(a.typeRanges) ? a.typeRanges : []).slice(0, L.maxRanges).forEach(function (r) {
    if (!r) return;
    var from = Math.floor(Number(r.from)), to = Math.floor(Number(r.to));
    if (!isFinite(from) || !isFinite(to) || from < 0 || to < from || to > 99999999) return;
    if (types.indexOf(r.type) < 0) return;
    ranges.push({ from: from, to: to, type: r.type, group: cleanGroupName_(str_(r.group, L.maxGroupName)) });
  });
  // діапазони однієї групи не можуть перетинатися (одне фото — один тип)
  var byGroup = {};
  ranges.forEach(function (r) {
    var k = groupKey_(r.group).replace(/[^0-9a-zа-яіїєґ]/g, '');
    (byGroup[k] = byGroup[k] || []).push(r);
  });
  Object.keys(byGroup).forEach(function (k) {
    var list = byGroup[k].slice().sort(function (a, b) { return a.from - b.from; });
    for (var i = 0; i < list.length - 1; i++) {
      if (list[i].to >= list[i + 1].from) {
        fail_('BAD_REQUEST', 'Діапазони перетинаються' + (list[i].group ? ' у групі «' + list[i].group + '»' : '') + ': ' +
          list[i].from + '–' + list[i].to + ' і ' + list[i + 1].from + '–' + list[i + 1].to);
      }
    }
  });

  return {
    title: title, kindergarten: kindergarten, deadline: deadline, driveFolderId: folder,
    types: types, sizes: sizes, formats: formats, typeRanges: ranges,
    groupDeadlines: groupDeadlines,
    discountEnabled: !!a.discountEnabled,
    draft: a.draft === true
  };
}

function apiSaveAlbum_(req) {
  var input = req.album;
  if (!input || typeof input !== 'object') fail_('BAD_REQUEST', 'Порожній бланк');
  var clean = validateAlbum_(input);
  var created = null, updated = null, groupsBefore = [];
  var out = withLock_(function () {
    var now = iso_();
    var rows = readAll_(SHEETS.ALBUMS);
    // назви бланків мають бути унікальними (без урахування регістру й зайвих пробілів)
    var norm = function (s) { return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase(); };
    rows.forEach(function (r) {
      if (r.id !== input.id && norm(r.title) === norm(clean.title)) fail_('DUPLICATE', 'Бланк «' + r.title + '» вже існує.');
    });
    if (input.id) {
      var row = null;
      rows.forEach(function (r) { if (r.id === input.id) row = r; });
      if (!row) fail_('NOT_FOUND', 'Бланк не знайдено');
      groupsBefore = cleanGroupDeadlines_(row.groupDeadlines);
      Object.keys(clean).forEach(function (k) { row[k] = clean[k]; });
      row.updatedAt = now;
      writeRow_(SHEETS.ALBUMS, row);
      updated = albumFromRow_(row);
      return { album: albumPublic_(updated) };
    }
    var obj = {};
    Object.keys(clean).forEach(function (k) { obj[k] = clean[k]; });
    obj.id = newId_();
    obj.createdAt = now;
    obj.updatedAt = now;
    appendRows_(SHEETS.ALBUMS, [obj]);
    created = albumFromRow_(obj);
    return { album: albumPublic_(created) };
  });
  // новий бланк — сповістити батьків цього садочка (галочка в адмінці); чернетку — лише після публікації
  if (created && req.notify === true && !created.draft) {
    try { out.notified = notifyNewAlbum_(created); } catch (e) { console.error('Сповіщення про бланк: ' + (e && e.message)); out.notified = 0; }
    if (!notifyTypeOn_('blank')) out.notifyDisabled = true;      // вимкнено в «Сповіщення → Типи»
  }
  // нова чи змінена окрема дата групи — батькам цих груп (галочка на екрані «Дати для груп»)
  if (updated && req.notifyGroups === true) {
    try { out.groupNotified = notifyGroupDeadlines_(updated, groupsBefore); }
    catch (e) { console.error('Сповіщення про дати груп: ' + (e && e.message)); out.groupNotified = 0; }
    if (!notifyTypeOn_('blank')) out.notifyDisabled = true;
  }
  return out;
}

/** Опублікувати чернетку бланка: { id, notify } — батьки бачать бланк, за бажанням — сповіщення. */
function apiPublishAlbum_(req) {
  var id = String(req.id || '');
  var album = withLock_(function () {
    var row = null;
    readAll_(SHEETS.ALBUMS).forEach(function (r) { if (r.id === id) row = r; });
    if (!row) fail_('NOT_FOUND', 'Бланк не знайдено');
    row.draft = false;
    row.updatedAt = iso_();
    writeRow_(SHEETS.ALBUMS, row);
    return albumFromRow_(row);
  });
  var out = { album: albumPublic_(album) };
  if (req.notify === true) {
    try { out.notified = notifyNewAlbum_(album); } catch (e) { logEvent_('error', 'notify', 'Сповіщення про бланк не надіслано', String((e && e.message) || e), id); out.notified = 0; }
    if (!notifyTypeOn_('blank')) out.notifyDisabled = true;
  }
  return out;
}

function apiDeleteAlbum_(req) {
  var id = String(req.id || '');
  if (!id) fail_('BAD_REQUEST', 'Не вказано бланк');
  return withLock_(function () {
    if (!findAlbum_(id)) fail_('NOT_FOUND', 'Бланк не знайдено');
    var orderIds = {};
    readAll_(SHEETS.ORDERS).forEach(function (o) { if (o.albumId === id) orderIds[o.id] = true; });
    var items = deleteWhere_(SHEETS.ITEMS, function (i) { return orderIds[i.orderId] === true; });
    var orders = deleteWhere_(SHEETS.ORDERS, function (o) { return o.albumId === id; });
    deleteWhere_(SHEETS.ALBUMS, function (a) { return a.id === id; });
    return { deleted: true, orders: orders, items: items };
  });
}

// ---------------------------------------------------------------
// Ціни та налаштування
// ---------------------------------------------------------------

function apiSavePrices_(req) {
  if (!req.prices || typeof req.prices !== 'object') fail_('BAD_REQUEST', 'Порожні ціни');
  return withLock_(function () { return { prices: savePrices_(req.prices) }; });
}

function apiGetSettings_() {
  return { settings: getSettings_(), liqpay: { keys: liqpayKeysSet_() } };
}

function apiSaveSettings_(req) {
  var input = req.settings || {};
  var allowed = {
    publicNameMode: ['short', 'hidden'],
    acceptAfterDeadline: ['yes', 'no'],
    cardPayments: ['off', 'test', 'on']
  };
  return withLock_(function () {
    var rows = readAll_(SHEETS.SETTINGS);
    var byKey = {};
    rows.forEach(function (r) { byKey[r.key] = r; });
    var add = [];
    var put = function (k, v) {
      if (byKey[k]) { byKey[k].value = v; writeRow_(SHEETS.SETTINGS, byKey[k]); }
      else add.push({ key: k, value: v });
    };
    Object.keys(allowed).forEach(function (k) {
      if (!Object.prototype.hasOwnProperty.call(input, k)) return;
      var v = String(input[k]);
      if (allowed[k].indexOf(v) < 0) fail_('BAD_REQUEST', 'Некоректне значення: ' + k);
      if (k === 'cardPayments' && v !== 'off' && !liqpayKeysSet_()) {
        fail_('NOT_CONFIGURED', 'Спершу додайте ключі LiqPay у Script properties (LIQPAY_PUBLIC_KEY, LIQPAY_PRIVATE_KEY).');
      }
      put(k, v);
    });
    Object.keys(SETTINGS_TEXT).forEach(function (k) {
      if (!Object.prototype.hasOwnProperty.call(input, k)) return;
      var v = str_(input[k], SETTINGS_TEXT[k]).replace(/\s+/g, ' ').trim();
      if (k === 'fopEmail' && v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) fail_('BAD_REQUEST', 'Некоректна електронна адреса');
      put(k, v);
    });
    if (add.length) appendRows_(SHEETS.SETTINGS, add);
    return { settings: getSettings_(), liqpay: { keys: liqpayKeysSet_() } };
  });
}

// ---------------------------------------------------------------
// Замовлення
// ---------------------------------------------------------------

function apiSetOrderStatus_(req) {
  var id = String(req.id || '');
  var status = String(req.status || '');
  if (AZART.STATUSES.indexOf(status) < 0) fail_('BAD_REQUEST', 'Недопустимий статус');
  return withLock_(function () {
    var row = null;
    readAll_(SHEETS.ORDERS).forEach(function (o) { if (o.id === id) row = o; });
    if (!row) fail_('NOT_FOUND', 'Замовлення не знайдено');
    row.status = status;
    writeRow_(SHEETS.ORDERS, row);
    return { id: id, status: status };
  });
}

function apiDeleteOrder_(req) {
  var id = String(req.id || '');
  return withLock_(function () {
    var n = deleteWhere_(SHEETS.ORDERS, function (o) { return o.id === id; });
    if (!n) fail_('NOT_FOUND', 'Замовлення не знайдено');
    deleteWhere_(SHEETS.ITEMS, function (i) { return i.orderId === id; });
    return { deleted: true };
  });
}

/** Замовлення бланка разом з позиціями і контактами (для друку та адмін-сторінок). */
function apiListOrdersFull_(req) {
  var albumId = String(req.albumId || '');
  var groupId = req.groupFolderId === undefined || req.groupFolderId === null ? null : String(req.groupFolderId);
  var orders = readAll_(SHEETS.ORDERS).filter(function (o) {
    return o.albumId === albumId && (groupId === null || o.groupFolderId === groupId);
  });
  var set = {};
  orders.forEach(function (o) { set[o.id] = true; });
  var byOrder = {};
  readAll_(SHEETS.ITEMS).forEach(function (i) {
    if (!set[i.orderId]) return;
    (byOrder[i.orderId] = byOrder[i.orderId] || []).push(i);
  });
  var out = sortByCreatedDesc_(orders).map(function (o) {
    var s = withPaid_(orderSummary_(o, 'full'), o);
    s.phone = o.phone;
    s.comment = o.comment;
    s.items = (byOrder[o.id] || []).sort(function (a, b) { return a.position - b.position; }).map(itemOut_);
    return s;
  });
  return { orders: out };
}

// ---------------------------------------------------------------
// Експорт для програми сортування фото (формат як у Wix exportData)
// ---------------------------------------------------------------

function cyrSize_(s) {
  // У Wix розміри містили кириличну «х» (10х15) — сортувальник очікує саме її.
  return String(s || '').replace(/x/g, 'х');
}

function apiExportData_(req) {
  var albumId = req.albumId ? String(req.albumId) : '';
  if (!albumId) {
    return {
      albums: sortByCreatedDesc_(loadAlbums_()).map(function (a) { return { id: a.id, title: a.title || '' }; })
    };
  }
  var album = findAlbum_(albumId);
  if (!album) fail_('NOT_FOUND', 'Бланк не знайдено');
  var orders = readAll_(SHEETS.ORDERS).filter(function (o) { return o.albumId === albumId; });
  orders.sort(function (a, b) { return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0; });
  var set = {};
  orders.forEach(function (o) { set[o.id] = true; });
  var byOrder = {};
  readAll_(SHEETS.ITEMS).forEach(function (i) {
    if (!set[i.orderId]) return;
    (byOrder[i.orderId] = byOrder[i.orderId] || []).push(i);
  });
  return {
    album: { id: album.id, title: album.title || '' },
    orders: orders.map(function (o) {
      var items = (byOrder[o.id] || []).sort(function (a, b) { return a.position - b.position; });
      return {
        id: o.id,
        name: o.clientName || '',
        group: o.groupName || '',
        groupFolderId: o.groupFolderId || '',
        items: items.map(function (i) {
          return { photo: i.photoNumber || '', size: cyrSize_(i.photoSize), format: i.photoFormat || '', count: Number(i.count) || 1 };
        })
      };
    })
  };
}

// ---------------------------------------------------------------
// Фото груп (бібліотека, спільна для садочка)
// ---------------------------------------------------------------

function groupPhotosFolder_() {
  var id = prop_(PROPS.GROUP_PHOTOS_FOLDER_ID);
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* створимо нову */ }
  }
  var folder = DriveApp.createFolder('AZART — фото груп');
  try { folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e2) { /* політика домену */ }
  setProp_(PROPS.GROUP_PHOTOS_FOLDER_ID, folder.getId());
  return folder;
}

function imageKind_(bytes) {
  function u(i) { return (bytes[i] + 256) % 256; }
  if (bytes.length > 12) {
    if (u(0) === 0xFF && u(1) === 0xD8 && u(2) === 0xFF) return { mime: 'image/jpeg', ext: 'jpg' };
    if (u(0) === 0x89 && u(1) === 0x50 && u(2) === 0x4E && u(3) === 0x47) return { mime: 'image/png', ext: 'png' };
    if (u(0) === 0x52 && u(1) === 0x49 && u(2) === 0x46 && u(3) === 0x46 &&
        u(8) === 0x57 && u(9) === 0x45 && u(10) === 0x42 && u(11) === 0x50) return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

function driveThumbUrl_(fileId) {
  return 'https://drive.google.com/thumbnail?id=' + fileId + '&sz=w1000';
}

function driveIdFromUrl_(url) {
  var m = /[?&]id=([\w-]+)/.exec(String(url || ''));
  return m && /drive\.google\.com/.test(url) ? m[1] : '';
}

/** Створює/оновлює запис бібліотеки (kindergarten + groupKey). */
function upsertGroupPhoto_(rows, kindergarten, groupName, photoUrl) {
  var key = groupKey_(groupName);
  var found = null;
  rows.forEach(function (r) { if (r.kindergarten === kindergarten && r.groupKey === key) found = r; });
  var now = iso_();
  if (found) {
    var old = found.photoUrl;
    found.photoUrl = photoUrl;
    found.updatedAt = now;
    writeRow_(SHEETS.GROUP_PHOTOS, found);
    return { key: key, previousUrl: old, created: false };
  }
  var obj = { id: newId_(), kindergarten: kindergarten, groupKey: key, photoUrl: photoUrl, updatedAt: now };
  appendRows_(SHEETS.GROUP_PHOTOS, [obj]);
  rows.push(obj);
  return { key: key, previousUrl: '', created: true };
}

function apiUploadGroupPhoto_(req) {
  var kg = str_(req.kindergarten, 40).trim();
  var groupName = cleanGroupName_(str_(req.groupName, AZART.LIMITS.maxGroupName));
  if (!kg || !groupName) fail_('BAD_REQUEST', 'Вкажіть садочок і групу');
  var b64 = String(req.data || '').replace(/^data:[^,]*,/, '');
  if (!b64 || b64.length > Math.ceil(AZART.LIMITS.maxUploadBytes * 4 / 3) + 16) fail_('TOO_LARGE', 'Файл завеликий');
  var bytes;
  try { bytes = Utilities.base64Decode(b64); } catch (e) { fail_('BAD_REQUEST', 'Некоректні дані зображення'); }
  if (bytes.length > AZART.LIMITS.maxUploadBytes) fail_('TOO_LARGE', 'Файл завеликий');
  var kind = imageKind_(bytes);
  if (!kind) fail_('BAD_REQUEST', 'Підтримуються лише зображення JPEG, PNG або WebP');

  return withLock_(function () {
    var folder = groupPhotosFolder_();
    var fileName = (kg + ' — ' + groupName + ' — ' + iso_().replace(/[:T]/g, '-').slice(0, 19) + '.' + kind.ext).replace(/[\\/:*?"<>|]/g, '_');
    var file = folder.createFile(Utilities.newBlob(bytes, kind.mime, fileName));
    try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { /* успадкує від папки */ }
    var url = driveThumbUrl_(file.getId());
    var res = upsertGroupPhoto_(readAll_(SHEETS.GROUP_PHOTOS), kg, groupName, url);
    var oldId = driveIdFromUrl_(res.previousUrl);
    if (oldId) { try { DriveApp.getFileById(oldId).setTrashed(true); } catch (e3) { /* ignore */ } }
    return { photoUrl: url, groupKey: res.key };
  });
}

/**
 * Переносить фото груп зі старого Wix (static.wixstatic.com) у Google Drive.
 * Викликається частинами; повертає, скільки ще залишилось.
 */
function apiMigrateWixPhotos_(req) {
  var limit = Math.max(1, Math.min(20, Math.floor(Number(req.limit)) || 5));
  var started = Date.now();
  return withLock_(function () {
    var rows = readAll_(SHEETS.GROUP_PHOTOS);
    // skip — скільки перших рядків пропустити (ті, що вже не вдалося перенести), щоб не зациклитись на них
    var skip = Math.max(0, Math.floor(Number(req.skip)) || 0);
    var pending = rows.filter(function (r) { return /^https:\/\/static\.wixstatic\.com\//.test(r.photoUrl); }).slice(skip);
    var done = 0, failed = [];
    var folder = null;
    for (var i = 0; i < pending.length && done + failed.length < limit; i++) {
      if (Date.now() - started > 240000) break;
      var r = pending[i];
      try {
        var resp = UrlFetchApp.fetch(r.photoUrl, { muteHttpExceptions: true, followRedirects: true });
        if (resp.getResponseCode() !== 200) throw new Error('HTTP ' + resp.getResponseCode());
        var bytes = resp.getContent();
        var kind = imageKind_(bytes);
        if (!kind) throw new Error('не зображення');
        folder = folder || groupPhotosFolder_();
        var name = (r.kindergarten + ' — ' + r.groupKey + '.' + kind.ext).replace(/[\\/:*?"<>|]/g, '_');
        var file = folder.createFile(Utilities.newBlob(bytes, kind.mime, name));
        try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { /* ignore */ }
        r.photoUrl = driveThumbUrl_(file.getId());
        r.updatedAt = iso_();
        writeRow_(SHEETS.GROUP_PHOTOS, r);
        done++;
      } catch (err) {
        failed.push({ group: r.groupKey, kindergarten: r.kindergarten, error: String(err.message || err).slice(0, 120) });
      }
    }
    var remaining = rows.filter(function (r) { return /^https:\/\/static\.wixstatic\.com\//.test(r.photoUrl); }).length;
    return { migrated: done, failed: failed, remaining: remaining };
  });
}

// ---------------------------------------------------------------
// Імпорт даних з Wix (ідемпотентний: повторний запуск оновлює, а не дублює)
// ---------------------------------------------------------------

function importId_(v) {
  var s = String(v || '').trim();
  return /^[\w-]{1,64}$/.test(s) ? s : '';
}

function importDate_(v, fallback) {
  var s = String(v || '').trim();
  return /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(s) ? s : fallback;
}

function apiImportData_(req) {
  var d = req.data;
  if (!d || typeof d !== 'object') fail_('BAD_REQUEST', 'Порожні дані імпорту');
  ['albums', 'orders', 'items', 'groupPhotos'].forEach(function (k) {
    if (d[k] !== undefined && (!Array.isArray(d[k]) || d[k].length > 2000)) fail_('BAD_REQUEST', 'Некоректний список: ' + k);
  });
  var L = AZART.LIMITS;

  return withLock_(function () {
    var stats = {
      albums: { added: 0, updated: 0 }, orders: { added: 0, updated: 0 },
      items: { added: 0, updated: 0 }, groupPhotos: { added: 0, updated: 0 }, prices: 0,
      warnings: []
    };
    var now = iso_();

    // --- бланки
    var existingAlbums = {};
    readAll_(SHEETS.ALBUMS).forEach(function (r) { existingAlbums[r.id] = r; });
    var addAlbums = [];
    (d.albums || []).forEach(function (a, idx) {
      var id = importId_(a && a.id);
      if (!id) { stats.warnings.push('Бланк №' + (idx + 1) + ': некоректний id — пропущено'); return; }
      var clean;
      try { clean = validateAlbum_(a); } catch (e) {
        stats.warnings.push('Бланк «' + str_(a && a.title, 40) + '»: ' + (e.message || e) + ' — пропущено');
        return;
      }
      if (existingAlbums[id]) {
        var row = existingAlbums[id];
        Object.keys(clean).forEach(function (k) { row[k] = clean[k]; });
        row.updatedAt = now;
        writeRow_(SHEETS.ALBUMS, row);
        stats.albums.updated++;
      } else {
        var obj = {};
        Object.keys(clean).forEach(function (k) { obj[k] = clean[k]; });
        obj.id = id; obj.createdAt = importDate_(a.createdAt, now); obj.updatedAt = now;
        addAlbums.push(obj);
        existingAlbums[id] = obj;
        stats.albums.added++;
      }
    });
    appendRows_(SHEETS.ALBUMS, addAlbums);

    // --- замовлення
    var existingOrders = {};
    readAll_(SHEETS.ORDERS).forEach(function (r) { existingOrders[r.id] = r; });
    var addOrders = [];
    (d.orders || []).forEach(function (o, idx) {
      o = o || {};
      var id = importId_(o.id);
      var albumId = importId_(o.albumId);
      if (!id || !albumId || !existingAlbums[albumId]) {
        stats.warnings.push('Замовлення №' + (idx + 1) + ': немає бланка або id — пропущено');
        return;
      }
      var obj = {
        id: id, albumId: albumId,
        clientName: str_(o.clientName, L.maxName).replace(/\s+/g, ' ').trim(),
        phone: str_(o.phone, L.maxPhone).trim(),
        comment: str_(o.comment, L.maxComment).trim(),
        status: AZART.STATUSES.indexOf(o.status) >= 0 ? o.status : AZART.STATUSES[0],
        groupFolderId: /^[\w-]*$/.test(String(o.groupFolderId || '')) ? str_(o.groupFolderId, L.maxFolderId) : '',
        groupName: cleanGroupName_(str_(o.groupName, L.maxGroupName)),
        createdAt: importDate_(o.createdAt, now),
        totalPrice: Math.max(0, Number(o.totalPrice) || 0),
        totalPhotos: Math.max(0, Math.floor(Number(o.totalPhotos)) || 0),
        isFullSession: !!o.isFullSession
      };
      if (existingOrders[id]) {
        var row = existingOrders[id];
        obj.secret = row.secret || newSecret_();
        obj.__row = row.__row;
        writeRow_(SHEETS.ORDERS, obj);
        stats.orders.updated++;
      } else {
        obj.secret = newSecret_();
        addOrders.push(obj);
        existingOrders[id] = obj;
        stats.orders.added++;
      }
    });
    appendRows_(SHEETS.ORDERS, addOrders);

    // --- позиції
    var existingItems = {};
    readAll_(SHEETS.ITEMS).forEach(function (r) { existingItems[r.id] = r; });
    var addItems = [];
    (d.items || []).forEach(function (it, idx) {
      it = it || {};
      var orderId = importId_(it.orderId);
      if (!orderId || !existingOrders[orderId]) {
        stats.warnings.push('Позиція №' + (idx + 1) + ': немає замовлення — пропущено');
        return;
      }
      var id = importId_(it.id) || newId_();
      var type = AZART.TYPES.indexOf(it.photoType) >= 0 ? it.photoType : '';
      var format = AZART.FORMATS.indexOf(it.photoFormat) >= 0 ? it.photoFormat : '';
      var obj = {
        id: id, orderId: orderId,
        photoNumber: str_(it.photoNumber, L.maxPhotoName).trim(),
        photoType: type, photoSize: normSize_(it.photoSize), photoFormat: format,
        position: Math.floor(Number(it.position)) || 0,
        count: Math.max(1, Math.floor(Number(it.count)) || 1),
        price: Math.max(0, Number(it.price) || 0)
      };
      if (existingItems[id] && existingItems[id].__row) {
        obj.__row = existingItems[id].__row;
        if (!obj.position) obj.position = existingItems[id].position;
        writeRow_(SHEETS.ITEMS, obj);
        stats.items.updated++;
      } else if (existingItems[id]) {
        stats.warnings.push('Позиція №' + (idx + 1) + ': дубль id у цьому пакеті — пропущено');
      } else {
        addItems.push(obj);
        existingItems[id] = obj;
        stats.items.added++;
      }
    });
    appendRows_(SHEETS.ITEMS, addItems);

    // --- фото груп
    var libRows = readAll_(SHEETS.GROUP_PHOTOS);
    (d.groupPhotos || []).forEach(function (g, idx) {
      g = g || {};
      var kg = str_(g.kindergarten, 40).trim();
      var name = cleanGroupName_(str_(g.groupName, L.maxGroupName));
      var url = String(g.photoUrl || '').trim();
      if (!kg || !name || !/^https:\/\/[^\s]{5,480}$/.test(url)) {
        stats.warnings.push('Фото групи №' + (idx + 1) + ': некоректні дані — пропущено');
        return;
      }
      var res = upsertGroupPhoto_(libRows, kg, name, url);
      if (res.created) stats.groupPhotos.added++; else stats.groupPhotos.updated++;
    });

    // --- ціни
    if (d.prices && typeof d.prices === 'object') {
      var saved = savePrices_(d.prices);
      stats.prices = Object.keys(saved).length;
    }
    return stats;
  });
}

// ---------------------------------------------------------------
// Безпека: вийти на всіх пристроях (адміністратор)
// ---------------------------------------------------------------

/**
 * Новий секрет входів адміністратора: усі видані раніше входи (на інших комп'ютерах і телефонах)
 * перестають діяти. Поточний пристрій отримує новий вхід, щоб не викинуло посеред роботи.
 */
function apiAdminLogoutAll_() {
  setProp_(PROPS.TOKEN_SECRET, Utilities.getUuid() + Utilities.getUuid());
  logEvent_('info', 'auth', 'Адміністратор вийшов на всіх пристроях', 'Усі попередні входи в адмінку більше не діють.', '');
  return makeToken_();
}

// ---------------------------------------------------------------
// Журнал подій (збої оплати, пошти, Telegram, фонових запусків)
// ---------------------------------------------------------------

/** { limit, level } → { events: [{ id, at, level, kind, title, details, ref }] } — новіші першими. */
function apiAdminEvents_(req) {
  try { withLock_(flushEvents_); } catch (e) { /* таблиця зайнята — покажемо те, що є */ }
  var limit = Math.min(Math.max(Number(req.limit) || 300, 1), 1000);
  var level = String(req.level || '');
  var list = readAll_(SHEETS.EVENTS).filter(function (e) { return !level || e.level === level; });
  list.sort(function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : 0; });
  return {
    events: list.slice(0, limit).map(function (e) {
      return { id: e.id, at: e.at, level: e.level, kind: e.kind, title: e.title, details: e.details, ref: e.ref };
    })
  };
}

// ---------------------------------------------------------------
// Видача: «Отримано готівку» і «Видано»
// ---------------------------------------------------------------

/**
 * { id, cash: true|false, issued: true|false } — відмітки під час видачі фото.
 * cash: true — записує, скільки саме отримано (або повернуто — від'ємна сума), за станом на цю мить.
 */
function apiAdminOrderMark_(req) {
  var id = String(req.id || '');
  return withLock_(function () {
    var o = findOrderRow_(id);
    var archived = false;
    if (!o) {
      // бланк в архіві — відмітка йде туди
      var done = null;
      archiveUpdateOrder_(id, function (x) { applyMark_(x, req); done = x; return true; });
      if (!done) fail_('NOT_FOUND', 'Замовлення не знайдено');
      o = done; archived = true;
    } else {
      applyMark_(o, req);
      writeRow_(SHEETS.ORDERS, o);
    }
    var s = withPaid_({ id: o.id }, o);
    s.archived = archived;
    return { order: s };
  });
}

function applyMark_(o, req) {
  if (typeof req.cash === 'boolean') {
    if (req.cash) {
      if (!o.cashAt) { o.cashAmount = settleOf_(o); o.cashAt = iso_(); }
    } else { o.cashAt = ''; o.cashAmount = 0; }
  }
  if (typeof req.issued === 'boolean') o.issuedAt = req.issued ? (o.issuedAt || iso_()) : '';
}

// ---------------------------------------------------------------
// Нагадати тим, хто ще не замовив (одна кнопка для групи)
// ---------------------------------------------------------------

/** { albumId, groupName, dryRun } → { count, sent } — батьки групи з акаунтом, які ще не замовили. */
function apiAdminRemindGroup_(req) {
  var album = findAlbum_(req.albumId);
  if (!album) fail_('NOT_FOUND', 'Бланк не знайдено');
  var gname = cleanGroupName_(str_(req.groupName, AZART.LIMITS.maxGroupName));
  var n = groupNo_(gname);
  var ordered = orderedIn_(album.id, readAll_(SHEETS.ORDERS));
  var to = allUsers_().filter(function (u) {
    if (u.status === 'blocked') return false;
    var kids = userKids_(u).filter(function (k) { return k.kindergarten === album.kindergarten && (!n || String(k.groupName) === String(n)); });
    return kids.length && !kids.every(function (k) { return ordered(u, Number(k.groupName) || 0); });
  });
  if (req.dryRun) return { count: to.length };
  if (!rateLimit_('remind:' + album.id + ':' + n, 3, 3600)) fail_('TOO_MANY', 'Нагадування цій групі вже надсилали щойно. Спробуйте пізніше.');
  var d = groupDeadline_(album, gname);
  var body = '«' + album.title + '»' + (d ? ' — замовлення приймаються до ' + dateUk_(d) + '.' : '.') + ' Оберіть фото, поки триває прийом.';
  var sent = notifyUsers_(to, {
    type: 'deadline', title: 'Нагадування: оберіть фото', body: body,
    link: 'orders.html', key: 'rem:' + album.id + ':' + n + ':' + todayKyiv_()
  }, { force: true, inline: to.length <= NOTIFY.INLINE_MAX });
  return { count: to.length, sent: sent };
}

// ---------------------------------------------------------------
// Звіти в адмінці: за період, автоматично — з налаштованою частотою
// ---------------------------------------------------------------

var REPORT_ = { EVERY: ['off', 'daily', 'weekly', 'monthly'], DAYS: ['1', '7', '30'], KEEP: 60 };

/** Звіт за період [from, to] (YYYY-MM-DD, включно, за Києвом). */
function buildReport_(from, to) {
  var fromIso = kyivStartIso_(from), toIso = kyivStartIso_(addDaysYmd_(to, 1));
  var inRange = function (iso) { return !!iso && iso >= fromIso && iso < toIso; };
  var albums = {};
  loadAlbums_().forEach(function (a) { albums[a.id] = a; });
  var r = {
    from: from, to: to,
    orders: { count: 0, sum: 0, edited: 0 }, card: { count: 0, sum: 0 }, cash: { count: 0, sum: 0, refunds: 0 },
    issued: 0, users: 0, byAlbum: [], events: { error: 0, warn: 0, list: [] }
  };
  var by = {};
  readAll_(SHEETS.ORDERS).forEach(function (o) {
    if (inRange(o.createdAt)) {
      r.orders.count++; r.orders.sum += Number(o.totalPrice) || 0;
      var a = albums[o.albumId];
      var k = o.albumId;
      if (!by[k]) by[k] = { title: a ? a.title : '—', kindergarten: a ? a.kindergarten : '', count: 0, sum: 0 };
      by[k].count++; by[k].sum += Number(o.totalPrice) || 0;
    }
    if (inRange(o.editedAt)) r.orders.edited++;
    (Array.isArray(o.payAttempts) ? o.payAttempts : []).forEach(function (t) {
      if (t && t.done && inRange(t.paidAt)) { r.card.count++; r.card.sum += Number(t.amount) || 0; }
    });
    if (!(Array.isArray(o.payAttempts) && o.payAttempts.length) && o.payStatus === 'paid' && inRange(o.paidAt)) { r.card.count++; r.card.sum += paidSum_(o); }
    if (inRange(o.cashAt)) {
      var c = Number(o.cashAmount) || 0;
      if (c >= 0) { r.cash.count++; r.cash.sum += c; } else r.cash.refunds += -c;
    }
    if (inRange(o.issuedAt)) r.issued++;
  });
  allUsers_().forEach(function (u) { if (inRange(u.createdAt)) r.users++; });
  readAll_(SHEETS.EVENTS).forEach(function (e) {
    if (!inRange(e.at) || e.kind === 'alert') return;
    if (e.level === 'error') r.events.error++; else if (e.level === 'warn') r.events.warn++;
    if (e.level !== 'info') r.events.list.push({ at: e.at, level: e.level, kind: e.kind, title: e.title, ref: e.ref });
  });
  r.events.list.sort(function (a, b) { return a.at < b.at ? 1 : -1; });
  r.events.list = r.events.list.slice(0, 50);
  r.byAlbum = Object.keys(by).map(function (k) { by[k].sum = money2_(by[k].sum); return by[k]; }).sort(function (a, b) { return b.sum - a.sum; });
  r.orders.sum = money2_(r.orders.sum); r.card.sum = money2_(r.card.sum); r.cash.sum = money2_(r.cash.sum); r.cash.refunds = money2_(r.cash.refunds);
  return r;
}

/** Початок дня за Києвом як ISO UTC (для порівняння з мітками часу в таблиці). */
function kyivStartIso_(ymd) {
  var noon = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10), 12));
  var off = Utilities.formatDate(noon, AZART.TZ, 'Z');                 // +0200 / +0300
  var sign = off.charAt(0) === '-' ? -1 : 1;
  var mins = sign * (Number(off.slice(1, 3)) * 60 + Number(off.slice(3, 5)));
  return iso_(new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) - mins * 60000));
}

function reportSettings_() {
  var st = getSettings_();
  return {
    every: REPORT_.EVERY.indexOf(st.reportEvery) >= 0 ? st.reportEvery : 'weekly',
    days: REPORT_.DAYS.indexOf(String(st.reportDays)) >= 0 ? String(st.reportDays) : '7'
  };
}

/** Непереглянуті звіти — для позначки на кнопці «Звіти». */
function reportsUnseen_() {
  try { return readAll_(SHEETS.REPORTS).filter(function (r) { return !r.seenAt; }).length; } catch (e) { return 0; }
}

/** Щоденний запуск: якщо настав час — новий звіт за налаштований період. */
function reportsDue_() {
  var cfg = reportSettings_();
  if (cfg.every === 'off') return 'вимкнено';
  var today = todayKyiv_();
  var dow = Number(Utilities.formatDate(new Date(), AZART.TZ, 'u'));   // 1 — понеділок
  if (cfg.every === 'weekly' && dow !== 1) return '';
  if (cfg.every === 'monthly' && today.slice(8, 10) !== '01') return '';
  var rows = readAll_(SHEETS.REPORTS);
  if (rows.some(function (r) { return String(r.at).slice(0, 10) === iso_().slice(0, 10) && r.data && r.data.auto; })) return '';
  var to = addDaysYmd_(today, -1);
  var from = addDaysYmd_(to, -(Number(cfg.days) - 1));
  var data = buildReport_(from, to);
  data.auto = true;
  withLock_(function () {
    appendRows_(SHEETS.REPORTS, [{ id: newId_(), at: iso_(), from: from, to: to, data: data, seenAt: '' }]);
    // старі звіти прибираємо
    var all = readAll_(SHEETS.REPORTS);
    if (all.length > REPORT_.KEEP) {
      var keep = {};
      all.sort(function (a, b) { return a.at < b.at ? 1 : -1; }).slice(0, REPORT_.KEEP).forEach(function (r) { keep[r.id] = true; });
      deleteWhere_(SHEETS.REPORTS, function (r) { return !keep[r.id]; });
    }
  });
  return 'звіт за ' + from + '…' + to;
}

/** Звіти: { } → { settings, reports: [...] }; { from, to } → { report } за довільний період; позначає переглянутими. */
function apiAdminReports_(req) {
  if (req.from || req.to) {
    var from = String(req.from || ''), to = String(req.to || '');
    if (!validYmd_(from) || !validYmd_(to) || from > to) fail_('BAD_REQUEST', 'Некоректний період');
    if (daysBetween_(from, to) > 400) fail_('BAD_REQUEST', 'Період до 400 днів');
    return { report: buildReport_(from, to) };
  }
  var rows = readAll_(SHEETS.REPORTS).sort(function (a, b) { return a.at < b.at ? 1 : -1; });
  var unseen = rows.filter(function (r) { return !r.seenAt; });
  if (unseen.length) {
    withLock_(function () {
      var now = iso_();
      updateColumn_(SHEETS.REPORTS, 'seenAt', function (r) { return r.seenAt ? undefined : now; });
    });
  }
  return {
    settings: reportSettings_(),
    reports: rows.slice(0, 30).map(function (r) { return { id: r.id, at: r.at, from: r.from, to: r.to, data: r.data, unseen: !r.seenAt }; })
  };
}

/** { every, days } — як часто й за який період готувати звіти. */
function apiAdminSetReports_(req) {
  var every = String(req.every || ''), days = String(req.days || '');
  if (REPORT_.EVERY.indexOf(every) < 0 || REPORT_.DAYS.indexOf(days) < 0) fail_('BAD_REQUEST', 'Некоректні налаштування звітів');
  withLock_(function () { putSetting_('reportEvery', every); putSetting_('reportDays', days); });
  return { settings: reportSettings_() };
}
