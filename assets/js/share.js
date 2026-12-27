// «Поділитися вибором з родиною»: посилання на галерею з уже обраними фото — тато чи бабуся
// відкривають його, бачать вибір, додають свої фото й можуть поділитися назад.
import { t } from './i18n.js';
import { h, buildUrl, copyText } from './util.js';
import { toast, openModal } from './modal.js';

/** Посилання на галерею групи з вибором (назви файлів фото). */
export function selectionUrl({ albumId, group, groupName, names }) {
  return new URL(buildUrl('gallery.html', { album: albumId, group, groupName, pick: names.join(',') }), location.href).href;
}

export async function shareSelection(opts) {
  const names = (opts.names || []).filter(Boolean);
  if (!names.length) { toast(t('share.nothing'), 'info'); return 'empty'; }
  const url = selectionUrl({ ...opts, names });
  const text = t('share.text', { n: names.length, title: opts.title || '' });
  if (navigator.share) {
    try { await navigator.share({ title: 'AZART', text, url }); return 'shared'; }
    catch (e) { if (e && e.name === 'AbortError') return 'cancel'; }
  }
  if (await copyText(url)) { toast(t('share.copied'), 'success', 5000); return 'copied'; }
  // не вдалося скопіювати автоматично — показуємо посилання, щоб скопіювати вручну
  const input = h('input', { class: 'input', type: 'text', value: url, readonly: true });
  openModal({ title: t('share.title'), size: 'md', body: h('div', null, h('p', { class: 'modal-text' }, t('share.manual')), input) });
  setTimeout(() => { input.focus(); input.select(); }, 60);
  return 'manual';
}

/** Назви фото з посилання (?pick=…). */
export function pickedFromUrl(params) {
  const raw = params.get('pick') || '';
  return raw ? raw.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 500) : [];
}
