/**
 * Pay.gs — оплата карткою через LiqPay (протокол API v3).
 *
 * Як це працює:
 *  1. Після оформлення замовлення клієнт обирає «Оплатити карткою зараз».
 *     Сайт викликає choosePayment, сервер сам рахує суму (з таблиці, а не з браузера),
 *     підписує платіж приватним ключем і повертає дані для сторінки оплати LiqPay.
 *  2. Клієнт платить на сторінці LiqPay. LiqPay надсилає результат на цей веб-застосунок
 *     (server_url → doPost) і повертає клієнта на сторінку замовлення (result_url).
 *  3. Сторінка замовлення додатково питає checkPayment: сервер сам запитує статус у LiqPay.
 *     Тож оплата позначиться, навіть якщо повідомлення від LiqPay загубилось.
 *  4. Кожна спроба оплати запам'ятовується (payAttempts). Зараховується будь-яка з них: клієнт міг відкрити
 *     оплату двічі (дві вкладки, телефон і QR, кнопка «Назад») і заплатити в першій.
 *  5. Звірка (payReconcile, кожні 30 хвилин): незавершені спроби за останні дні сервер сам перевіряє в LiqPay —
 *     на випадок, якщо повідомлення від LiqPay загубилось, а клієнт не повернувся на сайт.
 *  6. Клієнт змінив оплачене замовлення (поки бланк відкритий): payAmount — скільки вже сплачено.
 *     Сума зросла — доплата карткою (той самий шлях, лише на різницю) або готівкою при отриманні (dueMethod).
 *     Сума зменшилась — різницю повертають при отриманні фото; це видно на сторінці замовлення та в бланку.
 *
 * Ключі зберігаються лише у Script properties (LIQPAY_PUBLIC_KEY, LIQPAY_PRIVATE_KEY).
 * Будь-які дані «про оплату» приймаються лише з правильним підписом LiqPay.
 */

var LIQPAY_ = {
  MAX_ATTEMPTS: 12,          // скільки останніх спроб оплати пам'ятати в замовленні
  CHECK_DAYS: 5,             // незавершені спроби, молодші за стільки днів, перевіряє звірка
  DEAD_AFTER_H: 48,          // спроба без оплати, старша за стільки годин, — більше не перевіряється
  RECONCILE_MAX: 40,         // запитів до LiqPay за один запуск звірки
  BASE: 'https://www.liqpay.ua',
  CHECKOUT: '/api/3/checkout',
  REQUEST: '/api/request',
  // статуси, за яких гроші з клієнта списано
  PAID: ['success', 'wait_accept'],
  // гроші повернуто клієнту
  REFUNDED: ['reversed']
};

function liqpayKeysSet_() {
  return !!(prop_(PROPS.LIQPAY_PUBLIC_KEY) && prop_(PROPS.LIQPAY_PRIVATE_KEY));
}

function liqpayBase_() {
  return (prop_(PROPS.LIQPAY_BASE) || LIQPAY_.BASE).replace(/\/+$/, '');
}

/** Режим оплати карткою: 'off' | 'test' | 'on' (без ключів — завжди 'off'). */
function cardMode_() {
  if (!liqpayKeysSet_()) return 'off';
  var m = getSettings_().cardPayments;
  return m === 'test' || m === 'on' ? m : 'off';
}

/** Що бачить клієнт: чи можна оплатити це замовлення (або доплату) карткою. */
function paymentsInfo_(order) {
  var mode = cardMode_();
  var can = mode !== 'off' && (!order || toPay_(order) > 0);
  return { card: can, test: mode === 'test' };
}

// ---------------------------------------------------------------
// Скільки оплачено і скільки лишилось (замовлення можна змінити після оплати)
// ---------------------------------------------------------------

function money2_(n) { return Math.round((Number(n) || 0) * 100) / 100; }

/** Скільки вже оплачено карткою. Для замовлень, оплачених до появи змін, — уся сума замовлення. */
function paidSum_(o) {
  if (o.payStatus !== 'paid') return 0;
  var a = Number(o.payAmount) || 0;
  return a > 0 ? a : (Number(o.totalPrice) || 0);
}

/** Відмітки фотографа про готівку: [{ at, amount }] (amount < 0 — повернуто клієнту). */
function cashLog_(o) {
  if (!o.cashAt) return [];
  var list = (Array.isArray(o.cashLog) ? o.cashLog : []).filter(function (c) { return c && c.at && isFinite(Number(c.amount)); })
    .map(function (c) { return { at: String(c.at), amount: Number(c.amount) }; });
  // відмітку поставлено до появи списку — вона одна
  return list.length ? list : [{ at: String(o.cashAt), amount: Number(o.cashAmount) || 0 }];
}

/** Скільки готівки отримано разом (мінус повернуте). */
function cashSum_(o) {
  return money2_(cashLog_(o).reduce(function (s, c) { return s + c.amount; }, 0));
}

/** Скільки клієнт уже сплатив: карткою й готівкою. */
function received_(o) { return money2_(paidSum_(o) + cashSum_(o)); }

/** Чи вже був хоч один розрахунок (картка або відмічена готівка) — далі йдеться лише про різницю. */
function wasPaid_(o) { return o.payStatus === 'paid' || !!o.cashAt; }

/** Різниця після змін оплаченого замовлення: > 0 — доплата, < 0 — повернути клієнту, 0 — розраховано. */
function dueOf_(o) {
  return wasPaid_(o) ? money2_((Number(o.totalPrice) || 0) - received_(o)) : 0;
}

/** Скільки можна оплатити карткою зараз: усе замовлення або лише доплату. */
function toPay_(o) {
  return wasPaid_(o) ? Math.max(0, dueOf_(o)) : (Number(o.totalPrice) || 0);
}

/**
 * Стан оплати для сторінок: paid — оплачено карткою й доплати немає (напис «Оплачено», зокрема у друці);
 * paidAmount — лише карткою, received — карткою й готівкою разом.
 */
function payState_(o) {
  var due = dueOf_(o);
  return {
    paid: o.payStatus === 'paid' && due <= 0,
    paidAmount: paidSum_(o),
    received: received_(o),
    due: due,
    dueMethod: due > 0 ? String(o.dueMethod || '') : ''
  };
}

function liqpaySign_(data) {
  var key = prop_(PROPS.LIQPAY_PRIVATE_KEY);
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_1, key + data + key, Utilities.Charset.UTF_8);
  return Utilities.base64Encode(digest);
}

function liqpayEncode_(params) {
  return Utilities.base64Encode(JSON.stringify(params), Utilities.Charset.UTF_8);
}

function liqpayDecode_(data) {
  return JSON.parse(Utilities.newBlob(Utilities.base64Decode(data)).getDataAsString());
}

/** Перевіряє підпис LiqPay і повертає розкодовані дані (або null). */
function liqpayVerify_(data, signature) {
  if (!liqpayKeysSet_()) return null;
  if (typeof data !== 'string' || typeof signature !== 'string' || !data || data.length > 20000) return null;
  if (!safeEqual_(liqpaySign_(data), signature)) return null;
  try { return liqpayDecode_(data); } catch (e) { return null; }
}

/**
 * Адреса цього веб-застосунку (/exec), куди LiqPay надсилає результат оплати.
 * Задається явно: властивість LIQPAY_SERVER_URL (адмінка записує її сама — адресу з config.js сайту).
 * Автоматична адреса Apps Script може вказувати на інше розгортання, тому лише як запасний варіант.
 */
function liqpayServerUrl_() {
  var fixed = prop_(PROPS.LIQPAY_SERVER_URL);
  if (fixed) return fixed;
  var auto = '';
  try { auto = ScriptApp.getService().getUrl() || ''; } catch (e) { auto = ''; }
  return /\/exec$/.test(auto) ? auto : '';
}

/** Адреса сервера з config.js сайту (адмінка передає її): https://script.google.com/macros/s/…/exec */
function cleanExecUrl_(url) {
  url = String(url || '').trim();
  return /^https:\/\/script\.google\.com\/(a\/[\w.-]+\/)?macros\/s\/[\w-]{20,}\/exec$/.test(url) ? url : '';
}

/** Запам'ятати адресу сервера для повідомлень LiqPay (адміністратор відкрив адмінку). */
function rememberServerUrl_(url) {
  var clean = cleanExecUrl_(url);
  if (clean && prop_(PROPS.LIQPAY_SERVER_URL) !== clean) setProp_(PROPS.LIQPAY_SERVER_URL, clean);
  return clean;
}

/** Адреса повернення клієнта: лише сторінка замовлення сайту (https або локальна розробка). */
function cleanReturnUrl_(url) {
  url = String(url || '');
  if (url.length > 600) return '';
  if (!/^(https:\/\/[^\s"'<>]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/[^\s"'<>]*)$/.test(url)) return '';
  if (!/\/order\.html(\?|$)/.test(url)) return '';
  return url;
}

// ---------------------------------------------------------------
// Пошук і оновлення замовлення
// ---------------------------------------------------------------

function findOrderRow_(id) {
  id = String(id || '');
  if (!id) return null;
  var row = null;
  readAll_(SHEETS.ORDERS).some(function (o) { if (o.id === id) { row = o; return true; } return false; });
  return row;
}

/** Власник (посилання з ключем) або адміністратор. */
function orderForOwner_(req) {
  var order = findOrderRow_(req.id);
  if (!order) fail_('NOT_FOUND', 'Замовлення не знайдено');
  var owner = !!req.key && safeEqual_(String(req.key), order.secret);
  if (!owner && !isAdmin_(req.token)) fail_('FORBIDDEN', 'Немає доступу до цього замовлення');
  return order;
}

/** Номер платежу для LiqPay: «id замовлення_мітка». Кожна спроба оплати має власний номер. */
function payRefOrderId_(ref) {
  var s = String(ref || '');
  var i = s.lastIndexOf('_');
  return i > 0 ? s.slice(0, i) : '';
}

/**
 * Усі спроби оплати замовлення: [{ ref, amount, at, done, payId, dead, refunded }].
 * Замовлення, створені до появи списку, мають лише останню спробу (payRef / payPending) — вона теж тут.
 */
function payAttempts_(o) {
  var list = (Array.isArray(o.payAttempts) ? o.payAttempts : []).filter(function (a) { return a && a.ref; })
    .map(function (a) { var c = {}; for (var k in a) c[k] = a[k]; return c; });
  if (o.payRef && !list.some(function (a) { return a.ref === String(o.payRef); })) {
    var pend = Number(o.payPending) || 0;
    var amount = pend > 0 ? pend : (o.payStatus === 'paid' ? 0 : (Number(o.totalPrice) || 0));
    list.push({ ref: String(o.payRef), amount: amount, at: '', done: !(amount > 0) });
  }
  return list;
}

/** Незавершені спроби, які ще варто перевіряти в LiqPay (новіші — першими). */
function openAttempts_(o) {
  var minAt = iso_(new Date(Date.now() - LIQPAY_.CHECK_DAYS * 86400000));
  var fallbackAt = String(o.editedAt || o.createdAt || '');
  return payAttempts_(o).filter(function (a) {
    return !a.done && !a.dead && Number(a.amount) > 0 && String(a.at || fallbackAt) >= minAt;
  }).sort(function (a, b) { return String(b.at || '') < String(a.at || '') ? -1 : 1; });
}

/**
 * Застосовує відповідь LiqPay (з перевіреним підписом або з HTTPS-запиту статусу) до замовлення.
 * Зараховується будь-яка спроба оплати цього замовлення, але кожна — лише один раз.
 * Повертає true, якщо замовлення змінилось.
 */
function applyLiqpay_(order, d) {
  var ref = String((d && d.order_id) || '');
  if (!ref) return false;
  var list = payAttempts_(order);
  var att = null;
  list.forEach(function (a) { if (a.ref === ref) att = a; });
  if (!att) return false;
  var status = String(d.status || '');
  var test = cardMode_() === 'test';
  var paid = LIQPAY_.PAID.indexOf(status) >= 0 || (test && status === 'sandbox');
  var refunded = LIQPAY_.REFUNDED.indexOf(status) >= 0;
  if (paid) {
    if (att.done) return false;                       // цю спробу вже зараховано
    // сума та валюта мають збігатися з тим, що порахував сервер, коли готував цей платіж
    if (String(d.currency || '').toUpperCase() !== 'UAH') return false;
    var expect = Number(att.amount) || 0;
    if (!(expect > 0)) return false;
    if (Math.abs(Number(d.amount) - expect) > 0.009) return false;
    var before = paidSum_(order);
    att.done = true;
    att.payId = str_(d.payment_id, 40);
    att.paidAt = iso_();
    order.payAmount = money2_(before + expect);
    order.payStatus = 'paid';
    order.payMethod = 'card';
    order.paidAt = att.paidAt;
    order.payId = att.payId;
    if (String(order.payRef) === ref) order.payPending = 0;
    if (dueOf_(order) <= 0) order.dueMethod = '';
    order.payAttempts = trimAttempts_(list);
    return true;
  }
  if (refunded && att.done && !att.refunded) {
    att.refunded = true;
    var left = money2_(paidSum_(order) - (Number(att.amount) || 0));
    if (left > 0) order.payAmount = left;
    else { order.payStatus = 'refunded'; order.payAmount = 0; }
    order.payAttempts = trimAttempts_(list);
    return true;
  }
  // невдала чи давня незавершена спроба — більше не перевіряємо
  if (!att.done && !att.dead && (status === 'failure' || status === 'error' || status === 'reversed') &&
      Date.now() - (Date.parse(att.at || '') || 0) > LIQPAY_.DEAD_AFTER_H * 3600000) {
    att.dead = true;
    order.payAttempts = trimAttempts_(list);
    return true;
  }
  return false;
}

function trimAttempts_(list) {
  return list.length > LIQPAY_.MAX_ATTEMPTS ? list.slice(list.length - LIQPAY_.MAX_ATTEMPTS) : list;
}

function paymentOut_(order) {
  var st = payState_(order);
  return {
    method: order.payMethod || '',
    paid: st.paid,
    paidAt: order.payStatus === 'paid' ? order.paidAt : '',
    paidAmount: st.paidAmount, received: st.received, due: st.due, dueMethod: st.dueMethod,
    total: Number(order.totalPrice) || 0,
    payments: paymentsInfo_(order)
  };
}

// ---------------------------------------------------------------
// Публічні дії
// ---------------------------------------------------------------

/**
 * Вибір способу оплати після оформлення.
 *   { id, key, method: 'cash' | 'card', returnUrl }
 * Для картки повертає { checkout: { url, data, signature } } — сайт відправляє ці поля формою на LiqPay.
 */
function apiChoosePayment_(req) {
  var method = String(req.method || '');
  if (method !== 'cash' && method !== 'card') fail_('BAD_REQUEST', 'Невідомий спосіб оплати');
  if (!rateLimit_('pay', 60, 60)) fail_('TOO_MANY', 'Забагато запитів. Спробуйте за хвилину.');

  return withLock_(function () {
    var order = orderForOwner_(req);
    var extra = wasPaid_(order);                     // замовлення вже оплачене — йдеться про доплату після змін
    if (toPay_(order) <= 0) return paymentOut_(order);

    if (method === 'cash') {
      // доплату внесуть готівкою при отриманні фото — це видно на сторінці замовлення та в бланку для друку
      if (extra) { if (order.dueMethod !== 'cash') { order.dueMethod = 'cash'; writeRow_(SHEETS.ORDERS, order); } }
      else if (order.payMethod !== 'cash') { order.payMethod = 'cash'; writeRow_(SHEETS.ORDERS, order); }
      return paymentOut_(order);
    }

    var mode = cardMode_();
    if (mode === 'off') fail_('NOT_CONFIGURED', 'Оплата карткою зараз недоступна. Оберіть оплату готівкою.');
    var amount = money2_(toPay_(order));
    if (amount <= 0) fail_('BAD_REQUEST', 'Сума замовлення нульова — оплачувати нічого');
    var serverUrl = liqpayServerUrl_();
    if (!serverUrl) fail_('NOT_CONFIGURED', 'Не вдалося визначити адресу сервера для LiqPay (Script properties → LIQPAY_SERVER_URL).');

    var album = findAlbum_(order.albumId);
    // Призначення платежу коротко: «За фотопослуги: с7, Свято осені, г1, Іваненко Марія»
    var title = album ? String(album.title || '') : '';
    var kg = album ? String(album.kindergarten || '') : '';
    if (kg && title.toLowerCase().indexOf(kg.toLowerCase()) >= 0) kg = '';
    var desc = (extra ? 'Доплата за фотопослуги: ' : 'За фотопослуги: ') +
      [shortNum_(kg, 'с'), title, shortNum_(order.groupName, 'г'), order.clientName].filter(Boolean).join(', ');
    // номер спроби унікальний навіть для двох вкладок в одну мить
    var ref = order.id + '_' + Date.now().toString(36) + Utilities.getUuid().replace(/-/g, '').slice(0, 4);
    var params = {
      version: 3,
      public_key: prop_(PROPS.LIQPAY_PUBLIC_KEY),
      action: 'pay',
      amount: Math.round(amount * 100) / 100,
      currency: 'UAH',
      description: desc.slice(0, 240),
      order_id: ref,
      language: req.lang === 'en' ? 'en' : 'uk',
      server_url: serverUrl
    };
    var ret = cleanReturnUrl_(req.returnUrl);
    if (ret) params.result_url = ret;
    if (mode === 'test') params.sandbox = 1;

    if (!extra) order.payMethod = 'card';
    // кожна спроба — у списку: оплата в будь-якій відкритій вкладці зарахується
    var attempts = payAttempts_(order);
    attempts.push({ ref: ref, amount: params.amount, at: iso_() });
    order.payAttempts = trimAttempts_(attempts);
    order.payRef = ref;
    order.payPending = params.amount;                // саме цю суму чекаємо від LiqPay за цим платежем
    writeRow_(SHEETS.ORDERS, order);

    var data = liqpayEncode_(params);
    var out = paymentOut_(order);
    out.checkout = { url: liqpayBase_() + LIQPAY_.CHECKOUT, data: data, signature: liqpaySign_(data) };
    return out;
  });
}

/**
 * Перевірка оплати після повернення зі сторінки LiqPay: сервер сам питає статус у LiqPay —
 * про всі незавершені спроби цього замовлення (клієнт міг заплатити в іншій вкладці).
 *   { id, key }
 */
function apiCheckPayment_(req) {
  var order = orderForOwner_(req);
  var open = openAttempts_(order).slice(0, 3);
  if (!open.length || !liqpayKeysSet_()) return paymentOut_(order);
  if (!rateLimit_('paycheck:' + order.id, 20, 60)) return paymentOut_(order);

  var answers = open.map(function (a) { return liqpayStatus_(a.ref); }).filter(Boolean);
  var out;
  if (answers.length) {
    out = withLock_(function () {
      var fresh = findOrderRow_(order.id);
      if (!fresh) return paymentOut_(order);
      var changed = false;
      answers.forEach(function (d) { if (applyLiqpay_(fresh, d)) changed = true; });
      if (changed) writeRow_(SHEETS.ORDERS, fresh);
      return paymentOut_(fresh);
    });
  } else {
    out = paymentOut_(order);
  }
  // для повідомлення клієнту: оплата ще обробляється чи не пройшла (за останньою спробою)
  var last = answers.filter(function (d) { return d.order_id === open[0].ref; })[0];
  out.liqpayStatus = last ? String(last.status || '') : '';
  return out;
}

/**
 * Звірка оплат (тригер кожні 30 хвилин і щоденний запуск): незавершені спроби оплати за останні дні
 * сервер перевіряє в LiqPay. Так оплата зарахується, навіть якщо повідомлення від LiqPay загубилось
 * (сервер був зайнятий, збій мережі), а клієнт не повернувся на сайт.
 */
function payReconcile() {
  // той самий запуск кожні 30 хвилин прибирає копії видаленого, старші за добу
  try { trashPurge_(); } catch (e) { console.warn('Trash: ' + (e && e.message)); }
  if (!liqpayKeysSet_() || cardMode_() === 'off') return 'Оплата карткою вимкнена';
  var todo = [];
  readAll_(SHEETS.ORDERS).forEach(function (o) {
    if (!o.payRef && !(Array.isArray(o.payAttempts) && o.payAttempts.length)) return;
    openAttempts_(o).forEach(function (a) { todo.push({ id: o.id, ref: a.ref }); });
  });
  if (!todo.length) return 'Незавершених оплат немає';
  todo = todo.slice(0, LIQPAY_.RECONCILE_MAX);
  var answers = {};
  todo.forEach(function (t) { var d = liqpayStatus_(t.ref); if (d) (answers[t.id] = answers[t.id] || []).push(d); });
  var credited = [];
  var ids = Object.keys(answers);
  if (ids.length) {
    withLock_(function () {
      ids.forEach(function (id) {
        var o = findOrderRow_(id);
        if (!o) return;
        var was = paidSum_(o), changed = false;
        answers[id].forEach(function (d) { if (applyLiqpay_(o, d)) changed = true; });
        if (!changed) return;
        writeRow_(SHEETS.ORDERS, o);
        if (paidSum_(o) > was) credited.push(o);
      });
    });
  }
  credited.forEach(function (o) {
    logEvent_('warn', 'pay', 'Оплату зараховано під час звірки: ' + o.clientName + ', ' + formatUah_(paidSum_(o)) + ' грн',
      'Повідомлення від LiqPay не дійшло вчасно, оплату знайдено перевіркою статусу.', o.id);
  });
  return 'Перевірено спроб: ' + todo.length + ', зараховано: ' + credited.length;
}

/** Запит статусу платежу в LiqPay. Відповідь LiqPay не підписана, тому довіряємо лише HTTPS-з'єднанню з liqpay.ua. */
function liqpayStatus_(ref) {
  var data = liqpayEncode_({ version: 3, public_key: prop_(PROPS.LIQPAY_PUBLIC_KEY), action: 'status', order_id: ref });
  try {
    var res = UrlFetchApp.fetch(liqpayBase_() + LIQPAY_.REQUEST, {
      method: 'post', payload: { data: data, signature: liqpaySign_(data) }, muteHttpExceptions: true
    });
    if (res.getResponseCode() !== 200) return null;
    var d = JSON.parse(res.getContentText());
    return d && d.order_id === ref ? d : null;
  } catch (e) {
    console.error('LiqPay status: ' + e);
    return null;
  }
}

/**
 * Повідомлення від LiqPay (server_url): POST із полями data та signature.
 * Викликається з doPost. Відповідає просто «ok» — LiqPay вміст відповіді не читає.
 */
function liqpayCallback_(data, signature) {
  var d = liqpayVerify_(data, signature);
  if (!d) {
    console.warn('LiqPay: відхилено повідомлення з неправильним підписом');
    logEvent_('warn', 'pay', 'Відхилено повідомлення «від LiqPay» з неправильним підписом',
      'Якщо ви нещодавно змінили ключі LiqPay — перевірте LIQPAY_PRIVATE_KEY у властивостях скрипта.', '');
    return ContentService.createTextOutput('bad signature');
  }
  var orderId = payRefOrderId_(d.order_id);
  try {
    withLock_(function () {
      var order = findOrderRow_(orderId);
      if (order) { if (applyLiqpay_(order, d)) writeRow_(SHEETS.ORDERS, order); return; }
      // бланк уже в архіві — оплату записуємо туди
      archiveUpdateOrder_(orderId, function (o) { return applyLiqpay_(o, d); });
    });
  } catch (e) {
    // таблиця зайнята чи збій: оплату підхопить звірка (payReconcile), а адміністратор побачить подію
    logEvent_('error', 'pay', 'Повідомлення LiqPay не оброблено (' + String(d.status || '') + ', ' + String(d.amount || '') + ' грн)',
      String((e && e.message) || e) + '. Звірка оплат перевірить цей платіж автоматично.', orderId);
    throw e;
  }
  return ContentService.createTextOutput('ok');
}

/** Поля форми з тіла запиту application/x-www-form-urlencoded. */
function formFields_(e) {
  var out = {};
  if (e && e.parameter && (e.parameter.data || e.parameter.signature)) {
    out.data = e.parameter.data; out.signature = e.parameter.signature;
    return out;
  }
  var raw = (e && e.postData && e.postData.contents) || '';
  if (!/^[\w%.+\-]+=/.test(raw) || raw.charAt(0) === '{') return out;
  raw.split('&').forEach(function (pair) {
    var i = pair.indexOf('=');
    if (i < 0) return;
    var k = decodeURIComponent(pair.slice(0, i).replace(/\+/g, ' '));
    if (k === 'data' || k === 'signature') out[k] = decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' '));
  });
  return out;
}

/**
 * Коротка назва садка чи групи для призначення платежу: «Сад 7» → «с7», «Група № 3» → «г3».
 * Без номера (наприклад, група «Сонечко») — назва як є.
 */
function shortNum_(name, letter) {
  var s = String(name || '').trim();
  var m = /\d+/.exec(s);
  return m ? letter + m[0] : s;
}
