import { createClient } from '@supabase/supabase-js';
import { walletOwner, mergeWallets } from './wallet.js';
import { getPriceTable } from './pricing.js';

// ціна скидання HWID = підписка на 30 днів (у монетах, 1 ZC = 1 ₽)
export const HWID_PRICE = async () => Number((await getPriceTable()).RUB[30]);

/* =====================================================================
 * БІРЖА: покупка платних конфігів / ресурс-паків за монети ZC.
 * 80 % ціни — автору (zv_author_earnings), 20 % — сайту. Усе атомарно в базі (market.sql).
 * Файли платних паків лежать у приватному сховищі; посилання (10 хв) видає тільки сервер
 * і тільки тому, хто купив (або якщо пак безкоштовний).
 * ===================================================================== */
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const ownersOf = (buyer) => [buyer.uid ? `acc:${buyer.uid}` : null, buyer.tg ? `tg:${buyer.tg.id}` : null].filter(Boolean);

async function buyerNames(buyer) {
  const names = [];
  if (buyer.tg && buyer.tg.username) names.push(buyer.tg.username);
  if (buyer.uid) {
    try { const { data } = await sb.from('zv_profiles').select('tg_username').eq('user_id', buyer.uid).maybeSingle(); if (data && data.tg_username) names.push(data.tg_username); } catch {}
  }
  return names;
}

async function owns(owners, item) {
  if (!item) return false;
  if (Number(item.price) === 0) return true;
  if (!owners.length) return false;
  const { data } = await sb.from('zv_author_purchases').select('item_id').eq('item_id', item.id).in('owner', owners).limit(1);
  return !!(data && data.length);
}

async function signedPack(item) {
  if (!item || item.kind !== 'resourcepack' || !item.file_path) return null;
  const { data, error } = await sb.storage.from('author-packs').createSignedUrl(item.file_path, 600, { download: `${String(item.title || 'pack').replace(/[^\w.-]+/g, '_').slice(0, 40)}.zip` });
  return error || !data ? null : data.signedUrl;
}

const getItem = async (id) => {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return null;
  const { data } = await sb.from('zv_author_items').select('id, kind, title, price, status, file_path, author').eq('id', n).maybeSingle();
  return data && data.status === 'published' ? data : null;
};

/** Лаунчер: ключ + ПК → тимчасове посилання на пак (тільки безкоштовний або куплений власником ключа). */
export async function launcherPackUrl(body, res) {
  const key = String(body.key || '').trim().toUpperCase().slice(0, 40), hwid = String(body.hwid || '').slice(0, 128);
  const { data: st } = await sb.rpc('zv_check_license', { p_key: key, p_hwid: hwid });
  if (!st || !st.ok) return res.status(401).json({ error: 'license' });
  const { data: lic } = await sb.from('licenses').select('user_id, tg_id').eq('key_string', key).maybeSingle();
  const owners = [lic && lic.user_id ? `acc:${lic.user_id}` : null, lic && lic.tg_id ? `tg:${lic.tg_id}` : null].filter(Boolean);
  const item = await getItem(body.id);
  if (!(await owns(owners, item))) return res.status(403).json({ error: 'not_bought' });
  const url = await signedPack(item);
  return url ? res.json({ url }) : res.status(404).json({ error: 'no_file' });
}

/** Лаунчер: ключ + ПК → тимчасове (90 с) посилання на jar моду + його SHA-256.
 *  Jar лежить у приватному сховищі mod-files; без дійсного ключа посилання не видається. */
export async function launcherModUrl(body, res, ip) {
  const key = String(body.key || '').trim().toUpperCase().slice(0, 40), hwid = String(body.hwid || '').slice(0, 128);
  const channel = body.channel === 'beta' ? 'beta' : 'release';
  // автобан: забанений ПК або IP не отримує jar (HWID також відсікає перевірка ключа нижче)
  try {
    const { data: banned } = await sb.rpc('zv_is_banned', { p_hwid: hwid || null, p_ip: ip || null });
    if (banned) return res.status(403).json({ error: 'banned' });
  } catch { /* таблиці бана ще немає — пропускаємо */ }
  const { data: st } = await sb.rpc('zv_check_license', { p_key: key, p_hwid: hwid });
  if (!st || !st.ok) return res.status(401).json({ error: 'license' });
  let { data: rel } = await sb.from('zv_mod_release').select('version, storage_path, sha256, size').eq('channel', channel).maybeSingle();
  if (!rel && channel !== 'release') ({ data: rel } = await sb.from('zv_mod_release').select('version, storage_path, sha256, size').eq('channel', 'release').maybeSingle());
  if (!rel || !rel.storage_path) return res.status(404).json({ error: 'no_build' });
  const { data, error } = await sb.storage.from('mod-files').createSignedUrl(rel.storage_path, 90);
  if (error || !data) return res.status(404).json({ error: 'no_file' });
  return res.json({ url: data.signedUrl, sha256: String(rel.sha256 || '').toLowerCase(), size: Number(rel.size) || 0, version: rel.version });
}

export async function marketAction(action, body, buyer, res) {
  if (action === 'item_buy') {
    await mergeWallets(buyer);
    const { data, error } = await sb.rpc('zv_buy_item', { p_owner: walletOwner(buyer), p_item: Number(body.id) || 0, p_buyer_names: await buyerNames(buyer) });
    if (error) {
      if (String(error.message).includes('already_bought')) return res.status(400).json({ error: 'already_bought' });
      throw error;
    }
    return data && data.ok ? res.json(data) : res.status(400).json({ error: (data && data.error) || 'error', price: data && data.price });
  }
  if (action === 'my_items') {
    const owners = ownersOf(buyer);
    const { data } = await sb.from('zv_author_purchases').select('item_id').in('owner', owners).limit(1000);
    return res.json({ items: [...new Set((data || []).map(x => x.item_id))] });
  }
  if (action === 'pack_download') {
    const item = await getItem(body.id);
    if (!(await owns(ownersOf(buyer), item))) return res.status(403).json({ error: 'not_bought' });
    const url = await signedPack(item);
    return url ? res.json({ url }) : res.status(404).json({ error: 'no_file' });
  }
  if (action === 'hwid_reset') {
    // скинути привʼязку до ПК можна тільки у свого ключа; платно — як підписка на 30 днів
    const key = String(body.key || '').trim().toUpperCase().slice(0, 40);
    const { data: lic } = await sb.from('licenses').select('key_string, user_id, email, tg_id, status').eq('key_string', key).maybeSingle();
    const mine = lic && lic.status === 'active' && (
      (buyer.uid && (lic.user_id === buyer.uid || (buyer.email && String(lic.email || '').toLowerCase() === buyer.email))) ||
      (buyer.tg && String(lic.tg_id) === String(buyer.tg.id)));
    if (!mine) return res.status(404).json({ error: 'not_found' });
    await mergeWallets(buyer);
    const price = await HWID_PRICE();
    const { data, error } = await sb.rpc('zv_hwid_reset_paid', { p_key: key, p_owner: walletOwner(buyer), p_price: price });
    if (error) throw error;
    return data && data.ok ? res.json(data) : res.status(400).json({ error: data && data.error, price });
  }
  return res.status(400).json({ error: 'bad_action' });
}
