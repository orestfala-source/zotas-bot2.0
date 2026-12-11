import { createClient } from '@supabase/supabase-js';
import { walletOwner, mergeWallets } from './wallet.js';

/* =====================================================================
 * КОСМЕТИКА НА АКАУНТ: крила / рюкзаки / шапки / плащі.
 * Власник — акаунт (user_id). Купівля за монети ZC, безкоштовні слоти
 * доступні всім. Одягається на САЙТІ (zv_account_wear) за ніком MC з
 * профілю; мод лише рендерить те, що записано в zv_player_cosmetics.
 * ===================================================================== */
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const SLOTS = ['cape', 'hat', 'wings', 'pet', 'backpack'];

export async function cosmeticAction(action, body, buyer, res) {
  if (!buyer || !buyer.uid) return res.status(401).json({ error: 'need_account' });

  if (action === 'cosmetic_owned') {
    const [{ data: ids }, { data: worn }, { data: prof }] = await Promise.all([
      sb.rpc('zv_account_cosmetics_owned', { p_uid: buyer.uid }),
      sb.rpc('zv_account_worn', { p_uid: buyer.uid }),
      sb.from('zv_profiles').select('mc_nick').eq('user_id', buyer.uid).maybeSingle(),
    ]);
    return res.json({
      ids: Array.isArray(ids) ? ids : [],
      worn: worn && typeof worn === 'object' ? worn : {},
      nickname: (prof && prof.mc_nick) || null,
    });
  }

  if (action === 'cosmetic_buy') {
    const id = String(body.id || '').trim();
    if (!/^[A-Za-z0-9_]{1,40}$/.test(id)) return res.status(400).json({ error: 'bad_item' });
    await mergeWallets(buyer);
    const { data, error } = await sb.rpc('zv_account_cosmetic_buy', {
      p_uid: buyer.uid,
      p_owner: walletOwner(buyer),
      p_cosmetic_id: id,
    });
    if (error) throw error;
    return data && data.ok
      ? res.json(data)
      : res.status(400).json({ error: (data && data.error) || 'error', price: data && data.price });
  }

  if (action === 'cosmetic_wear') {
    const id = body.id ? String(body.id).trim() : null;
    const slot = String(body.slot || '').trim();
    if (!SLOTS.includes(slot)) return res.status(400).json({ error: 'bad_slot' });
    if (id && !/^[A-Za-z0-9_]{1,40}$/.test(id)) return res.status(400).json({ error: 'bad_item' });
    const { data, error } = await sb.rpc('zv_account_wear', {
      p_uid: buyer.uid,
      p_slot: slot,
      p_cosmetic_id: id,
    });
    if (error) throw error;
    return data && data.ok
      ? res.json(data)
      : res.status(400).json({ error: (data && data.error) || 'error' });
  }

  return res.status(400).json({ error: 'bad_action' });
}
