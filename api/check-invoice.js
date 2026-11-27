import { resolveBuyer } from '../lib/account.js';
import { getInvoices, parsePayload, ownsInvoice, finalizeInvoice } from '../lib/payments.js';
import { limited } from '../lib/security.js';

/**
 * Перевірка оплати.
 * POST { invoice_id, initData | accessToken } — ключ віддається ТІЛЬКИ власнику рахунку.
 * Номери рахунків CryptoBot ідуть підряд, тому без перевірки власника будь-хто
 * міг би перебрати номери й забрати чужі ключі.
 */
export default async function handler(req, res) {
  if (await limited(req, res, 'invoice', 60, 60)) return;
  const body = req.method === 'POST' ? (req.body || {}) : {};
  const invoiceId = String(body.invoice_id || (req.query && req.query.invoice_id) || '').trim();
  if (!/^\d{1,15}$/.test(invoiceId)) return res.status(400).json({ error: 'bad_invoice_id' });

  const buyer = req.method === 'POST' ? await resolveBuyer(body) : null;
  if (!buyer) return res.status(401).json({ error: 'need_login' });

  let inv;
  try { [inv] = await getInvoices([invoiceId]); } catch { return res.status(502).json({ error: 'cryptobot_error' }); }
  // чужий рахунок виглядає так само, як неіснуючий
  if (!inv || !ownsInvoice(parsePayload(inv), buyer)) return res.status(404).json({ error: 'not_found' });
  if (inv.status !== 'paid') return res.json({ status: inv.status });

  try {
    const r = await finalizeInvoice(inv);
    if (r && r.topup) return res.json({ status: 'paid', topup: true, coins: r.coins });
    res.json({ status: 'paid', license_key: r });
  } catch (e) {
    console.error('[check-invoice]', e);
    res.status(500).json({ error: 'server_error' });
  }
}
