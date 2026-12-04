import { createClient } from '@supabase/supabase-js';
import { isAdmin, issueAdminToken } from '../lib/telegram.js';
import { resolveStaff } from '../lib/account.js';
import { generateKey } from '../lib/keys.js';
import { rateLimit, clientIp, dbFail } from '../lib/security.js';
import { giveawayAdmin, botStatus, botSetup } from '../lib/giveaway.js';
import { getSettings, saveSetting, cleanPriceTable } from '../lib/pricing.js';

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const VALID_DAYS = [1, 2, 3, 30, 60, 90, 180, 0];


const LIST_FIELDS = 'key_string, status, source, channel, tariff_days, activated_at, expires_at, created_at, tg_username, email, issued_by, amount, promo_code, zv_hwid';
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;

/**
 * Адмін-панель (одна функція, бо в папці api максимум 12 файлів).
 * action: login | generate (за замовчуванням) | list | update
 *         gw_list | gw_create | gw_message | gw_post | gw_draw | gw_cancel — розіграші
 *         bot_status | bot_setup — вебхук бота (з секретом)
 * Доступ: Telegram-адмін (initData) або веб-адмін (adminToken після login).
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const body = req.body || {};
  const action = String(body.action || 'generate');

  if (action === 'login') {
    // перебір пароля: 5 спроб за 15 хв з одного IP і 30 на всіх разом
    const ip = clientIp(req);
    const okIp = await rateLimit(`login:${ip}`, 5, 900);
    const okAll = await rateLimit('login:all', 30, 900);
    if (!okIp || !okAll) return res.status(429).json({ error: 'too_many_requests' });
    // невелика затримка проти перебору пароля
    await new Promise(r => setTimeout(r, 600));
    const token = issueAdminToken(body.password);
    if (!token) return res.status(401).json({ error: 'wrong_password' });
    return res.json({ token });
  }

  const user = await resolveStaff(body);
  if (!isAdmin(user)) return res.status(403).json({ error: 'Нет доступа' });
  const issuer = user.username || String(user.id);

  if (action === 'list') return list(body, res);
  if (action === 'cosmetics_list') return cosmeticsList(res);
  if (action === 'cosmetic_price_set') return cosmeticPriceSet(body, res);
  if (action === 'cosmetic_price_bulk') return cosmeticPriceBulk(body, res);
  if (action === 'settings_get') return res.json(await getSettings(true));
  if (action === 'settings_set') {
    try {
      if (body.prices !== undefined) {
        const p = cleanPriceTable(body.prices);
        if (!p) return res.status(400).json({ error: 'bad_prices' });
        await saveSetting('prices', p, issuer);
      }
      if (body.key_sell_percent !== undefined) {
        const n = Math.round(Number(body.key_sell_percent));
        if (!Number.isFinite(n) || n < 0 || n > 100) return res.status(400).json({ error: 'bad_percent' });
        await saveSetting('key_sell_percent', n, issuer);
      }
    } catch (e) { return dbFail(res, 'settings_set', e); }
    return res.json({ ok: true, ...(await getSettings(true)) });
  }
  if (action.startsWith('gw_')) return giveawayAdmin(action, body, res, issuer, user);
  if (action === 'payouts') return payouts(res);
  if (action === 'payout_mark') {
    const { data, error } = await sb.rpc('zv_payout_mark', { p_id: Number(body.id) || 0, p_status: String(body.status || ''), p_by: issuer });
    if (error) return dbFail(res, 'payout_mark', error);
    return data && data.ok ? payouts(res) : res.status(400).json({ error: (data && data.error) || 'error' });
  }
  if (action === 'bot_status' || action === 'bot_setup') {
    // вебхук ставимо на домен, з якого відкрита адмінка (там точно працює це API)
    const base = `https://${String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim()}`;
    if (action === 'bot_setup') { const r = await botSetup(base); if (!r.ok) return res.status(400).json({ error: r.error }); }
    return res.json(await botStatus(base));
  }
  if (action === 'mod_get') return modGet(res);
  if (action === 'mod_set') return modSet(body, res, issuer);
  if (action === 'tamper_list') return tamperList(body, res);
  if (action === 'ban_remove') return banRemove(body, res);
  if (action === 'news_list') return newsList(res);
  if (action === 'news_save') return newsSave(body, res, issuer);
  if (action === 'news_delete') return newsDelete(body, res);
  if (action === 'update') return update(body, res, issuer);
  return generate(body, res, issuer);
}

async function generate(body, res, issuer) {
  const raw = body.tariffId;
  const isBeta = raw === 'beta';
  const days = isBeta ? 0 : Number(raw);
  if (!isBeta && !VALID_DAYS.includes(days)) return res.status(400).json({ error: 'Неизвестный тариф' });

  // кому видаємо ключ (Telegram username без @), необов'язково
  // кому: @telegram або пошта акаунта сайту
  const rawFor = String(body.forUsername || '').trim();
  const forEmail = EMAIL_RE.test(rawFor) ? rawFor.toLowerCase() : null;
  const forUser = forEmail ? '' : rawFor.replace(/^@/, '');
  if (forUser && !/^[A-Za-z0-9_]{3,32}$/.test(forUser)) return res.status(400).json({ error: 'Невірний username або пошта' });

  const count = Math.min(50, Math.max(1, Number(body.count) || 1));
  const rows = Array.from({ length: count }, () => ({
    key_string: generateKey(isBeta ? 'ZB' : 'ZV'),
    status: 'active',
    source: 'admin',
    channel: isBeta ? 'beta' : 'stable',
    tariff_days: days,
    expires_at: null,          // срок почнеться при активації ключа
    activated_at: null,
    tg_username: forUser || null,
    email: forEmail,
    issued_by: issuer,
  }));
  const { error } = await sb.from('licenses').insert(rows);
  if (error) return dbFail(res, 'admin', error);
  const keys = rows.map(r => r.key_string);
  res.json({ key: keys[0], keys, for_username: forUser || forEmail || null });
}

async function list(body, res) {
  const q = String(body.q || '').trim().replace(/^@/, '').slice(0, 64);
  const filter = String(body.filter || 'all');
  let query = sb.from('licenses').select(LIST_FIELDS).order('created_at', { ascending: false }).limit(100);
  if (q) {
    const safe = q.replace(/[^A-Za-z0-9_@.\-+]/g, '');
    query = query.or(`key_string.ilike.%${safe}%,tg_username.ilike.%${safe}%,email.ilike.%${safe}%,promo_code.ilike.%${safe}%`);
  }
  const nowIso = new Date().toISOString();
  if (filter === 'active') query = query.eq('status', 'active').or(`expires_at.is.null,expires_at.gt.${nowIso}`);
  if (filter === 'expired') query = query.lt('expires_at', nowIso);
  if (filter === 'admin') query = query.eq('source', 'admin');
  if (filter === 'payment') query = query.eq('source', 'payment');
  if (filter === 'revoked') query = query.neq('status', 'active');
  const { data, error } = await query;
  if (error) return dbFail(res, 'admin', error);
  res.json({ rows: data || [] });
}

async function cosmeticsList(res) {
  const { data, error } = await sb
    .from('zv_cosmetics')
    .select('id, name, slot, price, description, enabled, sort')
    .like('id', 'wear_%')
    .eq('enabled', true)   // тільки поточний каталог; старі предмети в адмінці не показуємо
    .order('sort', { ascending: true });
  if (error) return dbFail(res, 'cosmetics_list', error);
  res.json({ rows: data || [] });
}

async function cosmeticPriceSet(body, res) {
  const id = String(body.id || '').trim();
  const price = Math.round(Number(body.price));
  if (!/^wear_\d+$/.test(id)) return res.status(400).json({ error: 'bad_id' });
  if (!Number.isFinite(price) || price < 0 || price > 1000000) return res.status(400).json({ error: 'bad_price' });
  const { data, error } = await sb
    .from('zv_cosmetics')
    .update({ price })
    .eq('id', id)
    .select('id, name, slot, price, description, enabled, sort')
    .maybeSingle();
  if (error) return dbFail(res, 'cosmetic_price_set', error);
  if (!data) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true, row: data });
}

// Масова зміна цін косметики: усім предметам слоту (або всім) — одна ціна,
// або множення поточних цін на відсоток («курс»: 120 = +20 %, 80 = −20 %).
async function cosmeticPriceBulk(body, res) {
  const slot = String(body.slot || 'all');
  if (!['all', 'wings', 'backpack', 'hat'].includes(slot)) return res.status(400).json({ error: 'bad_slot' });
  const mode = body.percent !== undefined ? 'percent' : 'price';
  const val = Math.round(Number(mode === 'percent' ? body.percent : body.price));
  if (!Number.isFinite(val) || val < (mode === 'percent' ? 1 : 0) || val > (mode === 'percent' ? 1000 : 1000000)) {
    return res.status(400).json({ error: 'bad_value' });
  }
  let q = sb.from('zv_cosmetics').select('id, price, slot').like('id', 'wear_%').eq('enabled', true);
  if (slot !== 'all') q = q.eq('slot', slot);
  const { data: rows, error } = await q;
  if (error) return dbFail(res, 'cosmetic_price_bulk', error);
  for (const r of rows || []) {
    const price = mode === 'percent' ? Math.max(1, Math.round(Number(r.price || 0) * val / 100)) : val;
    const { error: e2 } = await sb.from('zv_cosmetics').update({ price }).eq('id', r.id);
    if (e2) return dbFail(res, 'cosmetic_price_bulk', e2);
  }
  return cosmeticsList(res);
}

async function update(body, res, issuer) {
  const key = String(body.key || '').trim().toUpperCase();
  const op = String(body.op || '');
  if (!key) return res.status(400).json({ error: 'no_key' });
  const { data: lic, error: gErr } = await sb.from('licenses').select(LIST_FIELDS).eq('key_string', key).maybeSingle();
  if (gErr) return dbFail(res, 'admin', gErr);
  if (!lic) return res.status(404).json({ error: 'not_found' });

  let patch;
  if (op === 'revoke') patch = { status: 'revoked' };
  else if (op === 'restore') patch = { status: 'active' };
  else if (op === 'reset_hwid') patch = { zv_hwid: null, hwid_at: null };
  else if (op === 'forever') patch = { expires_at: null, tariff_days: 0, status: 'active' };
  else if (op === 'extend') {
    const days = Math.min(3650, Math.max(1, Number(body.days) || 0));
    if (!lic.activated_at) {
      // ще не активований: просто збільшуємо строк, відлік почнеться з активації
      patch = { tariff_days: (Number(lic.tariff_days) || 0) + days };
      if (Number(lic.tariff_days) === 0) patch = {}; // вже безстроковий
    } else {
      if (!lic.expires_at) return res.json({ ok: true, row: lic }); // безстроковий
      const from = Math.max(Date.now(), new Date(lic.expires_at).getTime());
      patch = { expires_at: new Date(from + days * 864e5).toISOString(), status: 'active' };
    }
  } else if (op === 'assign') {
    const raw = String(body.username || '').trim();
    if (EMAIL_RE.test(raw)) patch = { email: raw.toLowerCase() };
    else {
      const u = raw.replace(/^@/, '');
      if (u && !/^[A-Za-z0-9_]{3,32}$/.test(u)) return res.status(400).json({ error: 'Невірний username або пошта' });
      patch = { tg_username: u || null };
    }
  } else {
    return res.status(400).json({ error: 'bad_op' });
  }
  if (Object.keys(patch).length) {
    const { error } = await sb.from('licenses').update(patch).eq('key_string', key);
    if (error) return dbFail(res, 'admin', error);
  }
  const { data: row } = await sb.from('licenses').select(LIST_FIELDS).eq('key_string', key).maybeSingle();
  res.json({ ok: true, row, by: issuer });
}

// Біржа: заявки авторів на виплату + хто що купував (щоб помітити накрутку)
async function payouts(res) {
  const [{ data: req, error }, { data: earn }, { data: sales }] = await Promise.all([
    sb.from('zv_author_payouts').select('*').order('id', { ascending: false }).limit(50),
    sb.from('zv_author_earnings').select('*').order('earned', { ascending: false }).limit(50),
    sb.from('zv_author_purchases').select('owner, item_id, price, author, author_cut, created_at').order('created_at', { ascending: false }).limit(100),
  ]);
  if (error) return res.status(500).json({ error: 'Таблиць біржі немає — запусти market.sql у Supabase' });
  const ids = [...new Set((sales || []).map(x => x.item_id))];
  const titles = {};
  if (ids.length) { const { data: it } = await sb.from('zv_author_items').select('id, title').in('id', ids); (it || []).forEach(i => { titles[i.id] = i.title; }); }
  res.json({
    requests: req || [],
    earnings: earn || [],
    sales: (sales || []).map(x => ({ ...x, title: titles[x.item_id] || `#${x.item_id}`, owner: String(x.owner).replace(/^(acc|tg):(.{6}).*$/, '$1:$2…') })),
  });
}

/* ---------- спроби злому (zv_tamper_reports): останні сигнали від лаунчера/мода ---------- */
async function tamperList(body, res) {
  const q = String(body.q || '').trim().replace(/^@/, '').slice(0, 64);
  let query = sb.from('zv_tamper_reports')
    .select('id, created_at, key_string, hwid, tg_id, tg_username, nick, source, reason, detail, ip')
    .order('created_at', { ascending: false }).limit(200);
  if (q) {
    const safe = q.replace(/[^A-Za-z0-9_@.\-+]/g, '');
    query = query.or(`key_string.ilike.%${safe}%,tg_username.ilike.%${safe}%,nick.ilike.%${safe}%,reason.ilike.%${safe}%`);
  }
  const { data, error } = await query;
  if (error) return res.status(500).json({ error: 'Таблиці немає — запусти tamper.sql у Supabase' });
  res.json({ rows: data || [] });
}

// Зняти бан за HWID та/або IP (ручне розблокування з адмінки)
async function banRemove(body, res) {
  const hwid = String(body.hwid || '').slice(0, 128);
  const ip = String(body.ip || '').slice(0, 64);
  const ors = [];
  if (hwid) ors.push(`hwid.eq.${hwid}`);
  if (ip) ors.push(`ip.eq.${ip}`);
  if (!ors.length) return res.status(400).json({ error: 'no_target' });
  const { error } = await sb.from('zv_bans').delete().or(ors.join(','));
  if (error) return res.status(500).json({ error: 'Таблиці немає — запусти bans.sql у Supabase' });
  res.json({ ok: true });
}

/* ---------- новини лаунчера (zv_news) ---------- */
const NEWS_FIELDS = 'id, title, body, tag, url, image, pinned, published, created_at, updated_at, author';
const NEWS_TAGS = ['update', 'event', 'sale', 'info'];
const cleanUrl = (v) => {
  const s = String(v || '').trim().slice(0, 500);
  return /^https:\/\/[^\s<>"']+$/i.test(s) ? s : null;
};
async function newsList(res) {
  const { data, error } = await sb.from('zv_news').select(NEWS_FIELDS)
    .order('pinned', { ascending: false }).order('created_at', { ascending: false }).limit(100);
  if (error) return dbFail(res, 'news_list', error);
  res.json({ rows: data || [] });
}
async function newsSave(body, res, issuer) {
  const title = String(body.title || '').trim().slice(0, 140);
  const text = String(body.body || '').trim().slice(0, 4000);
  if (!title) return res.status(400).json({ error: 'news_title' });
  const row = {
    title, body: text,
    tag: NEWS_TAGS.includes(body.tag) ? body.tag : 'update',
    url: cleanUrl(body.url), image: cleanUrl(body.image),
    pinned: !!body.pinned, published: body.published !== false,
    author: issuer
  };
  const id = Number(body.id) || 0;
  const q = id ? sb.from('zv_news').update(row).eq('id', id) : sb.from('zv_news').insert(row);
  const { error } = await q;
  if (error) return dbFail(res, 'news_save', error);
  return newsList(res);
}
async function newsDelete(body, res) {
  const id = Number(body.id) || 0;
  if (!id) return res.status(400).json({ error: 'bad_id' });
  const { error } = await sb.from('zv_news').delete().eq('id', id);
  if (error) return dbFail(res, 'news_delete', error);
  return newsList(res);
}

/* ---------- реліз моду (zv_mod_release): версія, шлях у сховищі, SHA-256 ---------- */
async function modGet(res) {
  const { data, error } = await sb.from('zv_mod_release').select('channel, version, storage_path, sha256, size, published_at').order('channel');
  if (error) return dbFail(res, 'mod_get', error);
  res.json({ rows: data || [] });
}
async function modSet(body, res, issuer) {
  const channel = body.channel === 'beta' ? 'beta' : 'release';
  const version = String(body.version || '').trim().slice(0, 40);
  const storage_path = String(body.storage_path || 'zontasvisuals-runtime.jar').trim().slice(0, 200);
  const sha256 = String(body.sha256 || '').trim().toLowerCase();
  const size = Math.round(Number(body.size) || 0);
  if (!version) return res.status(400).json({ error: 'need_version' });
  if (!/^[0-9a-f]{64}$/.test(sha256)) return res.status(400).json({ error: 'bad_sha256' });
  if (size < 100000) return res.status(400).json({ error: 'bad_size' });
  const { error } = await sb.from('zv_mod_release')
    .upsert({ channel, version, storage_path, sha256, size, updated_by: issuer, published_at: new Date().toISOString() }, { onConflict: 'channel' });
  if (error) return dbFail(res, 'mod_set', error);
  return modGet(res);
}
