import { limited } from '../lib/security.js';
import { resolveBuyer } from '../lib/account.js';
import { findPromo } from '../lib/promo.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  // перебір промокодів
  if (await limited(req, res, 'promo', 15, 600)) return;
  const code = String(req.body?.code || '').trim().toUpperCase().slice(0, 32);
  if (!code) return res.json({ valid: false });
  // особисті коди (адвент-календар) перевіряються з урахуванням власника
  const buyer = await resolveBuyer(req.body).catch(() => null);
  const p = await findPromo(code, buyer);
  if (!p) return res.json({ valid: false });
  res.json({ valid: true, code: p.code, discount_percent: p.discount_percent, expires_at: p.expires_at });
}
