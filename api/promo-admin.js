import { createClient } from '@supabase/supabase-js';
import { isAdmin } from '../lib/telegram.js';
import { resolveStaff } from '../lib/account.js';

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clean = (s) => String(s || '').trim().replace(/^@/, '');

async function findProfile(value) {
  const v = clean(value).replace(/[,()]/g, '');
  if (!v) return null;
  if (UUID.test(v)) {
    const { data } = await sb.from('zv_profiles').select('user_id, username, tg_username, email').eq('user_id', v).maybeSingle();
    return data || { user_id: v, username: '', tg_username: '', email: '' };
  }
  for (const col of ['username', 'tg_username', 'email']) {
    try {
      const { data } = await sb.from('zv_profiles').select('user_id, username, tg_username, email').ilike(col, v).limit(1).maybeSingle();
      if (data) return data;
    } catch {}
  }
  return null;
}

/**
 * Админская привязка промокода к имени или аккаунту Zontas.
 * body: { action: 'bind'|'unbind', code, owner }
 * owner: @telegram, логин Zontas, email или UID (UUID) аккаунта.
 */
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const user = await resolveStaff(req.body);
  if (!user || !isAdmin(user)) return res.status(403).json({ error: 'Нет доступа' });

  const code = String(req.body?.code || '').trim().toUpperCase().slice(0, 32);
  if (!code) return res.status(400).json({ error: 'bad_code' });

  const { data: promo } = await sb.from('promo_codes').select('*').eq('code', code).maybeSingle();
  if (!promo) return res.status(404).json({ error: 'promo_not_found' });

  if (req.body?.action === 'unbind') {
    const ok = await updateOwner(code, { owner_username: null, owner_uid: null, owner_label: null });
    if (!ok) return res.status(500).json({ error: 'update_failed' });
    return res.json({ ok: true, owner: null, owner_uid: null, label: null });
  }

  const raw = clean(req.body?.owner);
  if (!raw) return res.status(400).json({ error: 'bad_owner' });

  const prof = await findProfile(raw);
  const owner_username = prof ? (prof.username || prof.tg_username || raw) : raw;
  const owner_uid = prof ? (prof.user_id || null) : null;
  const owner_label = prof ? (prof.username || prof.tg_username || raw) : raw;

  const ok = await updateOwner(code, { owner_username, owner_uid, owner_label });
  if (!ok) return res.status(500).json({ error: 'update_failed' });

  res.json({
    ok: true,
    code,
    owner: owner_username,
    owner_uid,
    label: owner_label,
    resolved: !!prof,
  });
}

/** Пишем новые колонки, а если SQL-миграция ещё не запущена — откатываемся на owner_username. */
async function updateOwner(code, patch) {
  let { error } = await sb.from('promo_codes').update(patch).eq('code', code);
  if (!error) return true;
  if ('owner_username' in patch) {
    ({ error } = await sb.from('promo_codes').update({ owner_username: patch.owner_username }).eq('code', code));
  }
  return !error;
}
