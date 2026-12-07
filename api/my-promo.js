import { createClient } from '@supabase/supabase-js';
import { isAdmin } from '../lib/telegram.js';
import { resolveBuyer, resolveStaff } from '../lib/account.js';

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const norm = (s) => String(s || '').trim().replace(/^@/, '').toLowerCase();

/**
 * Что доступно текущему пользователю в кабинете:
 * - admin  — управление промокодами и выручкой;
 * - owner  — есть свой активный промокод (доступ к «Заработку»);
 * - promos — коды, привязанные к этому пользователю.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  let staff = null, buyer = null;
  try { staff = await resolveStaff(req.body); } catch {}
  try { buyer = await resolveBuyer(req.body); } catch {}

  const admin = !!(staff && isAdmin(staff));
  const uid = (buyer && buyer.uid) || (staff && String(staff.id || '').startsWith('acc:') ? String(staff.id).slice(4) : null);
  const names = new Set();
  if (buyer && buyer.tg && buyer.tg.username) names.add(norm(buyer.tg.username));
  if (buyer && buyer.email) names.add(norm(buyer.email));

  if (uid) {
    try {
      const { data: prof } = await sb.from('zv_profiles')
        .select('username, tg_username, email').eq('user_id', uid).maybeSingle();
      if (prof) {
        names.add(norm(prof.username));
        names.add(norm(prof.tg_username));
        names.add(norm(prof.email));
      }
    } catch {}
  }

  let promos = [];
  try {
    const { data } = await sb.from('promo_codes').select('*').eq('active', true);
    promos = data || [];
  } catch {}

  const owned = promos.filter(p => {
    if (p.owner_uid && uid && String(p.owner_uid) === String(uid)) return true;
    if (p.owner_username && uid && String(p.owner_username) === String(uid)) return true;
    return p.owner_username && names.has(norm(p.owner_username));
  });

  res.json({
    admin,
    owner: owned.length > 0,
    promos: owned.map(p => ({ code: p.code, discount_percent: Number(p.discount_percent) || 0 })),
  });
}
