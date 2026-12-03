import { createClient } from '@supabase/supabase-js';
import { walletOwner, mergeWallets } from './wallet.js';

/* =====================================================================
 * МАРКЕТ КОСМЕТИКИ: крила / рюкзаки / шапки.
 * Косметика купується за монети ZC і назавжди прив'язується до ключа
 * (zv_cosmetic_owners.key_string). Мод бачить тільки куплене для свого ключа.
 * ===================================================================== */
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const alive = (k) => k && k.status === 'active' && (!k.expires_at || new Date(k.expires_at).getTime() > Date.now());

/** Усі активні ключі покупця (акаунт сайту + Telegram). */
async function buyerKeys(buyer) {
  const cols = 'key_string, nickname, status, expires_at, user_id, email, tg_id';
  const out = new Map();
  if (buyer.uid) {
    const email = String(buyer.email || '').replace(/[,()]/g, '');
    const filter = `user_id.eq.${buyer.uid}${email ? `,email.eq.${email}` : ''}`;
    const { data } = await sb.from('licenses').select(cols).or(filter).eq('status', 'active');
    (data || []).forEach(k => out.set(k.key_string, k));
  }
  if (buyer.tg && buyer.tg.id) {
    const { data } = await sb.from('licenses').select(cols).eq('tg_id', buyer.tg.id).eq('status', 'active');
    (data || []).forEach(k => out.set(k.key_string, k));
  }
  return [...out.values()].filter(alive).sort((a, b) => String(a.key_string).localeCompare(String(b.key_string)));
}

export async function cosmeticAction(action, body, buyer, res) {
  const keys = await buyerKeys(buyer);

  if (action === 'cosmetic_owned') {
    const requested = String(body.key || '').trim().toUpperCase();
    const key = (requested && keys.find(k => k.key_string === requested)?.key_string) || keys[0]?.key_string || null;
    let ids = [];
    if (key) {
      const { data } = await sb.from('zv_cosmetic_owners').select('cosmetic_id').eq('key_string', key);
      ids = (data || []).map(x => x.cosmetic_id);
    }
    return res.json({
      key,
      ids,
      keys: keys.map(k => ({ key: k.key_string, nickname: k.nickname || null })),
    });
  }

  if (action === 'cosmetic_buy') {
    const key = String(body.key || '').trim().toUpperCase().slice(0, 64);
    const id = String(body.id || '').trim();
    if (!keys.some(k => k.key_string === key)) return res.status(404).json({ error: 'not_found' });
    if (!/^wear_\d{1,6}$/.test(id)) return res.status(400).json({ error: 'bad_item' });
    await mergeWallets(buyer);
    const { data, error } = await sb.rpc('zv_cosmetic_buy', {
      p_key: key,
      p_cosmetic_id: id,
      p_owner: walletOwner(buyer),
    });
    if (error) throw error;
    return data && data.ok
      ? res.json(data)
      : res.status(400).json({ error: (data && data.error) || 'error', price: data && data.price });
  }

  return res.status(400).json({ error: 'bad_action' });
}
