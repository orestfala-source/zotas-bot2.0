import { createClient } from '@supabase/supabase-js';

// Валюта по языку интерфейса
export const CURRENCY_BY_LANG = { ru: 'RUB', uk: 'UAH', en: 'USD', pl: 'PLN' };

// Ціни за замовчуванням. Адмін змінює їх в адмінці (таблиця zv_settings, settings.sql),
// тоді діють збережені значення. beta: безстроковий тариф з раннім доступом (ключ ZB-).
export const PRICE_TABLE = {
  RUB: { 30: 150, 60: 250, 90: 400, 180: 555, 0: 900, beta: 1500 },
  UAH: { 30: 79, 60: 129, 90: 199, 180: 289, 0: 459, beta: 769 },
  USD: { 30: 1.99, 60: 3.49, 90: 4.99, 180: 6.99, 0: 11.99, beta: 19.99 },
  PLN: { 30: 6.99, 60: 11.99, 90: 18.99, 180: 25.99, 0: 41.99, beta: 69.99 },
};
export const TARIFFS = ['30', '60', '90', '180', '0', 'beta'];
export const CURRENCIES = ['RUB', 'UAH', 'USD', 'PLN'];
// скільки відсотків ціни ключа отримуєш монетами, якщо продаєш (а не активуєш) ключ
export const DEFAULT_KEY_SELL_PERCENT = 50;

let cache = null, cacheAt = 0;
let sb = null;
const db = () => (sb ||= createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY));

/** Очищає і перевіряє таблицю цін (від адміна). null — якщо щось не так. */
export function cleanPriceTable(input) {
  if (!input || typeof input !== 'object') return null;
  const out = {};
  for (const cur of CURRENCIES) {
    const row = input[cur];
    if (!row || typeof row !== 'object') return null;
    out[cur] = {};
    for (const t of TARIFFS) {
      const v = Number(row[t]);
      if (!Number.isFinite(v) || v <= 0 || v > 1000000) return null;
      out[cur][t] = cur === 'RUB' ? Math.round(v) : Math.round(v * 100) / 100;
    }
  }
  return out;
}

/** Налаштування з бази (кеш 20 с). Якщо таблиці ще нема — значення за замовчуванням. */
export async function getSettings(force) {
  if (!force && cache && Date.now() - cacheAt < 20000) return cache;
  const out = { prices: PRICE_TABLE, key_sell_percent: DEFAULT_KEY_SELL_PERCENT };
  try {
    const { data, error } = await db().from('zv_settings').select('key, value').in('key', ['prices', 'key_sell_percent']);
    if (!error) {
      for (const r of data || []) {
        if (r.key === 'prices') { const p = cleanPriceTable(r.value); if (p) out.prices = p; }
        if (r.key === 'key_sell_percent') {
          const n = Number(r.value);
          if (Number.isFinite(n) && n >= 0 && n <= 100) out.key_sell_percent = n;
        }
      }
    }
  } catch {}
  cache = out; cacheAt = Date.now();
  return out;
}

export async function getPriceTable() {
  return (await getSettings()).prices;
}

export async function saveSetting(key, value, by) {
  const { error } = await db().from('zv_settings').upsert({ key, value, updated_by: by || null, updated_at: new Date().toISOString() });
  if (error) throw error;
  cache = null;
}
