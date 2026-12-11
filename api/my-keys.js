import { createClient } from '@supabase/supabase-js';
import { resolveBuyer, accountKeysQuery } from '../lib/account.js';
import { finalizePending } from '../lib/payments.js';
import { dbFail, limited, clientIp } from '../lib/security.js';
import { walletInfo, buyWithCoins, mergeWallets, redeemKey, keySellAmount } from '../lib/wallet.js';
import { authorAction } from '../lib/authors.js';
import { marketAction, launcherPackUrl, launcherModUrl } from '../lib/market.js';
import { cosmeticAction } from '../lib/cosmetics.js';
import { adventState, adventOpen } from '../lib/promo.js';
import { subscriptionState, cardsState, cardsOpen, syncSubscriptionsFromKeys } from '../lib/subscriptions.js';

const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

// Возвращает оплаченные ключи текущего Telegram-аккаунта, которые ещё не истекли
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  // лаунчер (ключ + ПК, без акаунта): тимчасове посилання на куплений / безкоштовний ресурс-пак
  if (req.body?.action === 'pack_url') {
    if (await limited(req, res, 'pack-url', 120, 3600)) return;
    try { return await launcherPackUrl(req.body, res); } catch (e) { return dbFail(res, 'pack_url', e); }
  }
  // лаунчер: тимчасове посилання на jar моду (перевірка ключа + ПК)
  if (req.body?.action === 'mod_url') {
    if (await limited(req, res, 'mod-url', 120, 3600)) return;
    try { return await launcherModUrl(req.body, res, clientIp(req)); } catch (e) { return dbFail(res, 'mod_url', e); }
  }
  const buyer = await resolveBuyer(req.body);
  if (!buyer) return res.status(401).json({ error: 'need_login' });

  // Додаткові дії покупця живуть тут, бо в папці api максимум 12 файлів:
  // wallet / wallet_buy — монети ZC; author_* — студія автора (конфіги, ресурс-паки)
  const action = String(req.body?.action || '');
  if (action) {
    try {
      if (action === 'wallet') return res.json(await walletInfo(buyer));
      // підписка на акаунт (замість списку ключів)
      if (action === 'subscription') {
        await syncSubscriptionsFromKeys(buyer);
        return res.json(await subscriptionState(buyer));
      }
      // щоденні картки: 3 відкриття на день
      if (action === 'cards') return res.json(await cardsState(buyer));
      if (action === 'card_open') {
        if (await limited(req, res, 'cards', 40, 3600)) return;
        await mergeWallets(buyer);
        const r = await cardsOpen(buyer);
        return r && r.ok ? res.json(r) : res.status(400).json(r || { error: 'error' });
      }
      // прив'язка ніка Minecraft до акаунта (косметика одягається за ніком)
      if (action === 'nick_bind') {
        if (await limited(req, res, 'nick-bind', 30, 3600)) return;
        if (!buyer.uid) return res.status(401).json({ error: 'need_account' });
        const nick = String(req.body.nick || '').trim().toLowerCase().slice(0, 16);
        if (!/^[a-z0-9_]{3,16}$/.test(nick)) return res.status(400).json({ error: 'bad_nick' });
        const { data: taken } = await sb.from('zv_profiles').select('user_id')
          .ilike('mc_nick', nick).neq('user_id', buyer.uid).maybeSingle();
        if (taken) return res.status(409).json({ error: 'nick_taken' });
        await sb.from('zv_profiles').update({ mc_nick: nick }).eq('user_id', buyer.uid);
        return res.json({ ok: true, nickname: nick });
      }
      // адвент-календар (1–25 грудня): стан і відкриття дверцят; нагорода рахується в базі
      if (action === 'advent') return res.json(await adventState(buyer));
      if (action === 'advent_open') {
        if (await limited(req, res, 'advent', 40, 3600)) return;
        await mergeWallets(buyer);
        const r = await adventOpen(buyer, req.body.day);
        return r && r.ok ? res.json(r) : res.status(400).json(r || { error: 'error' });
      }
      if (action === 'wallet_buy') {
        if (await limited(req, res, 'wallet-buy', 10, 600)) return;
        const r = await buyWithCoins(buyer, req.body.tariffId, req.body.promo);
        return r.error ? res.status(400).json(r) : res.json(r);
      }
      if (action === 'key_sell') {
        // продати свій ще не активований ключ сайту: ключ зникає, на баланс — % від його ціни
        if (await limited(req, res, 'key-sell', 10, 600)) return;
        const key = String(req.body.key || '').trim().toUpperCase().slice(0, 40);
        const { data: lic } = await sb.from('licenses').select('*').eq('key_string', key).maybeSingle();
        const mine = lic && lic.status === 'active' && (
          (buyer.uid && (lic.user_id === buyer.uid || (buyer.email && String(lic.email || '').toLowerCase() === buyer.email))) ||
          (buyer.tg && String(lic.tg_id) === String(buyer.tg.id)));
        if (!mine) return res.status(404).json({ error: 'not_found' });
        if (lic.activated_at || lic.zv_hwid) return res.status(400).json({ error: 'already_activated' });
        if (req.body.quote) return res.json({ coins: await keySellAmount(lic) });
        await mergeWallets(buyer);
        const r = await redeemKey(lic, buyer);
        return r && r.ok ? res.json({ coins: r.amount, balance: r.balance }) : res.status(400).json({ error: (r && r.error) || 'error' });
      }
      if (['item_buy', 'my_items', 'pack_download', 'hwid_reset'].includes(action)) {
        if (action !== 'my_items' && await limited(req, res, 'market', 60, 3600)) return;
        return await marketAction(action, req.body, buyer, res);
      }
      if (['cosmetic_owned', 'cosmetic_buy', 'cosmetic_wear'].includes(action)) {
        if (action !== 'cosmetic_owned' && await limited(req, res, 'cosmetic-buy', 60, 3600)) return;
        return await cosmeticAction(action, req.body, buyer, res);
      }
      if (action.startsWith('author_')) {
        if (action !== 'author_me' && await limited(req, res, 'author', 60, 3600)) return;
        return await authorAction(action, req.body, buyer, res);
      }
      return res.status(400).json({ error: 'bad_action' });
    } catch (e) { return dbFail(res, `my-keys:${action}`, e); }
  }

  // оплатив, але закрив сайт до підтвердження — видаємо ключ зараз
  await finalizePending(buyer);

  // Відкрили сайт у Telegram і увійшли в акаунт Zontas — привʼязуємо Telegram до акаунта,
  // а ключі, куплені через Telegram, — до цього акаунта
  if (buyer.kind === 'tg' && buyer.uid && buyer.tg && buyer.tg.id) {
    try {
      await sb.from('zv_profiles').update({ tg_username: buyer.tg.username || null, tg_id: buyer.tg.id }).eq('user_id', buyer.uid);
      await sb.from('licenses').update({ user_id: buyer.uid }).eq('tg_id', buyer.tg.id).is('user_id', null);
    } catch (e) { console.warn('[my-keys] tg link', e); }
  }

  // ключі, куплені поза сайтом, теж дають підписку
  await syncSubscriptionsFromKeys(buyer);

  let q;
  if (buyer.kind === 'account') {
    q = accountKeysQuery(sb.from('licenses').select('*'), buyer)
      .eq('status', 'active').order('created_at', { ascending: false });
  } else {
  const user = buyer.tg;

  // запам'ятовуємо актуальний username власника (міг змінитися в Telegram)
  if (user.username) {
    await sb.from('licenses').update({ tg_username: user.username }).eq('tg_id', user.id).in('source', ['payment', 'giveaway', 'coins']);
  }

  q = sb
    .from('licenses')
    .select('*')
    .eq('tg_id', user.id)
    .eq('status', 'active')
    .in('source', ['payment', 'giveaway', 'coins'])
    .order('created_at', { ascending: false });
  }
  let { data, error } = await q;
  // Telegram + акаунт сайту одночасно — показуємо ключі з обох
  if (!error && buyer.kind === 'tg' && buyer.uid) {
    const { data: more } = await accountKeysQuery(sb.from('licenses').select('*'), buyer).eq('status', 'active');
    const seen = new Set((data || []).map(k => k.key_string));
    data = [...(data || []), ...(more || []).filter(k => !seen.has(k.key_string))];
  }
  if (error) return dbFail(res, 'my-keys', error);

  const now = Date.now();
  const alive = (data || []).filter(k => !k.expires_at || new Date(k.expires_at).getTime() > now);
  // прихований license підписки не показуємо як окремий ключ
  const visible = alive.filter(k => k.source !== 'subscription');

  // рейтинг шахи / карти: лаунчер закріплює нік за ключем (licenses.nickname),
  // а рахує рейтинг у zv_chess_rating / zv_card_rating
  const nickOf = {}, chess = {}, cardRatings = {};
  if (visible.length) {
    try {
      const { data: nn } = await sb.from('licenses').select('key_string, nickname').in('key_string', visible.map(k => k.key_string));
      (nn || []).forEach(r => { if (r.nickname) nickOf[r.key_string] = r.nickname; });
      const nicks = [...new Set(Object.values(nickOf))];
      if (nicks.length) {
        const [c1, c2] = await Promise.all([
          sb.from('zv_chess_rating').select('nick, rating, games, wins').in('nick', nicks),
          sb.from('zv_card_rating').select('nick, rating, games, wins').in('nick', nicks),
        ]);
        (c1.data || []).forEach(r => { chess[r.nick] = r; });
        (c2.data || []).forEach(r => { cardRatings[r.nick] = r; });
      }
    } catch (e) { console.warn('[my-keys] ratings', e); }
  }
  const one = (r) => ({ rating: r?.rating ?? 100, games: r?.games ?? 0, wins: r?.wins ?? 0 });
  const ratingOf = (key) => {
    const nick = nickOf[key];
    return { nick: nick || null, chess: one(nick && chess[nick]), cards: one(nick && cardRatings[nick]) };
  };

  const keys = visible
    .map(k => ({
      rating: ratingOf(k.key_string),
      key: k.key_string,
      tariff_days: Number(k.tariff_days),
      activated_at: k.activated_at,
      expires_at: k.expires_at,
      forever: Number(k.tariff_days) === 0,
      channel: k.channel || 'stable',
      hwid_bound: !!k.zv_hwid,
      hwid_reset_at: k.hwid_reset_at || null,
    }));

  const [subscription, cards] = await Promise.all([subscriptionState(buyer), cardsState(buyer)]);
  res.json({ keys, subscription, cards });
}
