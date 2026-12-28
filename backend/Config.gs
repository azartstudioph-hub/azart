/**
 * AZART — бекенд на Google Apps Script
 * ---------------------------------------------------------------
 * Config.gs — константи, обмеження, доступ до налаштувань скрипту.
 *
 * Усі файли .gs у проєкті Apps Script ділять одну глобальну область,
 * тому функції, які не є публічним входом (doGet/doPost/setup...),
 * мають назви із підкресленням у кінці.
 */

var AZART = {
  // Версія сервера — дата РРРР.ММ.ДД. Та сама дата стоїть у assets/js/version.js: якщо сайт новіший,
  // адмінка нагадає оновити файли Apps Script (Розгорнути → Нова версія).
  VERSION: '2026.12.28.4',
  TZ: 'Europe/Kiev',
  // Адреса сайту — для кнопок у Telegram і посилань у листах (можна змінити властивістю SITE_URL)
  SITE_URL: 'https://azartstudioph-hub.github.io/azart/',

  // Доменні довідники (мають збігатися з assets/js/config.js)
  TYPES: ['Репортаж', 'На фоні', 'Портрет'],
  SIZES: ['10x15', '15x21', '20x30', '30x45'],
  FORMATS: ['Друковані', 'Електронні', 'Друковані + електронні'],
  STATUSES: ['Нове', 'В роботі', 'Готово'],
  KINDERGARTENS_DEFAULT: ['Сад 1', 'Сад 7'],
  // Кількість груп у садочку (номер групи в акаунті — 1…N; має збігатися з assets/js/config.js)
  KINDERGARTEN_GROUPS: { 'Сад 1': 13, 'Сад 7': 16 },
  KINDERGARTEN_GROUPS_OTHER: 20,

  FORMAT_PRINT: 'Друковані',
  FORMAT_DIGITAL: 'Електронні',
  FORMAT_BOTH: 'Друковані + електронні',
  TYPE_PORTRAIT: 'Портрет',

  // Обмеження вхідних даних
  LIMITS: {
    maxItems: 300,        // позицій у одному замовленні
    maxCount: 10,         // примірників одного фото
    maxName: 120,
    maxPhone: 30,
    maxComment: 1000,
    maxPhotoName: 120,
    maxTitle: 80,
    maxGroupName: 80,
    maxFolderId: 100,
    maxRanges: 100,
    maxGroupDeadlines: 60,
    maxBodyBytes: 600000, // тіло запиту (крім uploadGroupPhoto)
    maxUploadBytes: 3000000
  },

  TOKEN_TTL_SEC: 90 * 24 * 60 * 60,   // вхід адміністратора діє 90 днів від останнього заходу ...
  TOKEN_RENEW_SEC: 24 * 60 * 60,      // ... і подовжується, якщо він старший за добу і ним користуються
  // Акаунти батьків: вхід «один раз і назавжди» — понад рік, подовжується щодня, коли людина заходить
  USER_TOKEN_TTL_SEC: 400 * 24 * 60 * 60,
  USER_TOKEN_RENEW_SEC: 24 * 60 * 60,
  USER_PASS_MIN: 8,
  USER_PASS_ITER: 600,               // повторів HMAC для відбитка пароля (уповільнює підбір)
  USER_LOGIN_MAX_FAILS: 10,          // невдалих спроб для одного телефону/пошти ...
  USER_LOGIN_WINDOW_SEC: 15 * 60,    // ... за 15 хвилин => пауза
  USER_RESET_TTL_SEC: 30 * 60,       // код відновлення пароля діє 30 хвилин
  LOGIN_MAX_FAILS: 10,          // невдалих спроб ...
  LOGIN_WINDOW_SEC: 10 * 60,    // ... за такий проміжок => блокування
  IDEMPOTENCY_TTL_SEC: 6 * 60 * 60,
  LOCK_WAIT_MS: 25000
};

/** Назви аркушів таблиці. */
var SHEETS = {
  ALBUMS: 'Albums',
  ORDERS: 'Orders',
  ITEMS: 'OrderItems',
  PRICES: 'Prices',
  SETTINGS: 'Settings',
  GROUP_PHOTOS: 'GroupPhotos',
  USERS: 'Users',
  NOTIFS: 'Notifications',
  PUSH: 'PushSubs',
  BROADCASTS: 'Broadcasts',
  DELIVERIES: 'Deliveries',
  EVENTS: 'Events',
  REPORTS: 'Reports',
  TRASH: 'Trash'
};

/**
 * Схеми аркушів: [назва колонки, тип].
 * Типи: s - текст, n - число, b - TRUE/FALSE, j - JSON-рядок.
 * Читання йде за назвами колонок із першого рядка, тому
 * порядок колонок в таблиці можна змінювати, а власні колонки — додавати.
 */
var SCHEMAS = {};
SCHEMAS[SHEETS.ALBUMS] = [
  ['id', 's'], ['title', 's'], ['kindergarten', 's'], ['deadline', 's'],
  ['driveFolderId', 's'], ['types', 'j'], ['sizes', 'j'], ['formats', 'j'],
  ['typeRanges', 'j'], ['createdAt', 's'], ['updatedAt', 's'],
  ['discountEnabled', 'b'], ['archivedAt', 's'],  // archivedAt — заповнюється лише в файлі архіву
  // окремі кінцеві дати для груп: [{ group: 'Група 5', deadline: 'YYYY-MM-DD' }]; решта груп — deadline бланка
  ['groupDeadlines', 'j'],
  // чернетка: батьки бланка ще не бачать (адміністратор публікує пізніше)
  ['draft', 'b']
];
SCHEMAS[SHEETS.ORDERS] = [
  ['id', 's'], ['secret', 's'], ['albumId', 's'],
  ['clientName', 's'], ['phone', 's'], ['comment', 's'], ['status', 's'],
  ['groupFolderId', 's'], ['groupName', 's'], ['createdAt', 's'],
  ['totalPrice', 'n'], ['totalPhotos', 'n'], ['isFullSession', 'b'],
  // оплата: payMethod — 'card' | 'cash' | '' (не обрано); payStatus — 'paid' | 'refunded' | ''
  ['payMethod', 's'], ['payStatus', 's'], ['paidAt', 's'], ['payRef', 's'], ['payId', 's'], ['payAmount', 'n'],
  // акаунт, з якого зроблено замовлення ('' — без входу)
  ['userId', 's'],
  // зміни замовлення клієнтом (поки бланк відкритий): payAmount — скільки всього оплачено карткою;
  // payPending — сума розпочатої оплати карткою (перша оплата або доплата);
  // dueMethod — як клієнт доплатить різницю: 'cash' — готівкою при отриманні; editedAt — коли востаннє змінено
  ['payPending', 'n'], ['dueMethod', 's'], ['editedAt', 's'],
  // requestId — ідентифікатор спроби оформлення з браузера: повтор (після перезавантаження сторінки
  // чи обриву зв'язку) повертає вже створене замовлення замість другого
  ['requestId', 's'],
  // усі спроби оплати карткою: [{ ref, amount, at, done, payId, dead, refunded }] — зараховується будь-яка,
  // навіть якщо клієнт відкрив оплату двічі й заплатив у першій вкладці
  ['payAttempts', 'j'],
  // ціни на момент оформлення: зміна замовлення рахується за ними, а не за новими цінами
  ['priceSnap', 'j'],
  // видача (відмічає фотограф): cashAt / cashAmount — остання відмітка й уся готівка разом (від'ємна сума —
  // повернуто різницю); issuedAt — фото видано (після цього клієнт замовлення вже не змінює)
  ['cashAt', 's'], ['cashAmount', 'n'], ['issuedAt', 's'],
  // кожна відмітка про готівку окремо: [{ at, amount }] — замовлення могли змінити після оплати й доплатити
  ['cashLog', 'j']
];
SCHEMAS[SHEETS.ITEMS] = [
  ['id', 's'], ['orderId', 's'],
  ['photoNumber', 's'], ['photoType', 's'], ['photoSize', 's'], ['photoFormat', 's'],
  ['position', 'n'], ['count', 'n'], ['price', 'n']
];
SCHEMAS[SHEETS.PRICES] = [['key', 's'], ['value', 'n']];
SCHEMAS[SHEETS.SETTINGS] = [['key', 's'], ['value', 's']];
// Акаунти батьків. passHash — лише відбиток пароля (сам пароль ніде не зберігається);
// sv — версія входів: збільшується при зміні пароля чи «Вийти на всіх пристроях».
// emailVerified — пошту підтверджено (вхід Google або код із листа).
SCHEMAS[SHEETS.USERS] = [
  ['id', 's'], ['name', 's'], ['phone', 's'], ['email', 's'], ['kindergarten', 's'], ['groupName', 's'],
  ['createdAt', 's'], ['lastLogin', 's'], ['status', 's'], ['googleId', 's'], ['emailVerified', 'b'], ['sv', 'n'],
  ['passHash', 's'], ['resetHash', 's'], ['resetExp', 'n'], ['resetTries', 'n'],
  // сповіщення: чат Telegram, одноразовий код прив'язки, листи ('off' — вимкнено)
  ['tgChatId', 's'], ['tgName', 's'], ['tgCode', 's'], ['tgCodeExp', 'n'], ['emailNotify', 's'],
  // вимкнені типи сповіщень (через кому); приховати свої замовлення від інших батьків
  ['notifyOff', 's'], ['hideOrders', 'b'],
  // ще діти в інших групах чи садочках: [{ kindergarten, groupName }] (перша дитина — kindergarten/groupName вище)
  ['children', 'j']
];
// Власні повідомлення адміністратора (історія розсилок); audience — кому: { kind, kindergarten, group, userId, name }
SCHEMAS[SHEETS.BROADCASTS] = [
  ['id', 's'], ['title', 's'], ['body', 's'], ['link', 's'], ['audience', 'j'], ['createdAt', 's'], ['total', 'n']
];
// Сповіщення на сайті: рядок на кожного отримувача. key — щоб не надіслати те саме двічі; sent — доставку по каналах виконано.
SCHEMAS[SHEETS.NOTIFS] = [
  ['id', 's'], ['userId', 's'], ['type', 's'], ['title', 's'], ['body', 's'], ['link', 's'],
  ['key', 's'], ['createdAt', 's'], ['readAt', 's'], ['sent', 's']
];
// Підписки на push від браузера (по одній на пристрій)
SCHEMAS[SHEETS.PUSH] = [
  ['id', 's'], ['userId', 's'], ['endpoint', 's'], ['p256dh', 's'], ['auth', 's'], ['createdAt', 's'], ['ua', 's']
];
// Видача електронних фото (Photos.gs): рядок на кожне замовлення. token — секрет особистого посилання;
// status — 'sent' (діє) або 'revoked' (відкликано); opens — скільки разів відкривали сторінку.
SCHEMAS[SHEETS.DELIVERIES] = [
  ['id', 's'], ['token', 's'], ['albumId', 's'], ['orderId', 's'], ['userId', 's'], ['clientName', 's'],
  ['groupName', 's'], ['folderId', 's'], ['folderName', 's'], ['count', 'n'], ['createdAt', 's'],
  ['sentAt', 's'], ['notified', 'n'], ['openedAt', 's'], ['opens', 'n'], ['status', 's']
];
// Журнал подій для адміністратора: збої (оплата, пошта, Telegram, фонові запуски) і важливі події.
// level — 'error' | 'warn' | 'info'; kind — звідки (pay, mail, tg, push, daily, api, db); ref — замовлення тощо.
SCHEMAS[SHEETS.EVENTS] = [
  ['id', 's'], ['at', 's'], ['level', 's'], ['kind', 's'], ['title', 's'], ['details', 's'], ['ref', 's']
];
// Звіти для адміністратора (сторінка адмінки): за період; seenAt — коли переглянуто
SCHEMAS[SHEETS.REPORTS] = [
  ['id', 's'], ['at', 's'], ['from', 's'], ['to', 's'], ['data', 'j'], ['seenAt', 's']
];
// Нещодавно видалене (свято з усіма замовленнями або одне замовлення): зберігається TRASH_.KEEP_HOURS годин,
// відновлюється кнопкою в адмінці (Archive.gs). batch — одне видалення; рядки кожного аркуша лежать у rows
// порціями (JSON), info — назва, садочок, скільки замовлень (лише в першій порції).
SCHEMAS[SHEETS.TRASH] = [
  ['id', 's'], ['batch', 's'], ['at', 's'], ['kind', 's'], ['ref', 's'], ['info', 'j'],
  ['sheet', 's'], ['count', 'n'], ['rows', 'j']
];
SCHEMAS[SHEETS.GROUP_PHOTOS] = [
  ['id', 's'], ['kindergarten', 's'], ['groupKey', 's'],
  ['photoUrl', 's'], ['updatedAt', 's']
];

/** Усі ключі цін, що їх знає система, та значення за замовчуванням. */
var PRICE_DEFAULTS = {
  background10X15Print: 60, background15X21Print: 90, background20X30Print: 150, background30X45Print: 200,
  reportage10X15Print: 40, reportage15X21Print: 60, reportage20X30Print: 100, reportage30X45Print: 150,
  portret10X15Print: 60, portret15X21Print: 80, portret20X30Print: 120, portret30X45Print: 150,
  backgroundDigital: 60, reportageDigital: 40, portretDigital: 60,
  printAndDigitalExtra: 10,
  discountThreshold: 600,
  discountPriceThreshold: 1000, discountPercent: 10,
  discountPriceThreshold2: 1500, discountPercent2: 15,
  discountPriceThreshold3: 2000, discountPercent3: 20,
  portretSessionPrice: 1000
};

/** Налаштування (аркуш Settings) та значення за замовчуванням. */
var SETTINGS_DEFAULTS = {
  // як стороннім показувати чужі замовлення: short — «Прізвище І.»; hidden — без імен, лише кількість.
  // Повні імена бачать лише адміністратор і власник замовлення (колишнє значення 'full' діє як 'short').
  publicNameMode: 'short',
  // yes - сервер приймає замовлення і після кінцевої дати бланка (за замовчуванням - ні)
  acceptAfterDeadline: 'no',
  // оплата карткою через LiqPay: off - вимкнено; test - тестовий режим (гроші не списуються); on - справжні оплати
  cardPayments: 'off',
  // дані для сторінок «Публічна оферта», «Контакти» тощо
  fopName: '', fopTaxId: '', fopAddress: '', fopEmail: '',
  // сповіщення: on/off — усі автоматичні; notifyOff — вимкнені типи через кому (blank, dl3, dl0, photos)
  notifyAuto: 'on', notifyOff: '',
  // звіти в адмінці: як часто (off | daily | weekly | monthly) і за скільки днів (1 | 7 | 30)
  reportEvery: 'weekly', reportDays: '7'
};

/** Текстові налаштування: найбільша довжина. */
var SETTINGS_TEXT = { fopName: 120, fopTaxId: 20, fopAddress: 200, fopEmail: 100 };

// ---------------------------------------------------------------
// Властивості скрипту (Project Settings → Script properties)
// ---------------------------------------------------------------

var PROPS = {
  // Вхід адміністратора через Google:
  GOOGLE_CLIENT_ID: 'GOOGLE_CLIENT_ID',    // OAuth Client ID (такий самий, як у config.js сайту)
  ADMIN_EMAILS: 'ADMIN_EMAILS',            // адреси адміністраторів через кому; порожньо — власник скрипта
  // Лише для локальної розробки (емулятор): вхід за паролем. На справжньому сервері не задавайте.
  ADMIN_PASSWORD: 'ADMIN_PASSWORD',
  DEV_PASSWORD_LOGIN: 'DEV_PASSWORD_LOGIN',
  TOKEN_SECRET: 'TOKEN_SECRET',            // створюється автоматично
  // Акаунти батьків (створюються автоматично; не видаляйте — інакше паролі й входи перестануть діяти)
  USER_SECRET: 'USER_SECRET',
  USER_TOKEN_SECRET: 'USER_TOKEN_SECRET',
  // Сповіщення: токен бота від @BotFather (решта створюється автоматично)
  TELEGRAM_BOT_TOKEN: 'TELEGRAM_BOT_TOKEN',
  TELEGRAM_BOT_NAME: 'TELEGRAM_BOT_NAME',
  TELEGRAM_OFFSET: 'TELEGRAM_OFFSET',
  VAPID_PUBLIC: 'VAPID_PUBLIC',
  VAPID_PRIVATE: 'VAPID_PRIVATE',
  SITE_URL: 'SITE_URL',
  SHEET_ID: 'SHEET_ID',                    // якщо скрипт не прив'язаний до таблиці
  GROUP_PHOTOS_FOLDER_ID: 'GROUP_PHOTOS_FOLDER_ID',
  // Ключі LiqPay (кабінет LiqPay → магазин → «API»). Лише тут, ніколи в коді сайту.
  LIQPAY_PUBLIC_KEY: 'LIQPAY_PUBLIC_KEY',
  LIQPAY_PRIVATE_KEY: 'LIQPAY_PRIVATE_KEY',
  // Необов'язково: адреса /exec для повідомлень LiqPay, якщо автоматична не підходить
  LIQPAY_SERVER_URL: 'LIQPAY_SERVER_URL',
  // Коли адміністратор востаннє відкривав «Звіти» — попередження про збої в адмінці лише про новіші
  ERRORS_SEEN_AT: 'ERRORS_SEEN_AT',
  // Лише для локальної розробки: адреса імітації LiqPay замість https://www.liqpay.ua
  LIQPAY_BASE: 'LIQPAY_BASE'
};

function prop_(name) {
  return PropertiesService.getScriptProperties().getProperty(name) || '';
}

function setProp_(name, value) {
  PropertiesService.getScriptProperties().setProperty(name, String(value));
}
