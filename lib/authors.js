import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';

/* =====================================================================
 * СТУДІЯ АВТОРА: конфіги і ресурс-паки з картинками.
 * Автор = власник активного промокоду (promo_codes.owner_username = його Telegram).
 * Хто автор, визначаємо тільки з перевірених даних: initData Telegram або
 * tg_username, який сайт сам записав у профіль акаунта (див. /api/my-keys).
 * Файли вантажаться напряму в сховище Supabase за одноразовими підписаними
 * посиланнями, які видає сервер — тільки в папку цього автора.
 * Опубліковане автоматично зʼявляється в лаунчері (zv_author_content).
 * ===================================================================== */
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const MEDIA = 'author-media', PACKS = 'author-packs';
const MAX_IMAGES = 5;
export const SUPPORT = (process.env.SUPPORT_TG || 'orest6752').replace(/^@/, '');   // куди писати по виплату
const IMG_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

export async function authorOf(buyer) {
  if (!buyer) return null;
  const ids = new Set();
  const names = new Set();
  if (buyer.uid) ids.add(String(buyer.uid));
  if (buyer.tg && buyer.tg.username) names.add(String(buyer.tg.username).toLowerCase());
  if (buyer.uid) {
    try {
      const { data } = await sb.from('zv_profiles').select('username, tg_username').eq('user_id', buyer.uid).maybeSingle();
      if (data) {
        if (data.username) names.add(String(data.username).toLowerCase());
        if (data.tg_username) names.add(String(data.tg_username).toLowerCase());
      }
    } catch {}
  }
  if (!ids.size && !names.size) return null;

  // owner_uid — привязка к аккаунту Zontas, owner_username — к имени/Telegram.
  const { data: promos } = await sb.from('promo_codes').select('*').eq('active', true);
  const p = (promos || []).find(x =>
    (x.owner_uid && ids.has(String(x.owner_uid))) ||
    (x.owner_username && (names.has(String(x.owner_username).toLowerCase()) || ids.has(String(x.owner_username))))
  );
  if (!p) return null;

  const raw = p.owner_username || p.owner_label || (p.owner_uid ? `acc-${p.owner_uid}` : '');
  const username = String(raw).trim().replace(/^@/, '').toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '');
  return username ? { username, promo: p.code } : null;
}

const cleanText = (s, max) => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
const publicUrl = (bucket, path) => sb.storage.from(bucket).getPublicUrl(path).data.publicUrl;

async function fileInfo(bucket, path) {
  const dir = path.split('/').slice(0, -1).join('/');
  const name = path.split('/').pop();
  const { data } = await sb.storage.from(bucket).list(dir, { search: name, limit: 5 });
  const f = (data || []).find(x => x.name === name);
  return f ? { size: Number((f.metadata && f.metadata.size) || 0) } : null;
}

// конфіг = пресет лаунчера (як «Експорт пресету»): { format: 'zontas-preset', modules: { ... } }
function validPreset(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  if (d.format !== 'zontas-preset' || !d.modules || typeof d.modules !== 'object' || Array.isArray(d.modules)) return null;
  const out = { format: 'zontas-preset', version: 1, theme: typeof d.theme === 'string' ? d.theme.slice(0, 40) : (d.theme && typeof d.theme === 'object' ? d.theme : null), modules: {} };
  for (const [name, m] of Object.entries(d.modules).slice(0, 300)) {
    if (!/^[\w .:-]{1,64}$/.test(name) || !m || typeof m !== 'object') continue;
    const settings = {};
    for (const [k, v] of Object.entries(m.settings || {}).slice(0, 200)) {
      if (/^[\w .:-]{1,64}$/.test(k) && (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 200))) settings[k] = v;
    }
    out.modules[name] = { enabled: !!m.enabled, settings };
  }
  if (!Object.keys(out.modules).length) return null;
  return JSON.stringify(out).length <= 200000 ? out : null;
}

export async function authorAction(action, body, buyer, res) {
  const me = await authorOf(buyer);
  if (action === 'author_me') {
    if (!me) return res.json({ author: null });
    const [{ data }, { data: earn }, { data: payouts }, { data: sales }] = await Promise.all([
      sb.from('zv_author_items').select('id, kind, title, description, mc_version, images, file_size, price, status, downloads, updated_at')
        .eq('author', me.username).neq('status', 'removed').order('id', { ascending: false }).limit(100),
      sb.from('zv_author_earnings').select('earned, paid').eq('author', me.username).maybeSingle(),
      sb.from('zv_author_payouts').select('id, amount, status, created_at, done_at').eq('author', me.username).order('id', { ascending: false }).limit(10),
      sb.from('zv_author_purchases').select('item_id').eq('author', me.username).limit(10000),
    ]);
    const earned = Number((earn && earn.earned) || 0), paid = Number((earn && earn.paid) || 0);
    const pending = (payouts || []).filter(p => p.status === 'pending').reduce((a, p) => a + Number(p.amount), 0);
    const salesBy = {};
    (sales || []).forEach(x => { salesBy[x.item_id] = (salesBy[x.item_id] || 0) + 1; });
    return res.json({
      author: me.username, promo: me.promo, share: 80,
      items: (data || []).map(i => ({ ...i, sales: salesBy[i.id] || 0 })),
      earnings: { earned, paid, pending, available: Math.max(0, earned - paid - pending) },
      payouts: payouts || [], support: SUPPORT,
    });
  }
  if (!me) return res.status(403).json({ error: 'not_author' });

  if (action === 'author_upload') {
    // одноразові посилання для завантаження: до 5 картинок і 1 ресурс-пак
    const files = (Array.isArray(body.files) ? body.files : []).slice(0, MAX_IMAGES + 1);
    let packs = 0, imgs = 0;
    const out = [];
    for (const f of files) {
      const isPack = f && f.kind === 'pack';
      if (isPack ? ++packs > 1 : ++imgs > MAX_IMAGES) continue;
      const size = Number(f.size) || 0;
      if (isPack ? size > 50 * 1048576 : (size > 2 * 1048576 || !IMG_EXT[f.type])) return res.status(400).json({ error: isPack ? 'pack_too_big' : 'bad_image' });
      const bucket = isPack ? PACKS : MEDIA;
      const path = `${me.username}/${crypto.randomUUID()}.${isPack ? 'zip' : IMG_EXT[f.type]}`;
      const { data, error } = await sb.storage.from(bucket).createSignedUploadUrl(path);
      if (error || !data) { console.error('[author_upload]', error && error.message); return res.status(500).json({ error: 'storage_error' }); }
      out.push({ kind: isPack ? 'pack' : 'image', bucket, path: data.path || path, token: data.token });
    }
    return res.json({ uploads: out });
  }

  if (action === 'author_save') {
    const kind = body.kind === 'resourcepack' ? 'resourcepack' : body.kind === 'config' ? 'config' : null;
    if (!kind) return res.status(400).json({ error: 'bad_kind' });
    const title = cleanText(body.title, 60);
    if (title.length < 3) return res.status(400).json({ error: 'bad_title' });
    const row = {
      kind, author: me.username, promo: me.promo, title,
      description: cleanText(body.description, 600) || null,
      mc_version: /^1\.\d{1,2}(\.\d{1,2})?$/.test(String(body.mc_version || '')) ? String(body.mc_version) : null,
      updated_at: new Date().toISOString(), status: 'published',
      price: Math.max(0, Math.min(10000, Math.floor(Number(body.price) || 0))),   // у ZC; 0 = безкоштовно
    };
    let existing = null;
    if (body.id) {
      const { data } = await sb.from('zv_author_items').select('*').eq('id', Number(body.id)).maybeSingle();
      if (!data || data.author !== me.username || data.status === 'removed') return res.status(404).json({ error: 'not_found' });
      if (data.kind !== kind) return res.status(400).json({ error: 'bad_kind' });
      existing = data;
    }
    // картинки: тільки з папки цього автора і тільки ті, що реально завантажені
    const imgs = [];
    for (const p of (Array.isArray(body.images) ? body.images : []).slice(0, MAX_IMAGES)) {
      const ps = String(p || '');
      if (/^https:\/\//.test(ps) && existing && (existing.images || []).includes(ps)) { imgs.push(ps); continue; }   // стара картинка
      if (!new RegExp(`^${me.username}/[0-9a-f-]{36}\\.(png|jpg|webp)$`).test(ps)) return res.status(400).json({ error: 'bad_image' });
      if (!(await fileInfo(MEDIA, ps))) return res.status(400).json({ error: 'image_missing' });
      imgs.push(publicUrl(MEDIA, ps));
    }
    row.images = imgs;
    if (kind === 'config') {
      if (body.data !== undefined || !existing) {
        const preset = validPreset(body.data);
        if (!preset) return res.status(400).json({ error: 'bad_config' });
        row.data = preset;
      }
    } else if (body.pack_path || !existing) {
      const pp = String(body.pack_path || '');
      if (!new RegExp(`^${me.username}/[0-9a-f-]{36}\\.zip$`).test(pp)) return res.status(400).json({ error: 'bad_pack' });
      const info = await fileInfo(PACKS, pp);
      if (!info) return res.status(400).json({ error: 'pack_missing' });
      row.file_path = pp;            // сховище приватне: посилання видається тільки після покупки
      row.file_url = null;
      row.file_size = info.size;
    }
    if (existing) {
      const { error } = await sb.from('zv_author_items').update(row).eq('id', existing.id).eq('author', me.username);
      if (error) { console.error('[author_save]', error.message); return res.status(500).json({ error: 'server_error' }); }
      return res.json({ ok: true, id: existing.id });
    }
    const { count } = await sb.from('zv_author_items').select('id', { count: 'exact', head: true }).eq('author', me.username).neq('status', 'removed');
    if ((count || 0) >= 50) return res.status(400).json({ error: 'limit' });
    const { data, error } = await sb.from('zv_author_items').insert(row).select('id').single();
    if (error || !data) { console.error('[author_save]', error && error.message); return res.status(500).json({ error: 'server_error' }); }
    return res.json({ ok: true, id: data.id });
  }

  if (action === 'author_payout') {
    const amount = Math.floor(Number(body.amount) || 0);
    const contact = cleanText(body.contact, 120) || `@${me.username}`;
    const { data, error } = await sb.rpc('zv_payout_request', { p_author: me.username, p_amount: amount, p_contact: contact });
    if (error) { console.error('[author_payout]', error.message); return res.status(500).json({ error: 'server_error' }); }
    return data && data.ok ? res.json({ ok: true, support: SUPPORT }) : res.status(400).json({ error: (data && data.error) || 'error', available: data && data.available });
  }

  if (action === 'author_status') {
    const status = ['published', 'hidden', 'removed'].includes(body.status) ? body.status : null;
    if (!status) return res.status(400).json({ error: 'bad_status' });
    const { data } = await sb.from('zv_author_items').select('id, author').eq('id', Number(body.id)).maybeSingle();
    if (!data || data.author !== me.username) return res.status(404).json({ error: 'not_found' });
    await sb.from('zv_author_items').update({ status, updated_at: new Date().toISOString() }).eq('id', data.id);
    return res.json({ ok: true });
  }
  return res.status(400).json({ error: 'bad_action' });
}
