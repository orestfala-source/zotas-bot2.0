import { createClient } from '@supabase/supabase-js';
import { verifyInitData, verifyAdminToken, isAdmin } from './telegram.js';

// Покупець: або Telegram (initData міні-апки), або акаунт сайту (пошта + пароль, Supabase Auth)
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

export async function accountFromToken(token) {
  if (!token || typeof token !== 'string' || token.length > 4096) return null;
  try {
    const { data, error } = await sb.auth.getUser(token);
    if (error || !data || !data.user) return null;
    return { uid: data.user.id, email: (data.user.email || '').toLowerCase() };
  } catch {
    return null;
  }
}

/** { kind: 'tg', tg } | { kind: 'account', uid, email } | null */
export async function resolveBuyer(body) {
  const tg = verifyInitData(body?.initData);
  const acc = await accountFromToken(body?.accessToken);
  // у міні-апці Telegram можна ще й увійти в акаунт — тоді є обидва
  if (tg) return { kind: 'tg', tg, ...(acc || {}) };
  if (acc) return { kind: 'account', ...acc };
  return null;
}

/** Ключі акаунта: привʼязані до нього або видані адміном на його пошту */
export function accountKeysQuery(query, acc) {
  return query.or(`user_id.eq.${acc.uid},email.eq.${acc.email.replace(/[,()]/g, '')}`);
}

/* ---------- Доступ до адмінки ----------
 * Адмін — це:
 *  1) Telegram-адмін (initData міні-апки, список у lib/telegram.js / ADMIN_TG_IDS);
 *  2) веб-адмін із паролем (adminToken);
 *  3) акаунт Zontas, до якого привʼязаний активний DEV-ключ (licenses.channel = 'dev');
 *  4) акаунт Zontas, привʼязаний до Telegram-адміна (tg_username записується тільки з
 *     перевіреного initData у /api/my-keys, тому підробити його не можна).
 * Логін акаунта сайту (zv_profiles.username) НЕ дає адмінки: його може зайняти будь-хто.
 */
export async function hasDevKey({ uid, tgId }) {
  const now = Date.now();
  const alive = (rows) => (rows || []).some(k => !k.expires_at || new Date(k.expires_at).getTime() > now);
  try {
    if (uid) {
      const { data } = await sb.from('licenses').select('expires_at').eq('user_id', uid).eq('channel', 'dev').eq('status', 'active');
      if (alive(data)) return true;
    }
    if (tgId) {
      const { data } = await sb.from('licenses').select('expires_at').eq('tg_id', tgId).eq('channel', 'dev').eq('status', 'active');
      if (alive(data)) return true;
    }
  } catch (e) { console.warn('[hasDevKey]', e); }
  return false;
}

export async function resolveStaff(body) {
  const tgUser = verifyInitData(body?.initData);
  if (tgUser && isAdmin(tgUser)) return tgUser;
  if (verifyAdminToken(body?.adminToken)) return { id: 'web', username: 'web-admin', webAdmin: true };
  if (tgUser && await hasDevKey({ tgId: tgUser.id })) return { ...tgUser, webAdmin: true, via: 'dev' };

  const acc = await accountFromToken(body?.accessToken);
  if (acc) {
    let prof = null;
    try { ({ data: prof } = await sb.from('zv_profiles').select('username, tg_username, tg_id').eq('user_id', acc.uid).maybeSingle()); } catch {}
    const name = (prof && (prof.tg_username || prof.username)) || acc.email;
    if (await hasDevKey({ uid: acc.uid })) return { id: `acc:${acc.uid}`, username: name, webAdmin: true, via: 'dev' };
    if (prof && prof.tg_username && isAdmin({ id: prof.tg_id || 0, username: prof.tg_username })) {
      return { id: `acc:${acc.uid}`, username: prof.tg_username, webAdmin: true, via: 'account' };
    }
  }
  return tgUser || null;   // звичайний Telegram-користувач (для власників промокодів в аналітиці)
}
