// ============================================================================
// НАЛАШТУВАННЯ САЙТУ — єдине місце, яке потрібно відредагувати після розгортання.
// Докладно: docs/SETUP.md
// ============================================================================
export const CONFIG = {
  // Адреса веб-застосунку Google Apps Script (закінчується на /exec).
  // Отримується після Deploy → New deployment → Web app.
  API_URL: 'https://script.google.com/macros/s/AKfycbwdERO7viiIKS0pGfijsLOt3XIRtcxjab33BwQYkHY3qJ3v087YMEwAEbXzSDls6wW1Hg/exec',

  // OAuth Client ID для входу адміністратора через Google (Google Cloud Console → Credentials → OAuth client ID,
  // тип «Web application», Authorized JavaScript origins = адреса сайту). Таке саме значення задайте на сервері
  // у властивості скрипта GOOGLE_CLIENT_ID.
  GOOGLE_CLIENT_ID: '712838111520-8e2d90ohip1fb7venjre4f1brdeojjrj.apps.googleusercontent.com',

  // Скрипт Google для кнопки входу (змінювати не потрібно; у локальній розробці підміняється).
  GSI_SRC: 'https://accounts.google.com/gsi/client',

  // Ключ Google Drive API (Google Cloud Console → Credentials → API key).
  // Обмежте його: HTTP referrers = адреса вашого сайту, API = Google Drive API.
  DRIVE_API_KEY: 'AIzaSyCPtlbkqqLaFShX_feBsYGPkUhUvUUE0Ds',

  // Службова адреса Drive API (змінювати не потрібно; у локальній розробці підміняється).
  DRIVE_API_BASE: 'https://www.googleapis.com/drive/v3/files',

  // Садочки. Назва має збігатися з тим, що обирається при створенні бланка.
  KINDERGARTENS: ['Сад 1', 'Сад 7'],
  // Скільки груп у садочку: при реєстрації номер групи обирається зі списку 1…N.
  // Для садочка, якого тут немає (варіант «Інший»), — 1…20.
  KINDERGARTEN_GROUPS: { 'Сад 1': 13, 'Сад 7': 16 },

  // Контакти у футері.
  CONTACT: {
    phone: '+380637250165',
    phoneLabel: '+380 63 725 0165',
    viber: 'viber://chat?number=%2B380637250165',
    // Якщо у вас є ім'я користувача Telegram, замініть на https://t.me/ВАШ_НІК
    telegram: 'https://t.me/+380637250165'
  },
  SCHEDULE: {
    uk: 'Пн-Пт - 09:00-18:00; Сб-Нд - вихідні',
    en: 'Mon-Fri - 09:00-18:00; Sat-Sun - closed'
  },

  // Програма сортування фото (сторінка зі сторінки адміністратора).
  SORTER_URL: './sorter/',

    PHOTO_APP_DOWNLOAD: 'https://github.com/azartstudioph-hub/azart/releases/download/photo-latest/AZART-windows.zip',

  // Скільки хвилин зберігається чернетка замовлення в браузері (від останньої зміни): 7 днів —
  // батьки можуть закрити браузер і повернутися пізніше, введене й вибрані фото на місці.
  DRAFT_TTL_MINUTES: 7 * 24 * 60,

  // Мова за замовчуванням: 'uk' або 'en'.
  DEFAULT_LANG: 'uk'
};
