import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { tgApi, botMe, webhookSecret } from './telegram.js';
import { generateKey } from './keys.js';

/* =====================================================================
 * РОЗІГРАШІ КЛЮЧІВ
 *  - адмін створює розіграш на сайті: призи, канали (просто посилання), дата підсумків;
 *  - сайт генерує пост із кнопкою «Взяти участь» → t.me/<бот>?start=gw_<id>;
 *  - бот перевіряє підписку на всі канали і записує учасника (1 акаунт = 1 участь);
 *  - «Підвести підсумки»: випадкові переможці (crypto), повторна перевірка підписки,
 *    ключі створюються автоматично і приходять переможцям у бот.
 * ===================================================================== */

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const TZ = 'Europe/Kyiv';
export const GW_TARIFFS = ['30', '60', '90', '180', '0', 'beta'];
const LANGS = ['uk', 'ru', 'en', 'pl'];
const MAX_WINNERS = 50;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fill = (s, p) => String(s).replace(/\{(\w+)\}/g, (_, k) => p[k] ?? '');

const PRIZE = {
  uk: { 30: 'ключ на 30 днів', 60: 'ключ на 60 днів', 90: 'ключ на 90 днів', 180: 'ключ на 180 днів', 0: 'ключ «Назавжди»', beta: 'бета-ключ (назавжди, ранній доступ)' },
  ru: { 30: 'ключ на 30 дней', 60: 'ключ на 60 дней', 90: 'ключ на 90 дней', 180: 'ключ на 180 дней', 0: 'ключ «Навсегда»', beta: 'бета-ключ (навсегда, ранний доступ)' },
  en: { 30: '30-day key', 60: '60-day key', 90: '90-day key', 180: '180-day key', 0: 'lifetime key', beta: 'beta key (lifetime, early access)' },
  pl: { 30: 'klucz na 30 dni', 60: 'klucz na 60 dni', 90: 'klucz na 90 dni', 180: 'klucz na 180 dni', 0: 'klucz „Na zawsze”', beta: 'klucz beta (na zawsze, wczesny dostęp)' },
};

const POST = {
  uk: { head: '🎁 <b>РОЗІГРАШ: {title}</b>', prizes: '🏆 <b>Призи</b>', cond: '📢 <b>Умови</b>', sub: 'Підпишись на канали:', press: 'Натисни «Взяти участь» під постом', ends: '⏰ <b>Підсумки:</b> {date} (за Києвом)', winners: '👥 Переможців: {n}', btn: '🎁 Взяти участь', join: '👉 Взяти участь: {url}', brand: 'Zontas Visuals — чистота в кожному кадрі' },
  ru: { head: '🎁 <b>РОЗЫГРЫШ: {title}</b>', prizes: '🏆 <b>Призы</b>', cond: '📢 <b>Условия</b>', sub: 'Подпишись на каналы:', press: 'Нажми «Участвовать» под постом', ends: '⏰ <b>Итоги:</b> {date} (по Киеву)', winners: '👥 Победителей: {n}', btn: '🎁 Участвовать', join: '👉 Участвовать: {url}', brand: 'Zontas Visuals — чистота в каждом кадре' },
  en: { head: '🎁 <b>GIVEAWAY: {title}</b>', prizes: '🏆 <b>Prizes</b>', cond: '📢 <b>How to enter</b>', sub: 'Subscribe to the channels:', press: 'Tap “Join” under this post', ends: '⏰ <b>Results:</b> {date} (Kyiv time)', winners: '👥 Winners: {n}', btn: '🎁 Join', join: '👉 Join: {url}', brand: 'Zontas Visuals — clarity in every frame' },
  pl: { head: '🎁 <b>KONKURS: {title}</b>', prizes: '🏆 <b>Nagrody</b>', cond: '📢 <b>Warunki</b>', sub: 'Zasubskrybuj kanały:', press: 'Kliknij „Weź udział” pod postem', ends: '⏰ <b>Wyniki:</b> {date} (czas kijowski)', winners: '👥 Zwycięzców: {n}', btn: '🎁 Weź udział', join: '👉 Weź udział: {url}', brand: 'Zontas Visuals — czystość w każdej klatce' },
};

const BOT = {
  uk: {
    notFound: 'Розіграш не знайдено.', ended: '⌛️ Цей розіграш уже завершено.', closed: '⌛️ Прийом заявок закінчився — скоро підсумки.',
    needSub: '🎁 <b>{title}</b>\n\nЩоб узяти участь, підпишись на всі канали нижче і натисни «✅ Я підписався».', missing: 'Ще немає підписки на: {list}',
    check: '✅ Я підписався', joined: '🎉 Ти в розіграші <b>«{title}»</b>!\nТвій номер учасника: <b>#{n}</b>\n\n⏰ Підсумки: {date} (за Києвом).\nЯкщо виграєш — ключ прийде сюди, в цей чат. Не відписуйся від каналів: на підсумках підписку перевіримо ще раз.',
    already: '✅ Ти вже береш участь (№{n}). Підсумки: {date}.', noUser: 'Відкрий бота зі свого акаунта, а не від імені каналу.',
    win: '🏆 <b>Вітаємо! Ти виграв у розіграші «{title}»!</b>\n\nПриз: {prize}\nТвій ключ: <code>{key}</code>\n\nАктивуй його в лаунчері або на сайті в «Кабінеті». Строк почнеться з першої активації.',
    results: '🏁 <b>Підсумки розіграшу «{title}»</b>\n\nУчасників: {n}\n\n🏆 <b>Переможці:</b>\n{list}\n\nКлючі вже надіслані переможцям у бот. Дякуємо всім за участь! 💜', noWinners: 'Учасників, що виконали умови, немає.',
  },
  ru: {
    notFound: 'Розыгрыш не найден.', ended: '⌛️ Этот розыгрыш уже завершён.', closed: '⌛️ Приём заявок закончился — скоро итоги.',
    needSub: '🎁 <b>{title}</b>\n\nЧтобы участвовать, подпишись на все каналы ниже и нажми «✅ Я подписался».', missing: 'Ещё нет подписки на: {list}',
    check: '✅ Я подписался', joined: '🎉 Ты в розыгрыше <b>«{title}»</b>!\nТвой номер участника: <b>#{n}</b>\n\n⏰ Итоги: {date} (по Киеву).\nЕсли выиграешь — ключ придёт сюда, в этот чат. Не отписывайся от каналов: на итогах подписку проверим ещё раз.',
    already: '✅ Ты уже участвуешь (№{n}). Итоги: {date}.', noUser: 'Открой бота со своего аккаунта, а не от имени канала.',
    win: '🏆 <b>Поздравляем! Ты выиграл в розыгрыше «{title}»!</b>\n\nПриз: {prize}\nТвой ключ: <code>{key}</code>\n\nАктивируй его в лаунчере или на сайте в «Кабинете». Срок начнётся с первой активации.',
    results: '🏁 <b>Итоги розыгрыша «{title}»</b>\n\nУчастников: {n}\n\n🏆 <b>Победители:</b>\n{list}\n\nКлючи уже отправлены победителям в бот. Спасибо всем за участие! 💜', noWinners: 'Участников, выполнивших условия, нет.',
  },
  en: {
    notFound: 'Giveaway not found.', ended: '⌛️ This giveaway has ended.', closed: '⌛️ Entries are closed — results soon.',
    needSub: '🎁 <b>{title}</b>\n\nTo enter, subscribe to all channels below and tap “✅ I subscribed”.', missing: 'Not subscribed yet: {list}',
    check: '✅ I subscribed', joined: '🎉 You are in the <b>“{title}”</b> giveaway!\nYour entry number: <b>#{n}</b>\n\n⏰ Results: {date} (Kyiv time).\nIf you win, the key will arrive here. Stay subscribed: we re-check at the draw.',
    already: '✅ You are already in (#{n}). Results: {date}.', noUser: 'Open the bot from your own account, not as a channel.',
    win: '🏆 <b>Congratulations! You won the “{title}” giveaway!</b>\n\nPrize: {prize}\nYour key: <code>{key}</code>\n\nActivate it in the launcher or in the Cabinet on the website. The term starts on first activation.',
    results: '🏁 <b>“{title}” giveaway results</b>\n\nEntries: {n}\n\n🏆 <b>Winners:</b>\n{list}\n\nKeys have been sent to the winners. Thanks everyone! 💜', noWinners: 'No eligible entries.',
  },
  pl: {
    notFound: 'Nie znaleziono konkursu.', ended: '⌛️ Ten konkurs już się zakończył.', closed: '⌛️ Zgłoszenia zamknięte — wkrótce wyniki.',
    needSub: '🎁 <b>{title}</b>\n\nAby wziąć udział, zasubskrybuj wszystkie kanały poniżej i kliknij „✅ Subskrybuję”.', missing: 'Brak subskrypcji: {list}',
    check: '✅ Subskrybuję', joined: '🎉 Bierzesz udział w konkursie <b>„{title}”</b>!\nTwój numer: <b>#{n}</b>\n\n⏰ Wyniki: {date} (czas kijowski).\nJeśli wygrasz, klucz przyjdzie tutaj. Nie odsubskrybowuj kanałów: sprawdzimy to ponownie przy losowaniu.',
    already: '✅ Już bierzesz udział (nr {n}). Wyniki: {date}.', noUser: 'Otwórz bota ze swojego konta, a nie jako kanał.',
    win: '🏆 <b>Gratulacje! Wygrałeś w konkursie „{title}”!</b>\n\nNagroda: {prize}\nTwój klucz: <code>{key}</code>\n\nAktywuj go w launcherze lub w Panelu na stronie. Okres liczy się od pierwszej aktywacji.',
    results: '🏁 <b>Wyniki konkursu „{title}”</b>\n\nUczestników: {n}\n\n🏆 <b>Zwycięzcy:</b>\n{list}\n\nKlucze zostały wysłane zwycięzcom. Dziękujemy wszystkim! 💜', noWinners: 'Brak uczestników spełniających warunki.',
  },
};
const botLang = (code) => { const c = String(code || '').slice(0, 2).toLowerCase(); return BOT[c] ? c : 'uk'; };

function fmtDate(iso, lang) {
  const loc = { uk: 'uk-UA', ru: 'ru-RU', en: 'en-GB', pl: 'pl-PL' }[lang] || 'uk-UA';
  try { return new Intl.DateTimeFormat(loc, { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)); }
  catch { return new Date(iso).toISOString().slice(0, 16).replace('T', ' '); }
}

/* ---------------- канали ---------------- */
const USER_RE = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;
/** «https://t.me/name», «t.me/name», «@name», «-100123…», «https://t.me/+invite -100123…» */
export function parseChannelLine(line) {
  const s = String(line || '').trim();
  if (!s) return null;
  const id = (s.match(/-100\d{5,15}/) || [])[0] || null;
  const invite = (s.match(/(?:https?:\/\/)?(?:t|telegram)\.me\/(?:\+|joinchat\/)[A-Za-z0-9_-]{6,64}/i) || [])[0] || null;
  let username = null;
  const m = s.match(/(?:https?:\/\/)?(?:t|telegram)\.me\/(?!\+|joinchat\/)([A-Za-z0-9_]{4,32})/i) || s.match(/^@([A-Za-z0-9_]{4,32})$/);
  if (m && USER_RE.test(m[1])) username = m[1];
  return { raw: s.slice(0, 200), id, invite: invite ? (invite.startsWith('http') ? invite : `https://${invite}`) : null, username };
}

const MEMBER = new Set(['creator', 'administrator', 'member']);
async function isSubscribed(chatId, userId) {
  const r = await tgApi('getChatMember', { chat_id: chatId, user_id: userId });
  if (!r.ok) return null;                                  // бот не може перевірити (не адмін / канал видалено)
  const st = r.result && r.result.status;
  return MEMBER.has(st) || (st === 'restricted' && r.result.is_member === true);
}

async function resolveChannels(lines) {
  const me = await botMe();
  if (!me) return { error: 'Бот недоступний: перевір TELEGRAM_BOT_TOKEN у Vercel' };
  const out = [], errors = [];
  for (const line of lines.slice(0, 10)) {
    const p = parseChannelLine(line);
    if (!p) continue;
    const ref = p.id || (p.username ? `@${p.username}` : null);
    if (!ref) { errors.push(`${p.raw}: для приватного каналу додай через пробіл його id (-100…)`); continue; }
    const chat = await tgApi('getChat', { chat_id: ref });
    if (!chat.ok) { errors.push(`${p.raw}: канал не знайдено або бота в ньому немає`); continue; }
    const c = chat.result;
    const link = c.username ? `https://t.me/${c.username}` : (p.invite || c.invite_link || null);
    if (!link) { errors.push(`${p.raw}: немає посилання для кнопки — встав запрошувальне посилання t.me/+…`); continue; }
    const bm = await tgApi('getChatMember', { chat_id: c.id, user_id: me.id });
    const st = bm.ok && bm.result.status;
    if (c.type === 'channel' ? !(st === 'administrator' || st === 'creator') : !MEMBER.has(st)) {
      errors.push(`${c.title || p.raw}: додай @${me.username} в адміністратори каналу, інакше бот не зможе перевіряти підписку`);
      continue;
    }
    if (!out.some(x => String(x.id) === String(c.id))) out.push({ id: c.id, title: String(c.title || c.username || 'Channel').slice(0, 80), link });
  }
  return { channels: out, errors };
}

/* ---------------- пост ---------------- */
async function joinUrl(gw) {
  const me = await botMe();
  return me ? `https://t.me/${me.username}?start=gw_${gw.id}` : null;
}

export function prizeLines(gw, lang) {
  return (gw.prizes || []).map(p => `${p.count} × ${PRIZE[lang][p.tariff] || p.tariff}`);
}

// мова поста: можна обрати окремо для кожної публікації (за замовчуванням — мова розіграшу)
const postLang = (gw, lang) => LANGS.includes(lang) ? lang : (LANGS.includes(gw.lang) ? gw.lang : 'uk');
export async function buildPost(gw, langArg) {
  const lang = postLang(gw, langArg);
  gw = { ...gw, lang };
  const L = POST[lang];
  const url = await joinUrl(gw);
  const total = (gw.prizes || []).reduce((s, p) => s + Number(p.count || 0), 0);
  const parts = [fill(L.head, { title: esc(gw.title) })];
  if (gw.description) parts.push(esc(gw.description));
  parts.push(`${L.prizes}\n${prizeLines(gw, gw.lang).map(l => `• ${esc(l)}`).join('\n')}`);
  const subs = (gw.channels || []).map(c => `   • <a href="${esc(c.link)}">${esc(c.title)}</a>`).join('\n');
  parts.push(`${L.cond}\n${gw.channels && gw.channels.length ? `1. ${L.sub}\n${subs}\n2. ${L.press}` : `• ${L.press}`}`);
  parts.push(`${fill(L.ends, { date: fmtDate(gw.ends_at, gw.lang) })}\n${fill(L.winners, { n: total })}`);
  parts.push(`<i>${L.brand}</i>`);
  const html = parts.join('\n\n');
  const plain = html.replace(/<a href="([^"]+)">([^<]*)<\/a>/g, '$2 — $1').replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&') + (url ? `\n\n${fill(L.join, { url })}` : '');
  return { html, plain, button: { text: L.btn, url } };
}

const postMarkup = (post) => post.button.url ? { inline_keyboard: [[{ text: post.button.text, url: post.button.url }]] } : undefined;

/* ---------------- адмінка ---------------- */
async function getGw(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return null;
  const { data } = await sb.from('zv_giveaways').select('*').eq('id', n).maybeSingle();
  return data || null;
}
async function entriesCount(id) {
  const { count } = await sb.from('zv_giveaway_entries').select('tg_id', { count: 'exact', head: true }).eq('giveaway_id', id);
  return count || 0;
}

function validate(body) {
  const title = String(body.title || '').trim().slice(0, 80);
  if (title.length < 3) return { error: 'Назва: від 3 символів' };
  const description = String(body.description || '').trim().slice(0, 600);
  const lang = LANGS.includes(body.lang) ? body.lang : 'uk';
  const prizes = (Array.isArray(body.prizes) ? body.prizes : []).slice(0, 10)
    .map(p => ({ tariff: String(p && p.tariff), count: Math.floor(Number(p && p.count)) }))
    .filter(p => GW_TARIFFS.includes(p.tariff) && p.count >= 1 && p.count <= 20);
  if (!prizes.length) return { error: 'Додай хоча б один приз' };
  const total = prizes.reduce((s, p) => s + p.count, 0);
  if (total > MAX_WINNERS) return { error: `Максимум ${MAX_WINNERS} призів в одному розіграші` };
  const ends = new Date(body.ends_at);
  if (Number.isNaN(ends.getTime()) || ends.getTime() < Date.now() + 5 * 60e3) return { error: 'Дата підсумків має бути щонайменше через 5 хвилин' };
  if (ends.getTime() > Date.now() + 90 * 864e5) return { error: 'Розіграш може тривати до 90 днів' };
  const lines = String(body.channels || '').split(/[\n,]+/).map(s => s.trim()).filter(Boolean);
  if (lines.length > 10) return { error: 'Максимум 10 каналів' };
  return { title, description, lang, prizes, ends_at: ends.toISOString(), lines };
}

async function withMeta(rows) {
  const ids = rows.map(r => r.id);
  const winners = ids.length ? (await sb.from('zv_giveaway_winners').select('giveaway_id, tg_id, tg_username, tg_name, key_string, tariff').in('giveaway_id', ids)).data || [] : [];
  return Promise.all(rows.map(async r => ({
    ...r,
    entries: await entriesCount(r.id),
    winners: winners.filter(w => w.giveaway_id === r.id),
    join_url: await joinUrl(r),
  })));
}

export async function giveawayAdmin(action, body, res, issuer, user) {
  if (action === 'gw_list') {
    const { data, error } = await sb.from('zv_giveaways').select('*').order('id', { ascending: false }).limit(30);
    if (error) { console.error('[gw_list]', error.message); return res.status(500).json({ error: 'Таблиць розіграшів немає — запусти giveaways.sql у Supabase' }); }
    return res.json({ rows: await withMeta(data || []) });
  }

  if (action === 'gw_create') {
    const v = validate(body);
    if (v.error) return res.status(400).json({ error: v.error });
    const ch = await resolveChannels(v.lines);
    if (ch.error) return res.status(400).json({ error: ch.error });
    if (ch.errors.length) return res.status(400).json({ error: ch.errors.join('\n') });
    const row = {
      title: v.title, description: v.description || null, lang: v.lang, prizes: v.prizes, channels: ch.channels,
      ends_at: v.ends_at, status: 'active', created_by: issuer, posts: [],
    };
    const { data, error } = await sb.from('zv_giveaways').insert(row).select('*').single();
    if (error || !data) { console.error('[gw_create]', error && error.message); return res.status(500).json({ error: 'Не вдалося зберегти (запусти giveaways.sql)' }); }
    const [full] = await withMeta([data]);
    return res.json({ row: full, post: await buildPost(data) });
  }

  const gw = await getGw(body.id);
  if (!gw) return res.status(404).json({ error: 'Розіграш не знайдено' });

  if (action === 'gw_message') return res.json({ post: await buildPost(gw, body.lang), lang: postLang(gw, body.lang) });

  if (action === 'gw_post') {
    if (gw.status !== 'active') return res.status(400).json({ error: 'Розіграш уже не активний' });
    const raw = String(body.target || '').trim();
    let chatId;
    if (raw === 'me') {
      if (!/^\d+$/.test(String(user && user.id))) return res.status(400).json({ error: 'Відкрий адмінку через Telegram, щоб бот надіслав пост тобі' });
      chatId = Number(user.id);
    } else {
      const p = parseChannelLine(raw);
      chatId = p && (p.id || (p.username ? `@${p.username}` : null));
      if (!chatId) return res.status(400).json({ error: 'Вкажи канал: @name, t.me/name або -100…' });
    }
    const lang = postLang(gw, body.lang);
    const post = await buildPost(gw, lang);
    const r = await tgApi('sendMessage', { chat_id: chatId, text: post.html, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: postMarkup(post) });
    if (!r.ok) return res.status(400).json({ error: `Telegram: ${r.description || 'помилка'} (бот має бути адміном каналу з правом публікації)` });
    const posts = [...(gw.posts || []), { chat_id: r.result.chat.id, message_id: r.result.message_id, title: r.result.chat.title || 'me', lang }].slice(-20);
    await sb.from('zv_giveaways').update({ posts }).eq('id', gw.id);
    return res.json({ ok: true, posted_to: r.result.chat.title || r.result.chat.username || 'Telegram' });
  }

  if (action === 'gw_cancel') {
    if (gw.status !== 'active') return res.status(400).json({ error: 'Розіграш уже не активний' });
    await sb.from('zv_giveaways').update({ status: 'cancelled', finished_at: new Date().toISOString() }).eq('id', gw.id).eq('status', 'active');
    return res.json({ ok: true });
  }

  if (action === 'gw_draw') return draw(gw, body, res, issuer);
  return res.status(400).json({ error: 'bad_action' });
}

/* ---------------- підсумки ---------------- */
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
async function allSubscribed(gw, userId) {
  for (const c of gw.channels || []) { if ((await isSubscribed(c.id, userId)) !== true) return false; }
  return true;
}
const winnerName = (w) => w.tg_username ? `@${esc(w.tg_username)}` : `<a href="tg://user?id=${Number(w.tg_id)}">${esc(w.tg_name || 'Player')}</a>`;

async function draw(gw, body, res, issuer) {
  if (gw.status !== 'active') return res.status(400).json({ error: 'Підсумки вже підведено або розіграш скасовано' });
  // захист від подвійного натискання: статус міняється атомарно, тільки один запит пройде далі
  const { data: locked } = await sb.from('zv_giveaways').update({ status: 'drawing' }).eq('id', gw.id).eq('status', 'active').select('id');
  if (!locked || !locked.length) return res.status(409).json({ error: 'Підсумки вже підводяться' });

  try {
    const { data: entries } = await sb.from('zv_giveaway_entries').select('tg_id, tg_username, tg_name, lang').eq('giveaway_id', gw.id).limit(100000);
    const slots = [];
    (gw.prizes || []).forEach(p => { for (let i = 0; i < p.count; i++) slots.push(p.tariff); });
    const winners = [];
    const started = Date.now();
    for (const e of shuffle(entries || [])) {
      if (winners.length >= slots.length || Date.now() - started > 7000) break;   // ліміт часу функції Vercel
      if (await allSubscribed(gw, e.tg_id)) winners.push(e);
    }

    const results = [];
    for (let i = 0; i < winners.length; i++) {
      const w = winners[i], tariff = slots[i];
      const isBeta = tariff === 'beta';
      const key = generateKey(isBeta ? 'ZB' : 'ZV');
      const { error } = await sb.from('licenses').insert({
        key_string: key, status: 'active', source: 'giveaway', channel: isBeta ? 'beta' : 'stable',
        tariff_days: isBeta ? 0 : Number(tariff), expires_at: null, activated_at: null,
        tg_id: w.tg_id, tg_username: w.tg_username || null, tg_name: w.tg_name || null, issued_by: `giveaway #${gw.id} (${issuer})`,
      });
      if (error) { console.error('[gw_draw] key', error.message); continue; }
      await sb.from('zv_giveaway_winners').insert({ giveaway_id: gw.id, tg_id: w.tg_id, tg_username: w.tg_username || null, tg_name: w.tg_name || null, key_string: key, tariff });
      const L = BOT[botLang(w.lang)] || BOT.uk;
      const dm = await tgApi('sendMessage', { chat_id: w.tg_id, parse_mode: 'HTML', text: fill(L.win, { title: esc(gw.title), prize: esc(PRIZE[botLang(w.lang)][tariff]), key }) });
      results.push({ tg_id: w.tg_id, tg_username: w.tg_username, tg_name: w.tg_name, key_string: key, tariff, notified: !!dm.ok });
    }

    await sb.from('zv_giveaways').update({ status: 'finished', finished_at: new Date().toISOString() }).eq('id', gw.id);

    if (body.announce) {
      // підсумки — тією ж мовою, якою був пост у цьому каналі
      for (const p of (gw.posts || []).filter(p => p.title !== 'me')) {
        const pl = postLang(gw, p.lang);
        const L = BOT[pl];
        const list = results.length ? results.map((r, i) => `${i + 1}. ${winnerName(r)} — ${esc(PRIZE[pl][r.tariff])}`).join('\n') : L.noWinners;
        const text = fill(L.results, { title: esc(gw.title), n: (entries || []).length, list });
        await tgApi('sendMessage', { chat_id: p.chat_id, text, parse_mode: 'HTML', reply_to_message_id: p.message_id, allow_sending_without_reply: true });
      }
    }
    return res.json({ ok: true, entries: (entries || []).length, winners: results });
  } catch (e) {
    console.error('[gw_draw]', e);
    await sb.from('zv_giveaways').update({ status: 'active' }).eq('id', gw.id).eq('status', 'drawing');
    return res.status(500).json({ error: 'Помилка під час підсумків, спробуй ще раз' });
  }
}

/* ---------------- бот ---------------- */
function subsKeyboard(gw, L) {
  const rows = (gw.channels || []).map(c => [{ text: `📢 ${c.title}`, url: c.link }]);
  rows.push([{ text: L.check, callback_data: `gw_check:${gw.id}` }]);
  return { inline_keyboard: rows };
}

/** Спроба записати учасника. Повертає текст відповіді та клавіатуру. */
async function tryJoin(gw, from) {
  const L = BOT[botLang(from.language_code)];
  if (!gw) return { text: L.notFound };
  if (gw.status !== 'active') return { text: L.ended };
  if (new Date(gw.ends_at).getTime() < Date.now()) return { text: L.closed };
  const date = fmtDate(gw.ends_at, botLang(from.language_code));

  const { data: was } = await sb.from('zv_giveaway_entries').select('n').eq('giveaway_id', gw.id).eq('tg_id', from.id).maybeSingle();
  const missing = [];
  for (const c of gw.channels || []) { if ((await isSubscribed(c.id, from.id)) !== true) missing.push(c); }
  if (missing.length) {
    return { text: fill(L.needSub, { title: esc(gw.title) }), markup: subsKeyboard({ ...gw, channels: missing }, L), missing };
  }
  if (was) return { text: fill(L.already, { n: was.n, date }) };

  const n = (await entriesCount(gw.id)) + 1;
  const { error } = await sb.from('zv_giveaway_entries').insert({
    giveaway_id: gw.id, tg_id: from.id, tg_username: from.username || null,
    tg_name: [from.first_name, from.last_name].filter(Boolean).join(' ').slice(0, 64) || null,
    lang: botLang(from.language_code), n,
  });
  if (error && error.code !== '23505') { console.error('[gw join]', error.message); return { text: L.notFound }; }
  return { text: fill(L.joined, { title: esc(gw.title), n, date }) };
}

export async function giveawayStart(msg, idStr) {
  const from = msg.from || {};
  const L = BOT[botLang(from.language_code)];
  if (!from.id || from.is_bot || msg.sender_chat) return tgApi('sendMessage', { chat_id: msg.chat.id, text: L.noUser });
  const r = await tryJoin(await getGw(idStr), from);
  return tgApi('sendMessage', { chat_id: msg.chat.id, text: r.text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: r.markup });
}

export async function giveawayCallback(cq) {
  const id = String(cq.data || '').split(':')[1];
  const from = cq.from || {};
  const L = BOT[botLang(from.language_code)];
  const r = await tryJoin(await getGw(id), from);
  if (r.missing) {
    await tgApi('answerCallbackQuery', { callback_query_id: cq.id, show_alert: true, text: fill(L.missing, { list: r.missing.map(c => c.title).join(', ') }).slice(0, 190) });
    return;
  }
  await tgApi('answerCallbackQuery', { callback_query_id: cq.id });
  if (cq.message) await tgApi('editMessageText', { chat_id: cq.message.chat.id, message_id: cq.message.message_id, text: r.text, parse_mode: 'HTML', disable_web_page_preview: true });
}

/* ---------------- налаштування бота ---------------- */
export async function botStatus(siteBase) {
  const me = await botMe();
  const info = await tgApi('getWebhookInfo');
  const want = `${siteBase}/api/telegram-webhook`;
  const w = info.ok ? info.result : {};
  return {
    bot: me ? `@${me.username}` : null,
    webhook_url: w.url || null,
    webhook_ok: w.url === want,
    pending: w.pending_update_count || 0,
    last_error: w.last_error_message || null,
    last_error_at: w.last_error_date ? new Date(w.last_error_date * 1000).toISOString() : null,
  };
}
export async function botSetup(siteBase) {
  const r = await tgApi('setWebhook', {
    url: `${siteBase}/api/telegram-webhook`,
    secret_token: webhookSecret(),
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: false,
    max_connections: 40,
  });
  return r.ok ? { ok: true } : { ok: false, error: r.description || 'setWebhook failed' };
}
