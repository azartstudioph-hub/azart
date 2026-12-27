// Адміністратор: електронні фото бланка. Перевірка папки Google Диска (групи → папки клієнтів)
// проти замовлень бланка і надсилання кожному клієнту особистого посилання в сповіщення.
import { t, plural } from '../i18n.js';
import { h, icon, copyText, fmtDateShort } from '../util.js';
import { api, errorText, ApiError } from '../api.js';
import { openModal, confirmDialog, toast } from '../modal.js';

const LEVEL = { exact: 'ok', likely: 'warn', weak: 'warn' };
const fullLink = (rel) => new URL(rel, location.href).href;
const normName = (s) => String(s || '').toLowerCase().replace(/[ʼ'’`‘"«»]/g, '').replace(/[^0-9a-zа-яіїєґ]+/g, ' ').trim().split(/\s+/).sort().join(' ');

export function openDeliveryModal(album) {
  const input = h('input', { class: 'input dlv-input', type: 'url', placeholder: t('dlv.folderPh'), 'aria-label': t('dlv.folder'), autocomplete: 'off' });
  const checkBtn = h('button', { class: 'btn btn-primary', type: 'button' }, icon('search', 17), h('span', null, t('dlv.check')));
  const result = h('div', { class: 'dlv-result' });
  const resendBox = h('input', { type: 'checkbox' });
  const resend = h('label', { class: 'dlv-resend' }, resendBox, h('span', null, t('dlv.resend')));
  const sendBtn = h('button', { class: 'btn btn-primary', type: 'button', disabled: true }, icon('send', 17), h('span', null, t('dlv.send', { n: 0 })));
  const closeBtn = h('button', { class: 'btn btn-ghost', type: 'button' }, t('common.close'));

  let data = null;
  let rows = [];          // { folder, select, check, chip }
  let busy = false;

  const intro = h('details', { class: 'dlv-help' },
    h('summary', null, t('dlv.howTitle')),
    h('ol', null, ...['dlv.how1', 'dlv.how2', 'dlv.how3', 'dlv.how4'].map((k) => h('li', null, t(k)))),
    h('p', { class: 'dlv-help-note' }, t('dlv.howSorter')));

  const m = openModal({
    title: t('dlv.title', { title: album.title }), size: 'lg', className: 'dlv-modal',
    body: h('div', { class: 'dlv' }, intro, h('div', { class: 'dlv-top' }, input, checkBtn), result),
    actions: [resend, closeBtn, sendBtn]
  });
  closeBtn.addEventListener('click', () => m.close('btn'));

  // ---- перевірка -----------------------------------------------------------
  async function scan(folder) {
    if (busy) return;
    busy = true; checkBtn.disabled = true; sendBtn.disabled = true;
    result.replaceChildren(h('div', { class: 'dlv-loading' }, h('span', { class: 'spin' }), h('span', null, t('dlv.checking'))));
    try {
      data = await api('deliveryScan', { albumId: album.id, folder }, { timeout: 180000, retries: 0 });
      input.value = data.url;
      paint();
    } catch (e) {
      data = null;
      // папку ще не вказували — просто чекаємо посилання
      if (!folder && e instanceof ApiError && e.code === 'BAD_REQUEST') result.replaceChildren();
      else result.replaceChildren(h('div', { class: 'note note-error' }, icon('info', 18), h('span', null, errorText(e))));
    } finally {
      busy = false; checkBtn.disabled = false; count();
    }
  }
  checkBtn.addEventListener('click', () => {
    if (!input.value.trim()) { input.focus(); toast(t('dlv.needFolder'), 'error'); return; }
    scan(input.value.trim());
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); checkBtn.click(); } });

  // ---- таблиця -------------------------------------------------------------
  function people() {
    // одна людина може зробити кілька замовлень — у списку вона одна
    const map = new Map();
    for (const o of data.orders) {
      const k = normName(o.clientName) + '|' + o.groupNum;
      if (!map.has(k)) map.set(k, { ids: [], name: o.clientName, groupNum: o.groupNum, groupName: o.groupName, digital: false, account: false, sent: null });
      const p = map.get(k);
      p.ids.push(o.id); p.digital = p.digital || o.digital; p.account = p.account || o.account;
      if (o.sent) p.sent = o.sent;
    }
    return [...map.values()];
  }

  function chipFor(f, person) {
    if (!f.count) return ['bad', t('dlv.noPhotos')];
    if (!person) return ['muted', t('dlv.noOrder')];
    if (person.sent && person.sent.folderId === f.id) {
      return ['ok', person.sent.openedAt ? t('dlv.sentOpened', { date: fmtDateShort(person.sent.at), n: person.sent.opens }) : t('dlv.sentAt', { date: fmtDateShort(person.sent.at) })];
    }
    if (!person.digital) return ['warn', t('dlv.notDigital')];
    if (f.otherGroup) return ['warn', t('dlv.otherGroup')];
    if (f.level === 'exact' || f.manual) return ['ok', t(f.manual ? 'dlv.manual' : 'dlv.exact')];
    if (f.level === 'likely') return ['warn', t('dlv.likely')];
    if (f.level === 'weak') return ['warn', t('dlv.weak')];
    return ['ok', t('dlv.manual')];
  }

  function paint() {
    const ps = people();
    const byId = new Map();
    ps.forEach((p) => p.ids.forEach((id) => byId.set(id, p)));
    const options = (f) => {
      const same = ps.filter((p) => !f.groupNum || p.groupNum === f.groupNum);
      const other = ps.filter((p) => f.groupNum && p.groupNum !== f.groupNum);
      const opt = (p) => h('option', { value: p.ids.join(',') },
        `${p.name}${p.groupName ? ' · ' + p.groupName : ''}${p.ids.length > 1 ? ` · ${p.ids.length} ${plural('admin.orderWord', p.ids.length)}` : ''}${p.digital ? '' : ' · ' + t('dlv.optPrint')}${p.account ? '' : ' · ' + t('dlv.optNoAcc')}`);
      return [h('option', { value: '' }, t('dlv.pick')),
        ...same.map(opt),
        other.length ? h('optgroup', { label: t('dlv.otherGroups') }, ...other.map(opt)) : null];
    };

    rows = data.folders.map((f) => {
      const person = f.orderIds.length ? byId.get(f.orderIds[0]) : null;
      const select = h('select', { class: 'input dlv-select', 'aria-label': t('dlv.pickFor', { name: f.name }) }, options(f));
      select.value = person ? person.ids.join(',') : '';
      const check = h('input', { type: 'checkbox', 'aria-label': t('dlv.include', { name: f.name }) });
      const already = person && person.sent && person.sent.folderId === f.id;
      check.checked = !!person && f.count > 0 && person.digital && !f.otherGroup && f.level !== 'weak' && !already;
      const chip = h('span', { class: 'dlv-chip' });
      const tools = h('div', { class: 'dlv-tools' });
      const row = { folder: f, select, check, chip, tools };
      const update = () => {
        const p = select.value ? byId.get(select.value.split(',')[0]) : null;
        const [cls, text] = chipFor(f, p);
        chip.className = 'dlv-chip dlv-' + cls; chip.textContent = text;
        check.disabled = !p || !f.count;
        if (check.disabled) check.checked = false;
        tools.replaceChildren(...(p && p.sent ? sentTools(p) : []));
        row.el && row.el.classList.toggle('is-off', !check.checked);
        count();
      };
      select.addEventListener('change', () => { f.manual = true; check.checked = !!select.value && f.count > 0; update(); });
      check.addEventListener('change', update);
      row.el = h('div', { class: 'dlv-item' + (f.conflict ? ' is-conflict' : '') },
        check,
        h('div', { class: 'dlv-folder' }, icon('folder', 17), h('b', null, f.name), h('span', null, plural('ph.photos', f.count || 0))),
        h('div', { class: 'dlv-arrow' }, icon('arrowRight', 16)),
        select, chip, tools);
      row.update = update;
      return row;
    });
    rows.forEach((r) => r.update());

    // групи
    const groups = new Map();
    rows.forEach((r) => {
      const g = r.folder.groupName || t('dlv.noGroup');
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(r);
    });
    const sections = [...groups.entries()].map(([g, list]) => h('section', { class: 'dlv-group' },
      h('h3', null, g, h('span', null, plural('dlv.folders', list.length))), ...list.map((r) => r.el)));

    const taken = new Set(data.folders.flatMap((f) => f.orderIds));
    const missing = ps.filter((p) => p.digital && !p.sent && !p.ids.some((id) => taken.has(id)));
    const matched = data.folders.filter((f) => f.orderIds.length).length;
    const unsure = data.folders.filter((f) => f.orderIds.length && (f.level !== 'exact' || f.otherGroup)).length;

    result.replaceChildren(
      h('div', { class: 'dlv-summary' },
        h('a', { href: data.url, target: '_blank', rel: 'noopener', class: 'dlv-root' }, icon('folder', 16), h('span', null, data.root.name)),
        h('span', null, t('dlv.summary', { folders: data.folders.length, matched, unsure, missing: missing.length }))),
      ...data.warnings.map((w) => h('div', { class: 'note note-warn' }, icon('info', 18), h('span', null, w))),
      data.folders.length ? h('div', { class: 'dlv-list' }, ...sections) : h('div', { class: 'note note-warn' }, icon('info', 18), h('span', null, t('dlv.noFolders'))),
      missing.length ? h('div', { class: 'dlv-missing' },
        h('h3', null, t('dlv.missingTitle')),
        h('p', null, t('dlv.missingText')),
        h('ul', null, ...missing.map((p) => h('li', null, h('b', null, p.name), p.groupName ? ' · ' + p.groupName : '')))) : null);
    count();
  }

  function sentTools(p) {
    const copy = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: t('dlv.copyTitle') }, icon('copy', 15), h('span', null, t('dlv.copy')));
    copy.addEventListener('click', async () => { if (await copyText(fullLink(p.sent.link))) toast(t('dlv.copied'), 'success'); });
    const revoke = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: t('dlv.revokeTitle') }, icon('close', 15));
    revoke.addEventListener('click', async () => {
      const ok = await confirmDialog({ title: t('dlv.revoke'), text: t('dlv.revokeText', { name: p.name }), confirmText: t('dlv.revoke'), danger: true });
      if (!ok) return;
      try {
        for (const id of p.ids) {
          try { await api('deliveryRevoke', { albumId: album.id, orderId: id }, { retries: 0 }); } catch (e) { if (!(e instanceof ApiError && e.code === 'NOT_FOUND')) throw e; }
        }
        toast(t('dlv.revoked'), 'success');
        scan('');
      } catch (e) { toast(errorText(e), 'error'); }
    });
    return [copy, revoke];
  }

  function chosen() {
    return rows.filter((r) => r.check.checked && r.select.value).map((r) => ({ folderId: r.folder.id, orderIds: r.select.value.split(','), row: r }));
  }

  function count() {
    const n = data ? chosen().length : 0;
    sendBtn.lastChild.textContent = t('dlv.send', { n });
    sendBtn.disabled = busy || !n;
  }

  // ---- надсилання ------------------------------------------------------------
  sendBtn.addEventListener('click', async () => {
    const pairs = chosen();
    if (!pairs.length) return;
    const dup = new Set();
    for (const p of pairs) for (const id of p.orderIds) {
      if (dup.has(id)) { toast(t('dlv.dupOrder'), 'error', 6000); return; }
      dup.add(id);
    }
    const ok = await confirmDialog({
      title: t('dlv.confirmTitle'), text: t('dlv.confirmText', { n: pairs.length }), confirmText: t('dlv.confirmBtn')
    });
    if (!ok) return;
    busy = true; sendBtn.disabled = true;
    try {
      const r = await api('deliverySend', {
        albumId: album.id, resend: resendBox.checked,
        pairs: pairs.map((p) => ({ folderId: p.folderId, orderIds: p.orderIds }))
      }, { timeout: 300000, retries: 0 });
      showReport(r);
      busy = false;
      await scan('');
    } catch (e) {
      busy = false; count();
      toast(errorText(e), 'error', 8000);
    }
  });

  function showReport(r) {
    const noAcc = r.results.filter((x) => x.status === 'no_account');
    const msg = (x) => t('dlv.viberText', { name: x.clientName, title: album.title, link: fullLink(x.link) });
    const list = noAcc.map((x) => {
      const copy = h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, icon('copy', 15), h('span', null, t('dlv.copy')));
      copy.addEventListener('click', async () => { if (await copyText(fullLink(x.link))) toast(t('dlv.copied'), 'success'); });
      // «Поділитися у Viber»: Viber відкриється з готовим повідомленням — лишиться обрати контакт
      const viber = h('a', { class: 'btn btn-ghost btn-sm dlv-viber', href: 'viber://forward?text=' + encodeURIComponent(msg(x)) }, h('span', null, 'Viber'));
      return h('li', null, h('b', null, x.clientName), h('span', { class: 'dlv-noacc-btns' }, copy, viber));
    });
    // усі посилання одним текстом — щоб розіслати разом
    const copyAll = noAcc.length > 1 ? h('button', { class: 'btn btn-outline btn-sm', type: 'button' }, icon('copy', 15), h('span', null, t('dlv.copyAll'))) : null;
    if (copyAll) copyAll.addEventListener('click', async () => {
      if (await copyText(noAcc.map((x) => `${x.clientName}: ${fullLink(x.link)}`).join('\n'))) toast(t('dlv.copiedAll', { n: noAcc.length }), 'success');
    });
    const rm = openModal({
      title: t('dlv.doneTitle'), size: 'sm',
      body: h('div', { class: 'dlv-report' },
        h('p', null, t('dlv.doneSent', { n: r.sent })),
        r.skipped ? h('p', null, t('dlv.doneSkipped', { n: r.skipped })) : null,
        r.shareFailed ? h('div', { class: 'note note-warn' }, icon('info', 18), h('span', null, t('dlv.shareFailed', { n: r.shareFailed }))) : null,
        noAcc.length ? h('div', null, h('p', null, t('dlv.doneNoAcc')), copyAll, h('ul', { class: 'dlv-noacc' }, ...list)) : null),
      actions: [h('button', { class: 'btn btn-primary', type: 'button', onclick: () => rm.close() }, t('common.close'))]
    });
  }

  scan('');
}
