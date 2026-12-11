import { createClient } from '@supabase/supabase-js';
import { generateKey } from './keys.js';
import { grantSubscription } from './subscriptions.js';

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

export async function getInvoices(ids) {
  if (!ids.length) return [];
  const r = await fetch(`https://pay.crypt.bot/api/getInvoices?invoice_ids=${ids.map(encodeURIComponent).join(',')}`, {
    headers: { 'Crypto-Pay-API-Token': process.env.CRYPTOBOT_TOKEN },
  });
  const json = await r.json();
  return (json.result && json.result.items) || [];
}

export function parsePayload(inv) {
  try { return JSON.parse(inv.payload || '{}') || {}; } catch { return {}; }
}

/** Чи належить рахунок цьому покупцю (Telegram або акаунт сайту). */
export function ownsInvoice(payload, buyer) {
  if (!buyer) return false;
  if (buyer.tg && payload.tg_id != null && String(payload.tg_id) === String(buyer.tg.id)) return true;
  if (buyer.uid && payload.uid && String(payload.uid) === String(buyer.uid)) return true;
  return false;
}

/**
 * Видає ключ за оплачений рахунок РІВНО ОДИН раз.
 * Унікальний індекс licenses(invoice_id) (security.sql) не дає створити другий ключ,
 * навіть якщо прийде 10 одночасних перевірок.
 */
export async function finalizeInvoice(inv) {
  const invoiceId = String(inv.invoice_id);
  const pl = parsePayload(inv);
  if (pl.type === 'topup') {
    // поповнення монет: zv_wallet_topup зараховує рівно один раз на рахунок
    const coins = Math.floor(Number(pl.coins));
    const { data, error } = await sb.rpc('zv_wallet_topup', { p_owner: String(pl.owner), p_amount: coins, p_invoice: invoiceId });
    if (error) throw error;
    try { await sb.from('zv_invoices').update({ status: 'paid' }).eq('invoice_id', invoiceId); } catch {}
    return { topup: true, coins, balance: data && data.balance };
  }
  const payload = parsePayload(inv);
  const isBeta = payload.tariffId === 'beta';

  // Оплата = підписка на акаунт (прив'язана до user_id), а не лише ключ.
  // Ідемпотентно: повторна перевірка того ж рахунку нічого не додає.
  if (payload.uid) {
    const rawDays = Number(payload.tariffId);
    const days = (isBeta || payload.tariffId === '0') ? 0
      : (Number.isFinite(rawDays) && rawDays > 0 ? rawDays : 30);
    try {
      await grantSubscription({
        uid: payload.uid,
        channel: isBeta ? 'beta' : 'stable',
        days,
        invoice: invoiceId,
        source: 'payment',
      });
    } catch (e) { console.warn('[subscription grant]', e); }
  }

  const { data: existing } = await sb.from('licenses').select('key_string').eq('invoice_id', invoiceId).maybeSingle();
  if (existing) return existing.key_string;
  const key = generateKey(isBeta ? 'ZB' : 'ZV');
  const { error } = await sb.from('licenses').insert({
    key_string: key,
    status: 'active',
    source: 'payment',
    channel: isBeta ? 'beta' : 'stable',
    expires_at: null,           // строк почнеться при активації ключа
    activated_at: null,
    invoice_id: invoiceId,
    user_id: payload.uid ?? null,
    email: payload.email ?? null,
    tg_id: payload.tg_id ?? null,
    tg_username: payload.tg_username ?? null,
    tg_name: payload.tg_name ?? null,
    tariff_days: isBeta ? 0 : Number(payload.tariffId),
    amount: payload.amount ?? null,
    currency: payload.currency ?? 'RUB',
    promo_code: payload.promo ?? null,
  });
  if (error) {
    // хтось паралельно вже видав ключ за цей рахунок — віддаємо його
    const { data: again } = await sb.from('licenses').select('key_string').eq('invoice_id', invoiceId).maybeSingle();
    if (again) return again.key_string;
    throw error;
  }
  try { await sb.from('zv_invoices').update({ status: 'paid' }).eq('invoice_id', invoiceId); } catch {}
  return key;
}

/** Запам'ятати рахунок: якщо покупець закрив сайт до оплати, ключ видасться при наступному вході. */
export async function rememberInvoice(invoiceId, buyer) {
  try {
    await sb.from('zv_invoices').insert({
      invoice_id: String(invoiceId),
      tg_id: buyer.tg ? buyer.tg.id : null,
      user_id: buyer.uid || null,
      status: 'active',
    });
  } catch (e) { console.warn('[zv_invoices]', e); }
}

/** Видати ключі за рахунки покупця, які оплачені, але ще не оброблені (до 2 діб). */
export async function finalizePending(buyer) {
  try {
    const since = new Date(Date.now() - 2 * 864e5).toISOString();
    let q = sb.from('zv_invoices').select('invoice_id').eq('status', 'active').gt('created_at', since).limit(10);
    if (buyer.tg && buyer.uid) q = q.or(`tg_id.eq.${Number(buyer.tg.id)},user_id.eq.${buyer.uid}`);
    else if (buyer.tg) q = q.eq('tg_id', buyer.tg.id);
    else q = q.eq('user_id', buyer.uid);
    const { data, error } = await q;
    if (error || !data || !data.length) return;
    const items = await getInvoices(data.map(r => r.invoice_id));
    for (const inv of items) {
      if (inv.status === 'paid' && ownsInvoice(parsePayload(inv), buyer)) await finalizeInvoice(inv);
      else if (inv.status === 'expired') await sb.from('zv_invoices').update({ status: 'expired' }).eq('invoice_id', String(inv.invoice_id));
    }
  } catch (e) { console.warn('[finalizePending]', e); }
}
