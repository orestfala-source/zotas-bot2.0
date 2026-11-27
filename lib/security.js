import { createClient } from '@supabase/supabase-js';

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

/** IP клієнта. На Vercel заголовки x-real-ip / x-forwarded-for ставить сама платформа. */
export function clientIp(req) {
  const h = req.headers || {};
  return String(h['x-real-ip'] || String(h['x-forwarded-for'] || '').split(',')[0] || 'unknown').trim().slice(0, 64);
}

/**
 * Ліміт запитів: не більше `limit` за `windowSec` секунд для ключа (напр. "login:1.2.3.4").
 * Лічильник у Supabase (функція zv_hit із security.sql). Якщо функції ще немає — пропускаємо,
 * щоб сайт не ліг, але пишемо попередження в логи Vercel.
 */
export async function rateLimit(key, limit, windowSec) {
  try {
    const { data, error } = await sb.rpc('zv_hit', { p_key: String(key).slice(0, 200), p_limit: limit, p_window: windowSec });
    if (error) { console.warn('[rateLimit] run security.sql:', error.message); return true; }
    return data !== false;
  } catch (e) { console.warn('[rateLimit]', e); return true; }
}

/** Відповідь 429, якщо ліміт перевищено. Повертає true, якщо запит треба зупинити. */
export async function limited(req, res, name, limit, windowSec) {
  const ok = await rateLimit(`${name}:${clientIp(req)}`, limit, windowSec);
  if (!ok) { res.setHeader('Retry-After', String(windowSec)); res.status(429).json({ error: 'too_many_requests', reason: 'too_many_requests' }); }
  return !ok;
}

/** Помилки бази не віддаємо клієнту (там назви таблиць і колонок) — лише в логи. */
export function dbFail(res, where, error) {
  console.error(`[${where}]`, error && error.message ? error.message : error);
  return res.status(500).json({ error: 'server_error', reason: 'error' });
}
