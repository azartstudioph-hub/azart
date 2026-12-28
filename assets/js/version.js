// Версія серверної частини (backend/*.gs), з якою працює ця версія сайту.
// Коли змінюється сервер, тут і в AZART.VERSION (backend/Config.gs) ставиться та сама нова дата:
// адмінка порівнює їх і нагадує оновити Apps Script, якщо сайт уже новіший за сервер.
export const SERVER_VERSION = '2026.12.28.4';

/** Сервер старіший за сайт? Версії — дати РРРР.ММ.ДД, друге оновлення за день — РРРР.ММ.ДД.2 (порівнюються як рядки). */
export function serverOutdated(serverVersion) {
  const v = String(serverVersion || '');
  if (!/^\d{4}\.\d{2}\.\d{2}/.test(v)) return true;      // стара схема «1.0.0» чи нічого — точно до оновлень
  return v < SERVER_VERSION;
}
