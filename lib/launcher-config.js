// ─────────────────────────────────────────────────────────────────────────────
//  ЕДИНОЕ МЕСТО ДЛЯ ССЫЛКИ НА ЛАУНЧЕР
//  Вставь свои ссылки GitHub Releases ниже (или оставь пустыми и задай
//  LAUNCHER_URL / LAUNCHER_UPDATE_BASE в Vercel → Environment Variables).
//
//  Репозиторий: orestfala-source/zotas-bot2.0
//  Используется latest → при публикации нового релиза ссылки меняются сами.
//  Если нужно зафиксировать версию, замени latest на тег, напр. .../releases/download/1.5.4/...
//
//  Env Vercel имеет приоритет над этими значениями.
// ─────────────────────────────────────────────────────────────────────────────
export const LAUNCHER_URL_FALLBACK =
  'https://github.com/orestfala-source/zotas-bot2.0/releases/latest/download/ZontasLauncher.exe';
export const LAUNCHER_UPDATE_BASE_FALLBACK =
  'https://github.com/orestfala-source/zotas-bot2.0/releases/latest/download';

export function launcherUrl() {
  return String(process.env.LAUNCHER_URL || LAUNCHER_URL_FALLBACK || '').trim();
}

export function updateBase() {
  return String(process.env.LAUNCHER_UPDATE_BASE || LAUNCHER_UPDATE_BASE_FALLBACK || '').trim().replace(/\/+$/, '');
}
