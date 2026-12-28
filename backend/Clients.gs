/**
 * Clients.gs — історія замовлень у кабінеті та картка клієнта за його QR-кодом.
 *
 *  - myOrders (батьки): замовлення, прив'язані до акаунта; старі бланки з архіву — на запит.
 *  - clientCard (адміністратор): QR-код з кабінету веде на client.html?c=<id користувача>.
 *    Фотограф сканує код під час видачі фото й бачить клієнта та всі його замовлення.
 *    Замовлення без акаунта з тим самим телефоном — окремим списком «звірте ім'я»: телефон
 *    при реєстрації не підтверджується. Іншим за кодом нічого не видно.
 */

/** Посилання на сторінку замовлення з ключем власника. */
function orderLink_(o) {
  return siteUrl_() + 'order.html?id=' + encodeURIComponent(o.id) + '&key=' + encodeURIComponent(o.secret || '');
}

/** Посилання на форму зміни замовлення (поки бланк відкритий). */
function orderEditLink_(o) {
  var q = { album: o.albumId, group: o.groupFolderId, groupName: o.groupName, edit: o.id, key: o.secret };
  return siteUrl_() + 'form.html?' + Object.keys(q).filter(function (k) { return q[k]; })
    .map(function (k) { return k + '=' + encodeURIComponent(q[k]); }).join('&');
}

/** Коротко про замовлення для списків: бланк, група, сума, оплата (з доплатою чи поверненням), електронні фото. */
function orderBrief_(o, albums, photos, archived, cardOn) {
  var a = albums[o.albumId] || {};
  var st = payState_(o);
  // у групи може бути своя дата; видане замовлення клієнт уже не змінює
  var open = !archived && !!albums[o.albumId] && canEditOrder_(a, false, o);
  return {
    id: o.id, createdAt: o.createdAt, link: orderLink_(o),
    albumTitle: a.title || '', kindergarten: a.kindergarten || '', albumId: o.albumId,
    clientName: o.clientName, groupName: o.groupName,
    totalPhotos: Number(o.totalPhotos) || 0, totalPrice: Number(o.totalPrice) || 0,
    isFullSession: !!o.isFullSession, status: o.status || '',
    paid: st.paid, paidAmount: st.paidAmount, received: st.received, due: st.due, dueMethod: st.dueMethod, payMethod: o.payMethod || '',
    photosLink: photos[o.id] || '', archived: !!archived, byPhone: !o.userId,
    // оплатити карткою прямо зі списку (кабінет): ще не оплачено або є доплата
    canPay: !!cardOn && !archived && toPay_(o) > 0, key: o.secret || '',
    // видача (бачить фотограф у картці клієнта): що лишилось розрахувати, отримано готівку, видано
    settle: settleOf_(o), cashAt: o.cashAt || '', cashAmount: cashSum_(o), cashLog: cashLog_(o), issuedAt: o.issuedAt || '',
    // поки бланк відкритий, замовлення можна змінити прямо зі списку
    editLink: open ? orderEditLink_(o) : ''
  };
}

/** Посилання на електронні фото для кожного замовлення поточної бази: { orderId: link }. */
function photoLinks_() {
  var out = {};
  readAll_(SHEETS.DELIVERIES).forEach(function (d) { if (d.status === 'sent' && d.token) out[d.orderId] = deliveryLink_(d.token); });
  return out;
}

function albumsById_() {
  var out = {};
  readAll_(SHEETS.ALBUMS).forEach(function (a) {
    out[a.id] = {
      title: a.title, kindergarten: a.kindergarten, deadline: String(a.deadline || '').slice(0, 10),
      groupDeadlines: cleanGroupDeadlines_(a.groupDeadlines)
    };
  });
  return out;
}

/** Замовлення поточної бази за умовою, коротко. */
function briefsWhere_(pred, archived) {
  var albums = albumsById_();
  var photos = photoLinks_();
  var cardOn = !archived && cardMode_() !== 'off';
  return readAll_(SHEETS.ORDERS).filter(pred).map(function (o) { return orderBrief_(o, albums, photos, archived, cardOn); });
}

/** Те саме в усіх файлах архіву. */
function archiveBriefsWhere_(pred) {
  var out = [];
  archiveFiles_().forEach(function (ss) {
    inDb_(ss, function () { out = out.concat(briefsWhere_(pred, true)); });
  });
  return out;
}

function byNewest_(a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); }

/** Історія замовлень у кабінеті. archive: true — лише замовлення старих бланків з архіву. */
function apiMyOrders_(req) {
  var me = requireUser_(req);
  var mine = function (o) { return o.userId === me.id; };
  if (req.archive) return { orders: archiveBriefsWhere_(mine).sort(byNewest_) };
  return { orders: briefsWhere_(mine, false).sort(byNewest_), hasArchive: archiveIds_().length > 0 };
}

/** Картка клієнта для фотографа (за QR-кодом з кабінету). */
function apiClientCard_(req) {
  var id = String(req.c || '').trim();
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) fail_('BAD_REQUEST', 'Невірний QR-код клієнта');
  var u = userById_(id);
  if (!u) fail_('NOT_FOUND', 'Клієнта не знайдено. Можливо, акаунт видалено.');
  var phone = normPhone_(u.phone);
  var theirs = function (o) { return o.userId === u.id; };
  // Замовлення без акаунта з тим самим телефоном — окремо: номер при реєстрації не підтверджується,
  // тож його міг вписати хтось інший. Фотограф звіряє ім'я, перш ніж видати такі фото.
  var byPhone = function (o) { return !o.userId && !!phone && normPhone_(o.phone) === phone; };
  var all = briefsWhere_(function (o) { return theirs(o) || byPhone(o); }, false)
    .concat(archiveBriefsWhere_(function (o) { return theirs(o) || byPhone(o); })).sort(byNewest_);
  var orders = all.filter(function (o) { return !o.byPhone; });
  var phoneOrders = all.filter(function (o) { return o.byPhone; });
  var sum = 0, paid = 0;
  orders.forEach(function (o) {
    sum += o.totalPrice;
    paid += o.paidAmount;                                   // оплачено карткою на сайті
  });
  return {
    client: {
      id: u.id, name: u.name || '', phone: u.phone || '', email: u.email || '',
      kindergarten: u.kindergarten || '', groupName: u.groupName || '',
      createdAt: u.createdAt || '', lastLogin: u.lastLogin || '', status: u.status || ''
    },
    orders: orders,
    phoneOrders: phoneOrders,
    totals: { count: orders.length, sum: sum, paid: paid }
  };
}
