import { createClient } from '@supabase/supabase-js';
import { tgApi } from './telegram.js';

// Приймає сигнал про спробу злому від лаунчера/мода, пише в журнал і сповіщає всіх адмінів у Telegram.
// Викликається з api/my-keys.js (дія 'tamper'). Без логіну: особу визначаємо за ключем.
const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

// Кому слати: числові Telegram id адмінів зі змінної ADMIN_TG_IDS (через кому).
// Боту можна писати лише тим, хто вже натиснув у ньому /start.
function adminChatIds() {
  return (process.env.ADMIN_TG_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
}

// Людські назви причин (що саме спрацювало). Невідомі коди показуємо як є.
const REASONS = {
  debugger: '🔴 Запущено з дебагером (спроба зазирнути всередину)',
  inspector: '🔴 Відкрито інспектор / DevTools',
  devtools: '🔴 Спроба відкрити інструменти розробника',
  unpacked: '🟠 Лаунчер запущено з розпакованих/підмінених файлів',
  integrity_fail: '🔴 Файли лаунчера змінено (не збігається підпис)',
  env_inject: '🟠 Спроба підкинути параметри в запуск (JAVA_OPTIONS)',
  injection: '🔴 Спроба ін’єкції в гру (JVM-агент / дебагер)',
  bad_location: '🟠 Мод запущено не з папки лаунчера',
  bad_token: '🔴 Підроблений або відсутній токен запуску',
  no_launcher: '🟠 Гру запущено без лаунчера Zontas',
  foreign_mod: '🔴 У папку модів підкинуто чужий мод/чіт (вилучено до запуску)',
  rival_mod: '🔴 Запущено сторонній чіт-клієнт (мод)',
  rival_runtime: '🔴 У грі виявлено сторонній чіт-клієнт',
  runtime_inject: '🔴 Інжект під час гри — сесію примусово закрито',
};

const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const short = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; };

function buildMessage({ key, hwid, lic, nick, source, reason, detail, ip }) {
  const who = lic && lic.tg_username
    ? `@${esc(lic.tg_username)}`
    : (lic && lic.tg_id ? `Telegram id <code>${esc(lic.tg_id)}</code>` : '— невідомо (ключ не знайдено)');
  const lines = [
    '⚠️ <b>Zontas: спроба злому клієнта</b>',
    '',
    `<b>Причина:</b> ${esc(REASONS[reason] || reason)}`,
    `<b>Хто:</b> ${who}`,
    `<b>Ключ:</b> <code>${esc(key || '—')}</code>`,
  ];
  if (lic && lic.tg_id && lic.tg_username) lines.push(`<b>Telegram id:</b> <code>${esc(lic.tg_id)}</code>`);
  if (nick) lines.push(`<b>Нік у грі:</b> ${esc(nick)}`);
  lines.push(`<b>Звідки:</b> ${source === 'mod' ? 'мод (у грі)' : source === 'launcher' ? 'лаунчер' : esc(source)}`);
  lines.push(`<b>ПК:</b> <code>${esc(short(hwid, 16))}</code>`);
  if (detail) lines.push(`<b>Деталі:</b> ${esc(short(detail, 200))}`);
  if (ip) lines.push(`<b>IP:</b> <code>${esc(ip)}</code>`);
  lines.push('', `🕒 ${new Date().toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv' })}`);
  return lines.join('\n');
}

export async function reportTamper(body, res, ip) {
  const key = String(body.key || '').trim().toUpperCase().slice(0, 40);
  const hwid = String(body.hwid || '').trim().slice(0, 128);
  const source = ['launcher', 'mod'].includes(body.source) ? body.source : 'unknown';
  const reason = (String(body.reason || 'unknown').match(/[a-z0-9_\-]+/i) || ['unknown'])[0].slice(0, 40);
  const detail = String(body.detail || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 300);
  const nick = String(body.nick || '').replace(/[\u0000-\u001f]/g, '').slice(0, 32);

  // особу визначаємо за ключем (навіть якщо його вже деактивували — tg_username лишається в рядку)
  let lic = null;
  if (key) {
    try {
      const { data } = await sb.from('licenses')
        .select('key_string, tg_id, tg_username, email, user_id')
        .eq('key_string', key).maybeSingle();
      lic = data;
    } catch (e) { console.warn('[tamper] lic lookup', e.message); }
  }

  // не спамимо: той самий ключ+причина+ПК частіше ніж раз на 10 хв у Telegram не шлемо (у журнал пишемо завжди)
  let dup = false;
  try {
    const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const { data } = await sb.from('zv_tamper_reports').select('id')
      .eq('key_string', key || '').eq('reason', reason).eq('hwid', hwid || '')
      .gte('created_at', since).limit(1);
    dup = !!(data && data.length);
  } catch { /* таблиці ще немає — просто шлемо */ }

  try {
    await sb.from('zv_tamper_reports').insert({
      key_string: key || null, hwid: hwid || null,
      tg_id: lic && lic.tg_id || null, tg_username: lic && lic.tg_username || null,
      nick: nick || null, source, reason, detail: detail || null, ip: ip || null,
    });
  } catch (e) { console.warn('[tamper] store', e.message); }

  // автобан: ПК (HWID) і IP, з яких прийшов сигнал. Забанений HWID не пройде перевірку
  // ключа (гра не запуститься), забанений IP не отримає jar від сайту. Не дублюємо вже наявні бани.
  try {
    if ((hwid && hwid.length >= 8) || (ip && ip.length >= 3)) {
      const { data: exists } = await sb.from('zv_bans').select('id')
        .or([hwid ? `hwid.eq.${hwid}` : null, ip ? `ip.eq.${ip}` : null].filter(Boolean).join(','))
        .limit(1);
      if (!exists || !exists.length) {
        await sb.from('zv_bans').insert({
          hwid: hwid || null, ip: ip || null, key_string: key || null,
          reason, created_by: 'auto',
        });
      }
    }
  } catch (e) { console.warn('[tamper] ban', e.message); }

  if (!dup) {
    const text = buildMessage({ key, hwid, lic, nick, source, reason, detail, ip });
    const ids = adminChatIds();
    await Promise.allSettled(ids.map((id) => tgApi('sendMessage', {
      chat_id: id, text, parse_mode: 'HTML', disable_web_page_preview: true,
    })));
  }
  return res.json({ ok: true });
}
