import { createClient } from '@supabase/supabase-js';
import { getPriceTable, getSettings } from './pricing.js';
import { generateKey } from './keys.js';

/* =====================================================================
 * МОНЕТИ ZONTAS (ZC). 1 ZC = 1 ₽. Тратяться тільки на сайті.
 * Звідки: якщо в тебе вже є активний ключ і ти активуєш ще один — він
 * не «згорає», а перетворюється на монети за його ціною.
 * Усі зміни балансу — атомарні функції в базі (wallet_authors.sql).
 * ===================================================================== */
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

export const walletOwner = (buyer) => buyer.uid ? `acc:${buyer.uid}` : (buyer.tg ? `tg:${buyer.tg.id}` : null);

/** Вартість ключа в монетах = його ціна в рублях (нестандартний строк — пропорційно, не дорожче «Назавжди»). */
export function keyValue(lic, table) {
  const RUB = table.RUB;
  if (lic.channel === 'beta') return RUB.beta;
  const d = Number(lic.tariff_days);
  if (d === 0) return RUB[0];
  if (RUB[d]) return RUB[d];
  if (!d || d < 0) return 0;
  return Math.min(RUB[0], Math.round((RUB[30] / 30) * d));
}

/** Чи є в покупця інший активний (вже активований і не прострочений) ключ. */
export async function hasOtherActiveKey(buyer, exceptKey) {
  const now = Date.now();
  const alive = (rows) => (rows || []).some(k => k.key_string !== exceptKey && k.activated_at && (!k.expires_at || new Date(k.expires_at).getTime() > now));
  const cols = 'key_string, activated_at, expires_at';
  if (buyer.uid) {
    const email = String(buyer.email || '').replace(/[,()]/g, '');
    const { data } = await sb.from('licenses').select(cols).eq('status', 'active').or(`user_id.eq.${buyer.uid}${email ? `,email.eq.${email}` : ''}`);
    if (alive(data)) return true;
  }
  if (buyer.tg) {
    const { data } = await sb.from('licenses').select(cols).eq('status', 'active').eq('tg_id', buyer.tg.id);
    if (alive(data)) return true;
  }
  return false;
}

/** Акаунт + Telegram разом: монети з Telegram-гаманця переїжджають на акаунт. */
export async function mergeWallets(buyer) {
  if (buyer.uid && buyer.tg) {
    try { await sb.rpc('zv_wallet_merge', { p_from: `tg:${buyer.tg.id}`, p_to: `acc:${buyer.uid}` }); } catch {}
  }
}

/** Скільки монет дадуть за продаж ключа: відсоток від ціни (за замовчуванням 50 %). */
export async function keySellAmount(lic) {
  const st = await getSettings();
  return Math.floor(keyValue(lic, st.prices) * st.key_sell_percent / 100);
}

/** Продаж ключа сайту: ключ стає недійсним, на баланс — keySellAmount монет. */
export async function redeemKey(lic, buyer) {
  const owner = walletOwner(buyer);
  const amount = await keySellAmount(lic);
  if (amount <= 0) return { ok: false, error: 'bad_amount' };
  const { data, error } = await sb.rpc('zv_wallet_redeem', { p_key: lic.key_string, p_owner: owner, p_uid: buyer.uid || null, p_amount: amount });
  if (error) throw error;
  return data;
}

export async function walletInfo(buyer) {
  await mergeWallets(buyer);
  const owner = walletOwner(buyer);
  const [{ data: w }, { data: tx }] = await Promise.all([
    sb.from('zv_wallet').select('balance').eq('owner', owner).maybeSingle(),
    sb.from('zv_wallet_tx').select('amount, kind, ref, created_at').eq('owner', owner).order('id', { ascending: false }).limit(15),
  ]);
  // ключі в історії показуємо замаскованими
  const mask = (r) => r && /^Z[A-Z]-/.test(r) ? `${r.slice(0, 7)}…${r.slice(-4)}` : r;
  return { balance: Number((w && w.balance) || 0), tx: (tx || []).map(t => ({ ...t, ref: mask(t.ref) })) };
}

/** Купівля ключа за монети. Спершу атомарно списуємо, потім створюємо ключ; якщо ключ не створився — повертаємо монети. */
export async function buyWithCoins(buyer, tariffId, promo) {
  const id = String(tariffId ?? '');
  const PRICE_TABLE = await getPriceTable();
  if (!Object.hasOwn(PRICE_TABLE.RUB, id)) return { error: 'bad_tariff' };
  let discount = 0, promoCode = null;
  if (promo) {
    const { data } = await sb.from('promo_codes').select('code, discount_percent, active').eq('code', String(promo).trim().toUpperCase().slice(0, 32)).maybeSingle();
    if (data && data.active) { discount = data.discount_percent; promoCode = data.code; }
  }
  const price = Math.max(1, Math.round(PRICE_TABLE.RUB[id] * (1 - discount / 100)));
  const owner = walletOwner(buyer);
  await mergeWallets(buyer);
  const { data: sp, error } = await sb.rpc('zv_wallet_spend', { p_owner: owner, p_amount: price, p_ref: `tariff:${id}` });
  if (error) throw error;
  if (!sp || !sp.ok) return { error: (sp && sp.error) || 'not_enough', price };

  const isBeta = id === 'beta';
  const key = generateKey(isBeta ? 'ZB' : 'ZV');
  const tg = buyer.tg || {};
  const { error: insErr } = await sb.from('licenses').insert({
    key_string: key, status: 'active', source: 'coins', channel: isBeta ? 'beta' : 'stable',
    tariff_days: isBeta ? 0 : Number(id), expires_at: null, activated_at: null,
    user_id: buyer.uid || null, email: buyer.email || null, tg_id: tg.id ?? null, tg_username: tg.username || null,
    promo_code: promoCode, issued_by: 'coins',
  });
  if (insErr) {
    await sb.rpc('zv_wallet_refund', { p_owner: owner, p_amount: price, p_ref: `tariff:${id}` });
    throw insErr;
  }
  return { key, price, balance: sp.balance };
}
