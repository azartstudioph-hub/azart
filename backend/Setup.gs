/**
 * Setup.gs — одноразове налаштування та службові функції.
 * Запускаються вручну з редактора Apps Script (меню «Виконати»).
 */

/**
 * ЗАПУСТІТЬ ОДИН РАЗ після вставлення коду.
 * Створює аркуші в таблиці, ціни за замовчуванням, секрет для токенів
 * і папку Google Drive для фото груп. Безпечно запускати повторно.
 */
function setup() {
  var log = [];

  // 1. Таблиця
  var id = prop_(PROPS.SHEET_ID);
  var ss = null;
  if (id) {
    ss = SpreadsheetApp.openById(id);
    log.push('Таблиця: ' + ss.getName());
  } else {
    try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { ss = null; }
    if (!ss) {
      ss = SpreadsheetApp.create('AZART — база даних');
      log.push('Створено нову таблицю: ' + ss.getUrl());
    } else {
      log.push('Використовується таблиця, до якої прив\'язано скрипт: ' + ss.getName());
    }
    setProp_(PROPS.SHEET_ID, ss.getId());
  }
  DB_.ss = ss;
  DB_.headers = {};

  // 2. Аркуші
  Object.keys(SHEETS).forEach(function (k) { headers_(sheet_(SHEETS[k]), SHEETS[k]); });
  // Прибрати порожній аркуш за замовчуванням ("Аркуш1" / "Sheet1")
  ss.getSheets().forEach(function (sh) {
    var n = sh.getName();
    var known = Object.keys(SHEETS).some(function (k) { return SHEETS[k] === n; });
    if (!known && sh.getLastRow() === 0 && sh.getLastColumn() === 0 && ss.getSheets().length > 1) {
      ss.deleteSheet(sh);
    }
  });
  log.push('Аркуші: ' + Object.keys(SHEETS).map(function (k) { return SHEETS[k]; }).join(', '));
  // зайві порожні колонки й рядки рахуються в ліміт клітинок файлу — прибираємо
  var freed = compactSheets_(ss);
  var usage = dbUsage_(true);
  log.push('Заповненість таблиці: ' + usage.percent + '%' + (freed ? ' (звільнено клітинок: ' + freed + ')' : ''));

  // 3. Ціни за замовчуванням (лише якщо порожньо)
  if (!readAll_(SHEETS.PRICES).length) {
    appendRows_(SHEETS.PRICES, Object.keys(PRICE_DEFAULTS).map(function (k) { return { key: k, value: PRICE_DEFAULTS[k] }; }));
    log.push('Записано ціни за замовчуванням (змініть їх на сайті: Адмін → Налаштування цін).');
  }
  if (!readAll_(SHEETS.SETTINGS).length) {
    appendRows_(SHEETS.SETTINGS, Object.keys(SETTINGS_DEFAULTS).map(function (k) { return { key: k, value: SETTINGS_DEFAULTS[k] }; }));
  }

  // 4. Секрет токенів
  tokenKey_();

  // 5. Вхід адміністратора через Google
  if (!prop_(PROPS.GOOGLE_CLIENT_ID)) log.push('УВАГА: не задано GOOGLE_CLIENT_ID (Параметри проєкту → Властивості скрипта), вхід адміністратора не працюватиме.');
  var admins = adminEmails_();
  log.push(admins.length ? 'Адміністратори: ' + admins.join(', ')
    : 'УВАГА: не вдалося визначити адміністратора. Додайте властивість ADMIN_EMAILS з вашою адресою Gmail.');

  // 6. Папка для фото груп
  var folder = groupPhotosFolder_();
  log.push('Папка для фото груп: ' + folder.getUrl());

  // 7. Щоденні сповіщення (нагадування про кінець прийому замовлень) і звірка оплат карткою
  log.push(installDailyTrigger_());
  log.push(installPayTrigger_());

  log.push('Готово. Тепер: Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone.');
  log.forEach(function (l) { console.log(l); });
  return log.join('\n');
}

/** Перевірка стану (запускайте після змін, дивіться журнал виконання). */
function selfTest() {
  var out = [];
  function check(name, fn) {
    try { var r = fn(); out.push('OK   ' + name + (r ? ': ' + r : '')); } catch (e) { out.push('FAIL ' + name + ': ' + (e.message || e)); }
  }
  check('Таблиця', function () { return ss_().getName(); });
  Object.keys(SHEETS).forEach(function (k) {
    check('Аркуш ' + SHEETS[k], function () { return readAll_(SHEETS[k]).length + ' рядків'; });
  });
  check('Заповненість таблиці', function () {
    var u = dbUsage_(true);
    if (u.warn === 'full') throw new Error(u.percent + '% — перенесіть старі бланки в архів');
    return u.percent + '%, замовлень ' + u.orders + (u.archives ? ', файлів архіву: ' + u.archives : '');
  });
  check('GOOGLE_CLIENT_ID', function () { if (!prop_(PROPS.GOOGLE_CLIENT_ID)) throw new Error('не задано'); return 'задано'; });
  check('Адміністратори', function () { var a = adminEmails_(); if (!a.length) throw new Error('не визначено: задайте ADMIN_EMAILS'); return a.join(', '); });
  check('Папка фото груп', function () { return groupPhotosFolder_().getName(); });
  check('Ціни', function () { return Object.keys(getPrices_()).length + ' ключів'; });
  check('Ключі акаунтів батьків', function () { secretProp_(PROPS.USER_SECRET); secretProp_(PROPS.USER_TOKEN_SECRET); return 'є (не видаляйте їх)'; });
  // Заодно просить дозвіл «Надсилати листи від вашого імені» — потрібен для кодів відновлення пароля
  check('Листи (відновлення пароля)', function () { return 'сьогодні можна ще ' + MailApp.getRemainingDailyQuota(); });
  check('Щоденні сповіщення', function () {
    var on = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'dailyNotifications'; });
    if (!on) throw new Error('тригер не встановлено — запустіть setup');
    return 'увімкнено';
  });
  check('Звірка оплат карткою', function () {
    var on = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'payReconcile'; });
    if (!on) throw new Error('тригер не встановлено — запустіть setup (або відкрийте адмінку)');
    return 'кожні 30 хвилин';
  });
  check('Адреса для повідомлень LiqPay', function () {
    var u = liqpayServerUrl_();
    if (!u) throw new Error('не визначено: відкрийте адмінку на сайті або задайте LIQPAY_SERVER_URL');
    return u;
  });
  check('Push від браузера', function () { vapidKeys_(); return 'ключі є'; });
  check('Telegram-бот', function () {
    if (!prop_(PROPS.TELEGRAM_BOT_TOKEN)) return 'не підключено (необов\'язково, див. docs/SETUP.md)';
    setProp_(PROPS.TELEGRAM_BOT_NAME, '');
    return '@' + tgBotName_();
  });
  out.forEach(function (l) { console.log(l); });
  return out.join('\n');
}

/** Ставить щоденний запуск dailyNotifications (≈ 9:00 за Києвом); старий прибирає, щоб не дублювався. */
function installDailyTrigger_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'dailyNotifications') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyNotifications').timeBased().everyDays(1).atHour(9).inTimezone(AZART.TZ).create();
  return 'Щоденні сповіщення: увімкнено (≈ 9:00)';
}

/** Звірка оплат карткою кожні 30 хвилин (payReconcile, Pay.gs); старий тригер прибирає. */
function installPayTrigger_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'payReconcile') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('payReconcile').timeBased().everyMinutes(30).create();
  return 'Звірка оплат карткою: увімкнено (кожні 30 хвилин)';
}

/** Ставить відсутні фонові запуски (викликається з адмінки й щоденного запуску). Повертає, що додано. */
function ensureTriggers_() {
  var have = {};
  ScriptApp.getProjectTriggers().forEach(function (t) { have[t.getHandlerFunction()] = true; });
  var made = [];
  if (!have.dailyNotifications) made.push(installDailyTrigger_());
  if (!have.payReconcile) made.push(installPayTrigger_());
  return made;
}

/** Видалити «осиротілі» позиції (без замовлення) — обслуговування. */
function cleanOrphans() {
  return withLock_(function () {
    var ids = {};
    readAll_(SHEETS.ORDERS).forEach(function (o) { ids[o.id] = true; });
    var n = deleteWhere_(SHEETS.ITEMS, function (i) { return !ids[i.orderId]; });
    console.log('Видалено позицій без замовлення: ' + n);
    return n;
  });
}
