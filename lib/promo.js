import { createClient } from '@supabase/supabase-js';
import { walletOwner } from './wallet.js';

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

/**
 * Перевірка промокоду. Особисті коди з адвент-календаря мають строк дії
 * (expires_at) і власника (owner) — ними може скористатися тільки той, хто їх відкрив.
 * select('*'): працює і до запуску advent.sql (колонок ще немає — це звичайні коди).
 */
export async function findPromo(rawCode, buyer) {
  const code = String(rawCode || '').trim().toUpperCase().slice(0, 32);
  if (!code) return null;
  const { data } = await sb.from('promo_codes').select('*').eq('code', code).maybeSingle();
  if (!data || !data.active) return null;
  if (data.expires_at && new Date(data.expires_at).getTime() <= Date.now()) return null;
  if (data.owner && (!buyer || walletOwner(buyer) !== data.owner)) return null;
  return { code: data.code, discount_percent: Number(data.discount_percent) || 0, expires_at: data.expires_at || null, personal: !!data.owner };
}

/* ---------- адвент-календар ---------- */
export function kyivToday() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(new Date()).map(x => [x.type, x.value]));
  return { year: +p.year, month: +p.month, day: +p.day };
}
export async function adventState(buyer) {
  const t = kyivToday();
  const owner = walletOwner(buyer);
  const { data, error } = await sb.from('zv_advent').select('day, kind, amount, promo_code, expires_at, opened_at')
    .eq('owner', owner).eq('season', t.year).order('day');
  if (error) throw error;
  return { season: t.year, month: t.month, today: t.day, opened: data || [] };
}
export async function adventOpen(buyer, day) {
  const { data, error } = await sb.rpc('zv_advent_open', { p_owner: walletOwner(buyer), p_day: Math.floor(Number(day)) || 0 });
  if (error) throw error;
  return data;
}
