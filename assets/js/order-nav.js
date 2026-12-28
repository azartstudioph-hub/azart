// Куди вести з бланка: батьки з профілем одразу потрапляють у свою групу,
// адміністратор (і всі, кому групу не визначити) — на вибір групи.
import { buildUrl } from './util.js';
import { getGroups } from './drive.js';
import { isAdminLoggedIn } from './api.js';
import { getUser, userKids } from './session.js';
import { groupNo } from './domain.js';

/** Папка групи з профілю (садочок має збігатися з бланком); null — якщо не визначити однозначно. */
export function ownGroup(album, groups) {
  if (isAdminLoggedIn() || !album) return null;
  // дитина саме цього садочка; якщо їх тут кілька (різні групи) — хай батьки оберуть групу самі
  const kids = userKids(getUser()).filter((k) => k.kindergarten === album.kindergarten);
  if (kids.length !== 1) return null;
  const n = /^\d{1,2}$/.test(String(kids[0].groupName || '')) ? Number(kids[0].groupName) : 0;
  if (!n) return null;
  const found = groups.filter((g) => groupNo(g.name) === n);
  return found.length === 1 ? found[0] : null;
}

/** Адреса для «Відкрити»: intent 'create' — бланк замовлення, 'view' — список замовлень. */
export async function albumTarget(album, intent) {
  const page = intent === 'view' ? 'album-orders.html' : 'form.html';
  const direct = buildUrl(page, { album: album.id });
  if (!album.driveFolderId) return direct;
  try {
    const groups = await getGroups(album.driveFolderId);
    if (groups.length > 0) {
      const own = ownGroup(album, groups);
      if (own) return buildUrl(page, { album: album.id, group: own.id, groupName: own.name });
      return buildUrl('groups.html', { album: album.id, intent });
    }
  } catch (e) {
    // Не вдалося прочитати Drive: у режимі створення відкриваємо форму (як у Wix).
    if (intent === 'view') throw e;
  }
  return direct;
}
