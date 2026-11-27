import { createClient } from '@supabase/supabase-js';
import { accountFromToken, resolveBuyer } from '../lib/account.js';
import { hasOtherActiveKey, keyValue, redeemKey, mergeWallets } from '../lib/wallet.js';
import { limited } from '../lib/security.js';

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function getLicense(key) {
  const { data } = await sb.from('licenses').select('*').eq('key_string', key).maybeSingle();
  return data;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  // перебір ключів: не більше 20 спроб за 10 хвилин з одного IP
  if (await limited(req, res, 'activate', 20, 600)) return;
  const key = String(req.body?.key || '').trim().toUpperCase().slice(0, 40);
  if (!key) return res.status(400).json({ valid: false, reason: 'no_key' });

  let lic = await getLicense(key);
  if (!lic || lic.status !== 'active') return res.json({ valid: false, reason: 'not_found' });

  const now = new Date();

  // У тебе вже є інший активний ключ, а цей ще не активований → він стає монетами ZC.
  // Без входу (Telegram або акаунт) зарахувати нікуди — тоді звичайна активація.
  if (!lic.activated_at && !lic.zv_hwid && lic.channel !== 'dev') {
    const buyer = await resolveBuyer(req.body);
    if (buyer && await hasOtherActiveKey(buyer, key)) {
      const coins = keyValue(lic);
      if (coins > 0) {
        if (!req.body?.convert) return res.json({ valid: false, reason: 'has_active', coins });
        await mergeWallets(buyer);
        const r = await redeemKey(lic, buyer);
        if (!r || !r.ok) return res.json({ valid: false, reason: (r && r.error) || 'convert_failed' });
        return res.json({ valid: false, converted: true, coins: r.amount, balance: r.balance });
      }
    }
  }

  // Таймер запускается при первой активации, а не при покупке
  if (!lic.activated_at) {
    const patch = { activated_at: now.toISOString() };
    if (lic.tariff_days !== null && lic.tariff_days !== undefined) {
      const days = Number(lic.tariff_days);
      patch.expires_at = days > 0 ? new Date(now.getTime() + days * 864e5).toISOString() : null;
    }
    // условие .is('activated_at', null) защищает от двойной активации при параллельных запросах
    await sb.from('licenses').update(patch).eq('key_string', key).is('activated_at', null);
    lic = await getLicense(key);
  }

  // увійшов на сайті — ключ привʼязується до акаунта і зʼявляється в «Моїх ключах»
  const acc = await accountFromToken(req.body?.accessToken);
  if (acc && !lic.user_id) {
    await sb.from('licenses').update({ user_id: acc.uid, email: lic.email || acc.email }).eq('key_string', key).is('user_id', null);
  }

  if (lic.expires_at && new Date(lic.expires_at) < now) {
    return res.json({ valid: false, reason: 'expired', expires_at: lic.expires_at });
  }

  res.json({
    valid: true,
    activated_at: lic.activated_at,
    expires_at: lic.expires_at,
    forever: !lic.expires_at,
    channel: lic.channel || 'stable',
  });
}
