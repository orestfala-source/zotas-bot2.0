import { createClient } from '@supabase/supabase-js';
import { walletOwner } from './wallet.js';

/* =====================================================================
 * ПІДПИСКИ НА АКАУНТ + ЩОДЕННІ КАРТКИ.
 * Підписка живе в zv_subscriptions (user_id) і тримає прихований license-рядок,
 * який лаунчер підхоплює після логіну. Картки — 3 на день (zv_daily_cards).
 * Уся логіка нагород — у базі (subscriptions-cards.sql).
 * ===================================================================== */
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

export const cardsOwner = (buyer) => walletOwner(buyer);

const EMPTY = { ok: true, active: false, status: 'none', forever: false, days_left: 0, key: null };

/** Стан підписки акаунта. */
export async function subscriptionState(buyer) {
  if (!buyer) return { ...EMPTY, status: 'need_login' };
  if (!buyer.uid) return { ...EMPTY, status: 'no_account' };
  try { await sb.rpc('zv_subscription_sweep'); } catch { /* не критично */ }
  const { data } = await sb.rpc('zv_subscription_state', { p_uid: buyer.uid });
  return data || { ...EMPTY };
}

/** Видати / продовжити підписку (ідемпотентно за invoice або key). */
export async function grantSubscription({ uid, channel = 'stable', days = 30, invoice = null, key = null, source = 'payment' }) {
  if (!uid) return null;
  const { data, error } = await sb.rpc('zv_subscription_grant', {
    p_uid: uid,
    p_channel: channel,
    p_days: Number(days) || 0,
    p_invoice: invoice ? String(invoice) : null,
    p_key: key ? String(key).toUpperCase() : null,
    p_source: source,
  });
  if (error) throw error;
  return data;
}

/** Стан карток на сьогодні. */
export async function cardsState(buyer) {
  const owner = cardsOwner(buyer);
  if (!owner) return { ok: false, error: 'need_login', opened: 0, remaining: 0, rewards: [] };
  const { data } = await sb.rpc('zv_card_state', { p_owner: owner });
  return data || { ok: true, opened: 0, remaining: 3, rewards: [] };
}

/** Відкрити картку (3/день). */
export async function cardsOpen(buyer) {
  const owner = cardsOwner(buyer);
  if (!owner) return { ok: false, error: 'need_login' };
  const { data, error } = await sb.rpc('zv_card_open', { p_owner: owner });
  if (error) throw error;
  return data || { ok: false, error: 'error' };
}

/**
 * Ключі, куплені поза сайтом (FanPay тощо), теж дають підписку.
 * Рахунки CryptoBot уже видали підписку за invoice_id, тому ключі
 * з invoice_id пропускаємо, щоб не подвоїти строк.
 */
export async function syncSubscriptionsFromKeys(buyer) {
  if (!buyer || !buyer.uid) return;
  try {
    const { data } = await sb.from('licenses')
      .select('key_string, channel, tariff_days, status, expires_at')
      .eq('user_id', buyer.uid).eq('status', 'active')
      .neq('source', 'subscription').is('invoice_id', null);
    for (const l of data || []) {
      if (l.expires_at && new Date(l.expires_at).getTime() <= Date.now()) continue;
      const raw = Number(l.tariff_days);
      const days = l.channel === 'beta' ? 0
        : (Number.isFinite(raw) && raw > 0 ? raw : (raw === 0 ? 0 : 30));
      try {
        await grantSubscription({
          uid: buyer.uid,
          channel: l.channel === 'beta' ? 'beta' : 'stable',
          days,
          key: l.key_string,
          source: 'key',
        });
      } catch { /* повторна видача — не критично */ }
    }
  } catch { /* таблиці ще може не бути */ }
}
