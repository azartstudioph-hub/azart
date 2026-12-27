/**
 * Users.gs — облікові записи батьків: реєстрація, вхід, профіль.
 *
 * Дані — аркуш «Users» тієї самої таблиці. Пароль у таблиці не зберігається:
 * лише його відбиток (HMAC-SHA256 з сіллю, багато разів, з секретом USER_SECRET
 * із властивостей скрипта), тож навіть із копією таблиці пароль не дізнатися.
 *
 * Вхід «один раз і назавжди»: токен діє USER_TOKEN_TTL_SEC (понад рік) і
 * подовжується щодня, коли людина заходить на сайт. Вийти можна кнопкою
 * «Вийти» або «Вийти на всіх пристроях» (змінює sv — версію сесій користувача).
 */

// ---------------------------------------------------------------
// Нормалізація й перевірка
// ---------------------------------------------------------------

/** Телефон у вигляді +380XXXXXXXXX (для України) або +<код країни><номер>; '' якщо некоректний. */
function normPhone_(v) {
  var s = String(v || '').trim();
  if (!s || s.length > 30 || !/^[0-9+()\-.\s]+$/.test(s)) return '';
  var d = s.replace(/\D/g, '');
  if (s.charAt(0) !== '+') {
    if (d.length === 10 && d.charAt(0) === '0') d = '38' + d;          // 0XX XXX XX XX
    else if (d.length === 9) d = '380' + d;                            // XX XXX XX XX
    else if (d.length === 11 && d.slice(0, 2) === '80') d = '3' + d;   // 80XX XXX XX XX
  }
  if (d.slice(0, 3) === '380' && d.length !== 12) return '';
  if (d.length < 10 || d.length > 15) return '';
  return '+' + d;
}

function normEmail_(v) {
  var s = String(v || '').trim().toLowerCase();
  if (!s) return '';
  if (s.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) return '';
  return s;
}

function checkPassword_(p) {
  if (typeof p !== 'string' || p.length < AZART.USER_PASS_MIN) {
    fail_('WEAK_PASSWORD', 'Пароль має бути не коротшим за ' + AZART.USER_PASS_MIN + ' символів');
  }
  if (p.length > 200) fail_('WEAK_PASSWORD', 'Пароль задовгий');
  return p;
}

// ---------------------------------------------------------------
// Відбиток пароля
// ---------------------------------------------------------------

function secretProp_(name) {
  var v = prop_(name);
  if (!v) { v = Utilities.getUuid() + Utilities.getUuid(); setProp_(name, v); }
  return v;
}

function toHex_(bytes) {
  return bytes.map(function (b) { var x = (b < 0 ? b + 256 : b).toString(16); return x.length < 2 ? '0' + x : x; }).join('');
}

function passDigest_(password, salt, iter) {
  var key = Utilities.newBlob(secretProp_(PROPS.USER_SECRET) + '|' + salt).getBytes();
  var h = Utilities.computeHmacSha256Signature(Utilities.newBlob(password).getBytes(), key);
  for (var i = 1; i < iter; i++) h = Utilities.computeHmacSha256Signature(h, key);
  return Utilities.base64EncodeWebSafe(h);
}

function hashPassword_(password) {
  var salt = toHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid()).slice(0, 12));
  var iter = AZART.USER_PASS_ITER;
  return 'p1$' + iter + '$' + salt + '$' + passDigest_(password, salt, iter);
}

function verifyPassword_(password, stored) {
  var p = String(stored || '').split('$');
  if (p.length !== 4 || p[0] !== 'p1') return false;
  var iter = Number(p[1]);
  if (!(iter > 0 && iter <= 20000)) return false;
  return safeEqual_(passDigest_(String(password), p[2], iter), p[3]);
}

// ---------------------------------------------------------------
// Токен входу користувача
// ---------------------------------------------------------------

function userSign_(text) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(text, secretProp_(PROPS.USER_TOKEN_SECRET)));
}

function makeUserToken_(u) {
  var now = Math.floor(Date.now() / 1000);
  var exp = now + AZART.USER_TOKEN_TTL_SEC;
  var payload = Utilities.base64EncodeWebSafe(JSON.stringify({ u: u.id, sv: Number(u.sv) || 0, iat: now, exp: exp }));
  return { token: 'u.' + payload + '.' + userSign_(payload), expiresAt: exp * 1000 };
}

/** Розбирає й перевіряє підпис і термін; повертає вміст або null. Користувача не шукає. */
function parseUserToken_(token) {
  if (!token || typeof token !== 'string' || token.length > 600) return null;
  var parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'u') return null;
  if (!safeEqual_(userSign_(parts[1]), parts[2])) return null;
  try {
    var p = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[1])).getDataAsString());
    if (!p || !p.u || !(Number(p.exp) > Math.floor(Date.now() / 1000))) return null;
    return p;
  } catch (e) {
    return null;
  }
}

/** Користувач за токеном запиту (req.utoken) або null. */
function currentUser_(req) {
  var p = parseUserToken_(req && req.utoken);
  if (!p) return null;
  var u = userById_(p.u);
  if (!u || u.status === 'blocked' || (Number(u.sv) || 0) !== Number(p.sv)) return null;
  return u;
}

function requireUser_(req) {
  var u = currentUser_(req);
  if (!u) fail_('UNAUTHORIZED_USER', 'Увійдіть у свій акаунт ще раз');
  return u;
}

/** Новий токен, якщо чинному вже більше доби (вхід подовжується, поки людина заходить на сайт). */
function renewUserToken_(req) {
  var p = parseUserToken_(req && req.utoken);
  if (!p || Math.floor(Date.now() / 1000) - Number(p.iat || 0) < AZART.USER_TOKEN_RENEW_SEC) return null;
  var u = currentUser_(req);
  if (!u) return null;
  touchUser_(u);
  return makeUserToken_(u);
}

// ---------------------------------------------------------------
// Читання й запис
// ---------------------------------------------------------------

function allUsers_() { return readAll_(SHEETS.USERS); }

function userById_(id) {
  if (!id) return null;
  var cache = CacheService.getScriptCache();
  var hit = cache.get('usr:' + id);
  if (hit) { try { return JSON.parse(hit); } catch (e) { /* читаємо з таблиці */ } }
  var u = allUsers_().filter(function (x) { return x.id === id; })[0] || null;
  if (u) cache.put('usr:' + id, JSON.stringify(u), 600);
  return u;
}

function findUser_(field, value) {
  if (!value) return null;
  return allUsers_().filter(function (x) { return x[field] === value; })[0] || null;
}

function saveUser_(u) {
  writeRow_(SHEETS.USERS, u);
  CacheService.getScriptCache().remove('usr:' + u.id);
}

/** Час останнього входу — не частіше разу на годину, щоб не писати в таблицю на кожен запит. */
function touchUser_(u) {
  var last = Date.parse(u.lastLogin || '') || 0;
  if (Date.now() - last < 3600 * 1000) return;
  try { withLock_(function () { var x = findUser_('id', u.id); if (x) { x.lastLogin = iso_(); saveUser_(x); } }); } catch (e) { /* не критично */ }
}

function userComplete_(u) {
  return !!(u.name && u.phone && u.kindergarten && u.groupName);
}

/**
 * Усі діти користувача: [{ kindergarten, groupName }] — перша дитина з профілю й решта (children).
 * Нагадування, нові бланки й дати груп рахуються для кожної дитини окремо.
 */
function userKids_(u) {
  var out = [], seen = {};
  var add = function (kg, g) {
    kg = String(kg || '').trim(); g = String(g || '').trim();
    if (!kg) return;
    var k = kg.toLowerCase() + '|' + g;
    if (seen[k]) return;
    seen[k] = true;
    out.push({ kindergarten: kg, groupName: g });
  };
  add(u.kindergarten, u.groupName);
  (Array.isArray(u.children) ? u.children : []).forEach(function (c) { if (c) add(c.kindergarten, c.groupName); });
  return out;
}

/** Те, що бачить сам користувач (без відбитка пароля й службових полів). */
function userPublic_(u) {
  return {
    id: u.id, name: u.name || '', phone: u.phone || '', email: u.email || '',
    kindergarten: u.kindergarten || '', groupName: u.groupName || '',
    children: userKids_(u).slice(1),
    google: !!u.googleId, hasPassword: !!u.passHash, complete: userComplete_(u),
    hideOrders: u.hideOrders === true,
    createdAt: u.createdAt || ''
  };
}

/** Поля профілю з запиту: перевірка та нормалізація. partial — можна передати лише частину. */
function cleanProfile_(input, partial) {
  input = input || {};
  var out = {};
  var has = function (k) { return !partial || Object.prototype.hasOwnProperty.call(input, k); };
  if (has('name')) {
    out.name = str_(input.name, AZART.LIMITS.maxName).replace(/\s+/g, ' ').trim();
    if (out.name.length < 2) fail_('BAD_NAME', 'Вкажіть ім\'я та прізвище');
  }
  if (has('phone')) {
    out.phone = normPhone_(input.phone);
    if (!out.phone) fail_('BAD_PHONE', 'Перевірте номер телефону, наприклад 063 123 45 67');
  }
  if (has('email')) {
    var raw = String(input.email || '').trim();
    out.email = normEmail_(raw);
    if (raw && !out.email) fail_('BAD_EMAIL', 'Перевірте адресу електронної пошти');
  }
  if (has('kindergarten')) {
    out.kindergarten = str_(input.kindergarten, 60).trim();
    if (!out.kindergarten) fail_('BAD_KINDERGARTEN', 'Оберіть садочок');
  }
  if (has('groupName')) {
    // номер групи зі списку: 1…кількість груп садочка
    var g = str_(input.groupName, AZART.LIMITS.maxGroupName).trim();
    if (!g) fail_('BAD_GROUP', 'Оберіть групу');
    if (!/^\d{1,2}$/.test(g)) fail_('BAD_GROUP', 'Оберіть номер групи зі списку');
    var max = groupCount_(has('kindergarten') ? out.kindergarten : '');
    if (Number(g) < 1 || Number(g) > max) fail_('BAD_GROUP', 'Оберіть номер групи зі списку');
    out.groupName = String(Number(g));
  }
  if (has('children')) {
    // ще діти (до 5): садочок і номер групи зі списку
    out.children = [];
    (Array.isArray(input.children) ? input.children : []).slice(0, 5).forEach(function (c) {
      if (!c) return;
      var kg = str_(c.kindergarten, 60).trim();
      var gr = str_(c.groupName, 3).trim();
      if (!kg && !gr) return;
      if (!kg) fail_('BAD_CHILD', 'Оберіть садочок для кожної дитини');
      if (!/^\d{1,2}$/.test(gr) || Number(gr) < 1 || Number(gr) > groupCount_(kg)) fail_('BAD_CHILD', 'Оберіть групу для кожної дитини');
      out.children.push({ kindergarten: kg, groupName: String(Number(gr)) });
    });
  }
  return out;
}

/** Скільки груп у садочку (для невідомого — запас). */
function groupCount_(kindergarten) {
  var n = AZART.KINDERGARTEN_GROUPS[kindergarten];
  return n ? Number(n) : AZART.KINDERGARTEN_GROUPS_OTHER;
}

function assertFree_(users, field, value, exceptId, code, message) {
  if (!value) return;
  var taken = users.some(function (x) { return x[field] === value && x.id !== exceptId; });
  if (taken) {
    // відповідь «вже зареєстровано» дозволяє перевіряти, чиї номери є в базі — обмежуємо частоту
    if (!rateLimit_('utaken', 30, 3600)) fail_('TOO_MANY', 'Забагато спроб. Спробуйте за годину.');
    fail_(code, message);
  }
}

function loginReply_(u, extra) {
  var t = makeUserToken_(u);
  var out = { token: t.token, expiresAt: t.expiresAt, user: userPublic_(u) };
  if (extra) for (var k in extra) out[k] = extra[k];
  return out;
}

// ---------------------------------------------------------------
// Дії
// ---------------------------------------------------------------

function apiUserRegister_(req) {
  if (!rateLimit_('ureg', 120, 3600)) fail_('TOO_MANY', 'Забагато реєстрацій. Спробуйте за годину.');
  var p = cleanProfile_(req.profile, false);
  var password = checkPassword_(req.password);
  var hash = hashPassword_(password);
  return withLock_(function () {
    var users = allUsers_();
    assertFree_(users, 'phone', p.phone, null, 'PHONE_TAKEN', 'Цей номер телефону вже зареєстровано. Увійдіть або відновіть пароль.');
    assertFree_(users, 'email', p.email, null, 'EMAIL_TAKEN', 'Ця пошта вже зареєстрована. Увійдіть або відновіть пароль.');
    var now = iso_();
    var u = {
      id: newId_(), name: p.name, phone: p.phone, email: p.email, kindergarten: p.kindergarten,
      groupName: p.groupName, passHash: hash, googleId: '', emailVerified: false, sv: 0, status: 'active',
      createdAt: now, lastLogin: now, resetHash: '', resetExp: 0, resetTries: 0
    };
    appendRows_(SHEETS.USERS, [u]);
    return loginReply_(u, { created: true });
  });
}

function loginFail_(key) {
  var cache = CacheService.getScriptCache();
  cache.put(key, String(Number(cache.get(key) || 0) + 1), AZART.USER_LOGIN_WINDOW_SEC);
  Utilities.sleep(400);
  fail_('BAD_LOGIN', 'Невірний телефон, пошта або пароль');
}

function apiUserLogin_(req) {
  var login = String(req.login || '').trim();
  var byEmail = login.indexOf('@') >= 0;
  var id = byEmail ? normEmail_(login) : normPhone_(login);
  if (!id) fail_('BAD_LOGIN', byEmail ? 'Перевірте адресу електронної пошти' : 'Вкажіть телефон або електронну пошту');
  var cache = CacheService.getScriptCache();
  var key = 'ulf:' + toHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, id)).slice(0, 24);
  if (Number(cache.get(key) || 0) >= AZART.USER_LOGIN_MAX_FAILS) {
    fail_('TOO_MANY', 'Забагато невдалих спроб. Зачекайте 15 хвилин або відновіть пароль.');
  }
  if (!rateLimit_('ulogin', 600, 600)) fail_('TOO_MANY', 'Сервер зайнятий. Спробуйте за кілька хвилин.');
  var u = findUser_(byEmail ? 'email' : 'phone', id);
  if (!u || !u.passHash || u.status === 'blocked' || !verifyPassword_(String(req.password || ''), u.passHash)) {
    if (u && !u.passHash && u.googleId) {
      fail_('USE_GOOGLE', 'Цей акаунт створено через Google: натисніть «Увійти через Google» або задайте пароль через «Забули пароль?».');
    }
    loginFail_(key);
  }
  cache.remove(key);
  u.lastLogin = iso_();
  withLock_(function () { var x = findUser_('id', u.id); if (x) { x.lastLogin = u.lastLogin; saveUser_(x); } });
  return loginReply_(u);
}

/** Перевірка ID-токена Google для батьків (той самий Client ID, що й для адміністратора). */
function verifyGoogleUser_(credential) {
  var clientId = prop_(PROPS.GOOGLE_CLIENT_ID);
  if (!clientId) fail_('NOT_CONFIGURED', 'Вхід через Google ще не налаштовано');
  if (typeof credential !== 'string' || !credential || credential.length > 4000) fail_('BAD_CREDENTIAL', 'Не вдалося перевірити вхід Google');
  var info = googleTokenInfo_(credential);
  var iss = info ? String(info.iss || '') : '';
  if (!info || String(info.aud) !== clientId || (iss !== 'accounts.google.com' && iss !== 'https://accounts.google.com')
      || !(Number(info.exp || 0) > Math.floor(Date.now() / 1000))) {
    fail_('BAD_CREDENTIAL', 'Не вдалося перевірити вхід Google. Спробуйте ще раз.');
  }
  var email = normEmail_(info.email);
  if (!email || !(info.email_verified === true || info.email_verified === 'true')) {
    fail_('BAD_CREDENTIAL', 'Акаунт Google без підтвердженої пошти');
  }
  return { sub: String(info.sub || ''), email: email, name: String(info.name || '').slice(0, AZART.LIMITS.maxName) };
}

function apiUserGoogle_(req) {
  if (!rateLimit_('ugoogle', 600, 600)) fail_('TOO_MANY', 'Сервер зайнятий. Спробуйте за кілька хвилин.');
  var g = verifyGoogleUser_(req.credential);
  return withLock_(function () {
    var users = allUsers_();
    var u = (g.sub && users.filter(function (x) { return x.googleId && x.googleId === g.sub; })[0])
      || users.filter(function (x) { return x.email === g.email; })[0];
    if (u) {
      if (u.status === 'blocked') fail_('FORBIDDEN', 'Акаунт заблоковано. Зверніться до нас.');
      if (!u.googleId && u.email === g.email && !u.emailVerified && u.passHash) {
        // Пошту вписали при реєстрації без перевірки: пароль міг задати не власник пошти.
        // Власник підтвердив її через Google — старий пароль і всі входи скасовуємо (пароль можна задати в кабінеті).
        u.passHash = ''; u.sv = (Number(u.sv) || 0) + 1;
      }
      if (!u.googleId && g.sub) u.googleId = g.sub;
      if (!u.email) u.email = g.email;
      if (u.email === g.email) u.emailVerified = true;
      u.lastLogin = iso_();
      saveUser_(u);
      return loginReply_(u);
    }
    var now = iso_();
    u = {
      id: newId_(), name: g.name, phone: '', email: g.email, kindergarten: '', groupName: '',
      passHash: '', googleId: g.sub, emailVerified: true, sv: 0, status: 'active', createdAt: now, lastLogin: now,
      resetHash: '', resetExp: 0, resetTries: 0
    };
    appendRows_(SHEETS.USERS, [u]);
    return loginReply_(u, { created: true });
  });
}

function apiUserMe_(req) {
  var u = requireUser_(req);
  return { user: userPublic_(u) };
}

function apiUserUpdate_(req) {
  var me = requireUser_(req);
  var p = cleanProfile_(req.profile, true);
  return withLock_(function () {
    var users = allUsers_();
    var u = users.filter(function (x) { return x.id === me.id; })[0];
    if (!u) fail_('UNAUTHORIZED_USER', 'Увійдіть у свій акаунт ще раз');
    assertFree_(users, 'phone', p.phone, u.id, 'PHONE_TAKEN', 'Цей номер телефону вже прив\'язано до іншого акаунта');
    assertFree_(users, 'email', p.email, u.id, 'EMAIL_TAKEN', 'Ця пошта вже прив\'язана до іншого акаунта');
    if (Object.prototype.hasOwnProperty.call(p, 'email') && !p.email && u.googleId) p.email = u.email;   // пошту Google не прибрати
    if (Object.prototype.hasOwnProperty.call(p, 'email') && p.email !== u.email) u.emailVerified = false;
    for (var k in p) u[k] = p[k];
    saveUser_(u);
    return { user: userPublic_(u) };
  });
}

/** Новий пароль. Поточний потрібен, якщо пароль уже був. Інші пристрої виходять з акаунта. */
function apiUserPassword_(req) {
  var me = requireUser_(req);
  var password = checkPassword_(req.password);
  if (me.passHash && !verifyPassword_(String(req.current || ''), me.passHash)) {
    Utilities.sleep(400);
    fail_('BAD_PASSWORD', 'Поточний пароль невірний');
  }
  var hash = hashPassword_(password);
  return withLock_(function () {
    var u = findUser_('id', me.id);
    u.passHash = hash; u.sv = (Number(u.sv) || 0) + 1;
    saveUser_(u);
    return loginReply_(u);
  });
}

/** «Вийти на всіх пристроях»: усі видані входи цього користувача перестають діяти. */
/** { hideOrders: true|false } — приховати свої замовлення від інших батьків. */
function apiUserPrivacy_(req) {
  var me = requireUser_(req);
  var u = withLock_(function () {
    var x = findUser_('id', me.id);
    if (typeof req.hideOrders === 'boolean') x.hideOrders = req.hideOrders;
    saveUser_(x);
    return x;
  });
  return { user: userPublic_(u) };
}

function apiUserLogoutAll_(req) {
  var me = requireUser_(req);
  withLock_(function () {
    var u = findUser_('id', me.id);
    u.sv = (Number(u.sv) || 0) + 1;
    saveUser_(u);
    // push-підписки прив'язані до входів — прибираємо разом із ними
    deleteWhere_(SHEETS.PUSH, function (x) { return x.userId === me.id; });
  });
  return { ok: true };
}

// ---------------------------------------------------------------
// Відновлення пароля кодом на пошту
// ---------------------------------------------------------------

function resetDigest_(email, code) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(email + '|' + code, secretProp_(PROPS.USER_SECRET)));
}

function apiUserResetRequest_(req) {
  var email = normEmail_(req.email);
  if (!email) fail_('BAD_EMAIL', 'Перевірте адресу електронної пошти');
  if (!rateLimit_('ureset:' + email, 3, 3600)) fail_('TOO_MANY', 'Код уже надіслано. Перевірте пошту (і «Спам») або спробуйте за годину.');
  if (!rateLimit_('uresetd:' + email, 5, 86400)) fail_('TOO_MANY', 'Сьогодні на цю пошту вже надіслано кілька кодів. Перевірте пошту (і «Спам») або спробуйте завтра.');
  if (!rateLimit_('ureset', 30, 3600)) fail_('TOO_MANY', 'Забагато запитів. Спробуйте за годину.');
  var u = findUser_('email', email);
  // Відповідь однакова, є такий акаунт чи ні: так не можна дізнатися, чия пошта зареєстрована.
  if (!u || u.status === 'blocked') return { sent: true };
  // Пошту не підтверджено (її вписали при реєстрації без перевірки — можливо, чужу): на такі адреси
  // не більше 2 листів на добу й не більше 15 на добу загалом. Так ніхто не розсилатиме листи на чужі
  // адреси від імені студії й не вичерпає денний ліміт листів, потрібний батькам і вам.
  if (!u.emailVerified && (!rateLimit_('uresetu:' + email, 2, 86400) || !rateLimit_('uresetu', 15, 86400))) {
    logEvent_('warn', 'mail', 'Обмежено коди відновлення на непідтверджену пошту', 'Багато запитів коду на адреси, які ніхто не підтверджував.', '');
    return { sent: true };
  }
  var rnd = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid());
  var code = String(100000 + (((rnd[0] + 256) % 256) * 65536 + ((rnd[1] + 256) % 256) * 256 + (rnd[2] + 256) % 256) % 900000);
  withLock_(function () {
    var x = findUser_('id', u.id);
    x.resetHash = resetDigest_(email, code); x.resetExp = Date.now() + AZART.USER_RESET_TTL_SEC * 1000; x.resetTries = 0;
    saveUser_(x);
  });
  try {
    sendResetMail_(email, code, u.name);
  } catch (e) {
    console.error('Лист із кодом не надіслано: ' + (e && e.message));   // найчастіше — вичерпано денний ліміт листів
    fail_('MAIL_FAILED', 'Не вдалося надіслати лист. Спробуйте завтра або напишіть нам у Viber чи Telegram.');
  }
  return { sent: true };
}

function sendResetMail_(email, code, name) {
  var mins = Math.round(AZART.USER_RESET_TTL_SEC / 60);
  var hi = name ? 'Вітаємо, ' + name + '!' : 'Вітаємо!';
  var hiHtml = hi.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  MailApp.sendEmail({
    to: email,
    name: 'AZART',
    subject: 'Код для відновлення пароля AZART: ' + code,
    body: hi + '\n\nКод для відновлення пароля на сайті AZART: ' + code + '\nКод діє ' + mins + ' хвилин.\n\n' +
      'Якщо ви не відновлювали пароль, просто проігноруйте цей лист.',
    htmlBody: '<p>' + hiHtml + '</p><p>Код для відновлення пароля на сайті AZART:</p>' +
      '<p style="font-size:28px;font-weight:700;letter-spacing:4px">' + code + '</p>' +
      '<p>Код діє ' + mins + ' хвилин.</p><p style="color:#777">Якщо ви не відновлювали пароль, просто проігноруйте цей лист.</p>'
  });
}

function apiUserResetConfirm_(req) {
  var email = normEmail_(req.email);
  var code = String(req.code || '').replace(/\D/g, '');
  var password = checkPassword_(req.password);
  if (!email || code.length !== 6) fail_('BAD_CODE', 'Невірний або застарілий код');
  var hash = hashPassword_(password);
  return withLock_(function () {
    var u = findUser_('email', email);
    if (!u || !u.resetHash || !(Number(u.resetExp) > Date.now()) || Number(u.resetTries) >= 5) {
      fail_('BAD_CODE', 'Невірний або застарілий код. Надішліть новий.');
    }
    if (!safeEqual_(resetDigest_(email, code), u.resetHash)) {
      u.resetTries = (Number(u.resetTries) || 0) + 1;
      saveUser_(u);
      fail_('BAD_CODE', 'Невірний код');
    }
    u.passHash = hash; u.sv = (Number(u.sv) || 0) + 1;
    u.resetHash = ''; u.resetExp = 0; u.resetTries = 0; u.lastLogin = iso_(); u.emailVerified = true;
    saveUser_(u);
    return loginReply_(u);
  });
}

// ---------------------------------------------------------------
// Адміністратор
// ---------------------------------------------------------------

function apiAdminListUsers_(req) {
  var q = String(req.query || '').trim().toLowerCase();
  var qd = q.replace(/\D/g, '');
  var list = allUsers_().filter(function (u) {
    if (!q) return true;
    return (u.name || '').toLowerCase().indexOf(q) >= 0 || (u.email || '').indexOf(q) >= 0
      || (qd.length >= 3 && (u.phone || '').replace(/\D/g, '').indexOf(qd) >= 0)
      || (u.kindergarten + ' ' + u.groupName).toLowerCase().indexOf(q) >= 0;
  });
  list.sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });
  return {
    total: list.length,
    users: list.slice(0, 500).map(function (u) {
      var p = userPublic_(u);
      p.lastLogin = u.lastLogin || ''; p.status = u.status || 'active';
      return p;
    })
  };
}

/** Тимчасовий пароль для батьків, які забули пароль і не мають пошти. */
function apiAdminResetUserPassword_(req) {
  var password = generatePassword_();
  var hash = hashPassword_(password);
  return withLock_(function () {
    var u = findUser_('id', String(req.id || ''));
    if (!u) fail_('NOT_FOUND', 'Користувача не знайдено');
    u.passHash = hash; u.sv = (Number(u.sv) || 0) + 1;
    saveUser_(u);
    return { password: password, user: userPublic_(u) };
  });
}

function generatePassword_() {
  var abc = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid());
  var out = '';
  for (var i = 0; i < 12; i++) {
    out += abc.charAt(((bytes[i] + 256) % 256) % abc.length);
    if (i === 3 || i === 7) out += '-';
  }
  return out;
}
