// Кінцеві дати прийому замовлень: загальна дата бланка й окремі дати груп
// (групи, додані пізніше, можуть приймати замовлення довше).
import { t, getLang } from './i18n.js';
import { fmtDateLong } from './util.js';
import { groupKey, groupNo, compareGroups } from './domain.js';
import { getUser, userKids } from './session.js';
import { isAdminLoggedIn } from './api.js';

/** Сьогодні за Києвом (YYYY-MM-DD) — якщо сервер не передав своє «сьогодні». */
function localToday() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kiev', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch (e) {
    return new Date().toISOString().slice(0, 10);
  }
}

/** Прийом за цією датою ще триває (включно з цим днем); порожня — без обмеження. */
export function isDateOpen(album, date) {
  return !date || date >= ((album && album.today) || localToday());
}

/** Кінцева дата для групи: окрема (якщо задана) або загальна дата бланка. */
export function groupDeadline(album, groupName) {
  const k = groupKey(groupName);
  const e = k ? (album.groupDeadlines || []).find((g) => groupKey(g.group) === k) : null;
  return e ? e.deadline : (album.deadline || '');
}

/** Чи приймає група замовлення. */
export function groupOpen(album, groupName) {
  return isDateOpen(album, groupDeadline(album, groupName));
}

export const dateText = (d) => fmtDateLong(d, getLang());

/**
 * Номер групи дитини з профілю, якщо в цьому садочку одна дитина (адміністратор бачить усі дати;
 * двоє дітей у різних групах садочка — теж усі дати).
 */
function profileGroupNo(album) {
  if (isAdminLoggedIn()) return 0;
  const kids = userKids(getUser()).filter((k) => k.kindergarten === album.kindergarten);
  if (kids.length !== 1) return 0;
  return /^\d{1,2}$/.test(String(kids[0].groupName || '')) ? Number(kids[0].groupName) : 0;
}

/** «5, 6, 7» → «5–7»; «1, 2, 3, 5» → «1–3, 5». */
function compressNumbers(nums) {
  const s = [...new Set(nums)].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < s.length; i++) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    out.push(j - i >= 2 ? `${s[i]}–${s[j]}` : j > i ? `${s[i]}, ${s[j]}` : String(s[i]));
    i = j;
  }
  return out.join(', ');
}

/** Підпис кількох груп: «Група 5», «Групи 5–7» або просто назви папок. */
export function groupsLabel(names) {
  const nums = names.map(groupNo);
  if (nums.length && nums.every((n) => n)) {
    return nums.length === 1 ? t('dl.group', { n: nums[0] }) : t('dl.groups', { list: compressNumbers(nums) });
  }
  return names.join(', ');
}

/**
 * Що показати про кінцеву дату бланка.
 * Батькам із профілем — дата їхньої групи (own: true). Іншим — загальна дата
 * і окремі дати груп, що від неї відрізняються: others [{ date, open, label }].
 */
export function deadlineView(album) {
  const n = profileGroupNo(album);
  if (n) {
    const found = (album.groupDeadlines || []).filter((g) => groupNo(g.group) === n);
    const date = found.length === 1 ? found[0].deadline : (album.deadline || '');
    return { date, open: isDateOpen(album, date), others: [], own: true };
  }
  const date = album.deadline || '';
  const by = new Map();
  [...(album.groupDeadlines || [])]
    .filter((g) => g.deadline !== date)
    .sort((a, b) => compareGroups(a.group, b.group))
    .forEach((g) => { if (!by.has(g.deadline)) by.set(g.deadline, []); by.get(g.deadline).push(g.group); });
  const others = [...by.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([d, groups]) => ({ date: d, open: isDateOpen(album, d), label: groupsLabel(groups) }));
  return { date, open: isDateOpen(album, date), others, own: false };
}

/** «Групи 5–7 — до 5 січня» або «Групи 5–7 — прийом завершено 5 січня». */
export function otherText(o) {
  return t(o.open ? 'dl.otherOpen' : 'dl.otherClosed', { groups: o.label, date: dateText(o.date) });
}
