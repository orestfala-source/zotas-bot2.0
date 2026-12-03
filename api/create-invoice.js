import { createClient } from '@supabase/supabase-js';
import { resolveBuyer } from '../lib/account.js';
import { getPriceTable } from '../lib/pricing.js';
import { rememberInvoice } from '../lib/payments.js';
import { limited } from '../lib/security.js';

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  if (await limited(req, res, 'create-invoice', 20, 600)) return;
  const { tariffId: rawTariff, promo, currency: reqCurrency } = req.body || {};
  const tariffId = String(rawTariff ?? '');
  const buyer = await resolveBuyer(req.body);
  if (!buyer) return res.status(401).json({ error: 'need_login' });
  const user = buyer.kind === 'tg' ? buyer.tg : {};

  // ---------- поповнення балансу монет: сума на вибір (1 ZC = 1 ₽), оплата через CryptoBot ----------
  if (req.body?.topup !== undefined) {
    const coins = Math.floor(Number(req.body.topup));
    if (!Number.isFinite(coins) || coins < 50 || coins > 50000) return res.status(400).json({ error: 'bad_amount' });
    const owner = buyer.uid ? `acc:${buyer.uid}` : `tg:${user.id}`;
    const r = await fetch('https://pay.crypt.bot/api/createInvoice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Crypto-Pay-API-Token': process.env.CRYPTOBOT_TOKEN },
      body: JSON.stringify({
        currency_type: 'fiat', fiat: 'RUB', amount: String(coins),
        description: `Zontas Visuals — поповнення ${coins} ZC`,
        payload: JSON.stringify({ type: 'topup', coins, owner, uid: buyer.uid || null, tg_id: user.id ?? null }),
        expires_in: 1800,
      }),
    });
    const json = await r.json();
    if (!json.ok) { console.error('[topup]', json.error); return res.status(502).json({ error: 'CryptoBot error' }); }
    await rememberInvoice(json.result.invoice_id, buyer);
    return res.json({ invoice_id: json.result.invoice_id, pay_url: json.result.bot_invoice_url, coins });
  }

  const PRICE_TABLE = await getPriceTable();
  const currency = Object.hasOwn(PRICE_TABLE, String(reqCurrency)) ? String(reqCurrency) : 'RUB';
  const table = PRICE_TABLE[currency];
  // hasOwn, а не `in`: інакше tariffId="constructor" / "toString" проходить перевірку
  if (!Object.hasOwn(table, tariffId) || typeof table[tariffId] !== 'number') return res.status(400).json({ error: 'Неизвестный тариф' });

  let discount = 0;
  let promoCode = null;
  if (promo) {
    const code = String(promo).trim().toUpperCase().slice(0, 32);
    const { data } = await sb
      .from('promo_codes').select('code, discount_percent, active')
      .eq('code', code).maybeSingle();
    if (data && data.active) {
      promoCode = data.code;
      discount = data.discount_percent;
    }
  }

  const amount = +(table[tariffId] * (1 - discount / 100)).toFixed(2);
  // В аналитике все суммы храним в рублях, поэтому сохраняем рублёвый эквивалент
  const amountRub = +(PRICE_TABLE.RUB[tariffId] * (1 - discount / 100)).toFixed(2);

  const label = tariffId === 'beta' ? 'Beta (навсегда)' : tariffId !== '0' ? `${tariffId} дней` : 'Навсегда';

  const r = await fetch('https://pay.crypt.bot/api/createInvoice', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Crypto-Pay-API-Token': process.env.CRYPTOBOT_TOKEN,
    },
    body: JSON.stringify({
      currency_type: 'fiat',
      fiat: currency,
      amount: String(amount),
      description: `Zontas Visuals — ${label}`,
      payload: JSON.stringify({ uid: buyer.uid || null, email: buyer.email || null, tg_id: user.id ?? null, tg_username: user.username || null, tg_name: [user.first_name, user.last_name].filter(Boolean).join(' ').slice(0, 64) || null, tariffId, promo: promoCode, currency, amount: amountRub }),
      expires_in: 1800,
    }),
  });
  const json = await r.json();
  if (!json.ok) { console.error('[create-invoice]', json.error); return res.status(502).json({ error: 'CryptoBot error' }); }
  await rememberInvoice(json.result.invoice_id, buyer);

  res.json({ invoice_id: json.result.invoice_id, pay_url: json.result.bot_invoice_url });
}
