-- =====================================================================
--  ZONTAS VISUALS — платна біржа авторів, поповнення балансу, платне скидання HWID
--  Запускати ПІСЛЯ wallet_authors.sql. Supabase → SQL Editor → Run (можна повторно).
--
--  • Автор ставить ціну (у ZC, 1 ZC = 1 ₽; 0 = безкоштовно).
--  • Покупець платить монетами; автору зараховується 80 %, сайту лишається 20 %.
--  • Зароблене автор виводить через заявку → адмін виплачує і позначає «Виплачено».
--  • Платні паки лежать у ПРИВАТНОМУ сховищі: скачати можна тільки після покупки
--    (тимчасове посилання на 10 хв видає сервер).
-- =====================================================================

-- ---------- 1. Ціна і приватні файли ----------
alter table public.zv_author_items add column if not exists price     int not null default 0 check (price >= 0 and price <= 100000);
alter table public.zv_author_items add column if not exists file_path text;
-- старі публічні посилання → шлях у сховищі
update public.zv_author_items
   set file_path = regexp_replace(file_url, '^.*/storage/v1/object/public/author-packs/', ''), file_url = null
 where file_url like '%/storage/v1/object/public/author-packs/%' and file_path is null;
update storage.buckets set public = false where id = 'author-packs';

-- ---------- 2. Покупки і заробіток авторів ----------
create table if not exists public.zv_author_purchases (
  owner       text   not null,                 -- гаманець покупця: acc:<uuid> | tg:<id>
  item_id     bigint not null references public.zv_author_items(id) on delete cascade,
  price       int    not null,
  author      text   not null,
  author_cut  int    not null,
  created_at  timestamptz not null default now(),
  primary key (owner, item_id)
);
create index if not exists zv_author_purchases_author_idx on public.zv_author_purchases (author, created_at desc);

create table if not exists public.zv_author_earnings (
  author  text primary key,
  earned  bigint not null default 0,            -- усього зароблено (80 %)
  paid    bigint not null default 0             -- уже виплачено
);
create table if not exists public.zv_author_payouts (
  id          bigserial primary key,
  author      text not null,
  amount      bigint not null check (amount > 0),
  contact     text,
  status      text not null default 'pending' check (status in ('pending', 'paid', 'rejected')),
  created_at  timestamptz not null default now(),
  done_at     timestamptz,
  done_by     text
);
create index if not exists zv_author_payouts_status_idx on public.zv_author_payouts (status, id desc);
alter table public.zv_author_purchases enable row level security;
alter table public.zv_author_earnings  enable row level security;
alter table public.zv_author_payouts   enable row level security;
revoke all on public.zv_author_purchases, public.zv_author_earnings, public.zv_author_payouts from anon, authenticated;

-- Купити: атомарно списує монети, записує покупку, зараховує автору 80 %.
-- p_buyer_names — Telegram-ніки покупця (свої речі купувати не можна).
create or replace function public.zv_buy_item(p_owner text, p_item bigint, p_buyer_names text[])
returns jsonb language plpgsql security definer set search_path = public as $$
declare it public.zv_author_items%rowtype; cut int; b bigint;
begin
  select * into it from public.zv_author_items where id = p_item for share;
  if not found or it.status <> 'published' then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if it.price <= 0 then return jsonb_build_object('ok', false, 'error', 'free'); end if;
  if lower(it.author) = any (select lower(x) from unnest(coalesce(p_buyer_names, '{}')) x) then
    return jsonb_build_object('ok', false, 'error', 'own_item');
  end if;
  if exists (select 1 from public.zv_author_purchases where owner = p_owner and item_id = p_item) then
    return jsonb_build_object('ok', false, 'error', 'already_bought');
  end if;
  update public.zv_wallet set balance = balance - it.price, updated_at = now()
   where owner = p_owner and balance >= it.price returning balance into b;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_enough', 'price', it.price); end if;
  cut := floor(it.price * 0.8);
  insert into public.zv_author_purchases (owner, item_id, price, author, author_cut) values (p_owner, p_item, it.price, it.author, cut);
  insert into public.zv_wallet_tx (owner, amount, kind, ref) values (p_owner, -it.price, 'item', 'item:' || p_item);
  insert into public.zv_author_earnings as e (author, earned) values (it.author, cut)
  on conflict (author) do update set earned = e.earned + cut;
  update public.zv_author_items set downloads = downloads + 1 where id = p_item;
  return jsonb_build_object('ok', true, 'balance', b, 'price', it.price);
exception when unique_violation then
  raise exception 'already_bought';   -- паралельна покупка: транзакція відкочується, монети не списуються
end $$;

-- Заявка на виплату: не більше, ніж доступно (зароблено − виплачено − вже в заявках)
create or replace function public.zv_payout_request(p_author text, p_amount bigint, p_contact text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare e public.zv_author_earnings%rowtype; pend bigint; avail bigint;
begin
  select * into e from public.zv_author_earnings where author = p_author for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'nothing'); end if;
  select coalesce(sum(amount), 0) into pend from public.zv_author_payouts where author = p_author and status = 'pending';
  avail := e.earned - e.paid - pend;
  if p_amount is null or p_amount < 100 then return jsonb_build_object('ok', false, 'error', 'min_100'); end if;
  if p_amount > avail then return jsonb_build_object('ok', false, 'error', 'not_enough', 'available', avail); end if;
  insert into public.zv_author_payouts (author, amount, contact) values (p_author, p_amount, left(coalesce(p_contact, ''), 120));
  return jsonb_build_object('ok', true, 'available', avail - p_amount);
end $$;

-- Адмін позначає виплату
create or replace function public.zv_payout_mark(p_id bigint, p_status text, p_by text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p public.zv_author_payouts%rowtype;
begin
  if p_status not in ('paid', 'rejected') then return jsonb_build_object('ok', false, 'error', 'bad_status'); end if;
  select * into p from public.zv_author_payouts where id = p_id for update;
  if not found or p.status <> 'pending' then return jsonb_build_object('ok', false, 'error', 'not_pending'); end if;
  update public.zv_author_payouts set status = p_status, done_at = now(), done_by = left(p_by, 64) where id = p_id;
  if p_status = 'paid' then update public.zv_author_earnings set paid = paid + p.amount where author = p.author; end if;
  return jsonb_build_object('ok', true);
end $$;

-- ---------- 3. Поповнення через CryptoBot (рівно один раз на рахунок) ----------
create unique index if not exists zv_wallet_tx_topup_uq on public.zv_wallet_tx (ref) where kind = 'topup';
create or replace function public.zv_wallet_topup(p_owner text, p_amount bigint, p_invoice text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b bigint;
begin
  if p_amount is null or p_amount <= 0 or p_amount > 1000000 then return jsonb_build_object('ok', false, 'error', 'bad_amount'); end if;
  begin
    insert into public.zv_wallet_tx (owner, amount, kind, ref) values (p_owner, p_amount, 'topup', 'invoice:' || p_invoice);
  exception when unique_violation then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end;
  insert into public.zv_wallet as w (owner, balance) values (p_owner, p_amount)
  on conflict (owner) do update set balance = w.balance + p_amount, updated_at = now()
  returning balance into b;
  return jsonb_build_object('ok', true, 'balance', b);
end $$;

-- ---------- 4. Скидання HWID із сайту: ПЛАТНЕ — ціна як підписка на 30 днів (списується з монет) ----------
alter table public.licenses add column if not exists hwid_reset_at timestamptz;
drop function if exists public.zv_hwid_reset(text);
create or replace function public.zv_hwid_reset_paid(p_key text, p_owner text, p_price bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare l public.licenses%rowtype; b bigint;
begin
  if p_price is null or p_price <= 0 then return jsonb_build_object('ok', false, 'error', 'bad_price'); end if;
  select * into l from public.licenses where key_string = upper(trim(p_key)) for update;
  if not found or l.status is distinct from 'active' then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if l.zv_hwid is null then return jsonb_build_object('ok', false, 'error', 'not_bound'); end if;
  -- списання і скидання — в одній транзакції: або обидва, або нічого
  update public.zv_wallet set balance = balance - p_price, updated_at = now()
   where owner = p_owner and balance >= p_price returning balance into b;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_enough', 'price', p_price); end if;
  insert into public.zv_wallet_tx (owner, amount, kind, ref) values (p_owner, -p_price, 'hwid', l.key_string);
  update public.licenses set zv_hwid = null, hwid_at = null, hwid_reset_at = now() where key_string = l.key_string;
  return jsonb_build_object('ok', true, 'balance', b, 'price', p_price);
end $$;

-- ---------- 5. Гаманці при привʼязці Telegram → акаунт: покупки теж переїжджають ----------
create or replace function public.zv_wallet_merge(p_from text, p_to text)
returns bigint language plpgsql security definer set search_path = public as $$
declare amt bigint;
begin
  if p_from = p_to then return 0; end if;
  insert into public.zv_author_purchases (owner, item_id, price, author, author_cut, created_at)
  select p_to, item_id, price, author, author_cut, created_at from public.zv_author_purchases where owner = p_from
  on conflict do nothing;
  delete from public.zv_author_purchases where owner = p_from;
  select balance into amt from public.zv_wallet where owner = p_from for update;
  if not found or amt <= 0 then return 0; end if;
  update public.zv_wallet set balance = 0, updated_at = now() where owner = p_from;
  insert into public.zv_wallet_tx (owner, amount, kind, ref) values (p_from, -amt, 'merge', p_to);
  perform public._zv_wallet_add(p_to, amt, 'merge', p_from);
  return amt;
end $$;

do $$
declare f text;
begin
  foreach f in array array['zv_buy_item(bigint)', 'zv_buy_item(text,bigint,text[])', 'zv_payout_request(text,bigint,text)', 'zv_payout_mark(bigint,text,text)',
    'zv_wallet_topup(text,bigint,text)', 'zv_hwid_reset_paid(text,text,bigint)', 'zv_wallet_merge(text,text)'] loop
    if to_regprocedure('public.' || f) is not null then
      execute format('revoke all on function public.%s from public, anon, authenticated', f);
      execute format('grant execute on function public.%s to service_role', f);
    end if;
  end loop;
end $$;

-- ---------- 6. Каталог і лаунчер ----------
create or replace function public.get_author_catalog()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'kind', kind, 'author', author, 'promo', promo, 'title', title, 'description', description,
    'mc_version', mc_version, 'images', images, 'file_size', file_size, 'price', price,
    'downloads', downloads, 'updated_at', updated_at) order by downloads desc, updated_at desc), '[]'::jsonb)
  from (select * from public.zv_author_items where status = 'published' order by updated_at desc limit 200) t
$$;

-- Лаунчер отримує тільки безкоштовне + куплене власником цього ключа.
-- Файл паку — без посилання: тимчасове посилання лаунчер бере в сервера (/api/my-keys, pack_url).
create or replace function public.zv_author_content(p_key text, p_hwid text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s jsonb; l public.licenses%rowtype; owners text[];
begin
  s := public._zv_license_status(p_key, p_hwid, false);
  if not coalesce((s->>'ok')::boolean, false) then return jsonb_build_object('ok', false, 'error', coalesce(s->>'error', 'auth')); end if;
  select * into l from public.licenses where key_string = upper(trim(p_key));
  owners := array_remove(array[case when l.user_id is not null then 'acc:' || l.user_id end,
                               case when l.tg_id is not null then 'tg:' || l.tg_id end], null);
  return jsonb_build_object('ok', true, 'items', coalesce((select jsonb_agg(jsonb_build_object(
      'id', i.id, 'kind', i.kind, 'author', i.author, 'title', i.title, 'mc_version', i.mc_version,
      'data', case when i.kind = 'config' then i.data end,
      'has_file', i.file_path is not null, 'file_size', i.file_size, 'updated_at', i.updated_at) order by i.id)
    from public.zv_author_items i
   where i.status = 'published'
     and (i.price = 0 or exists (select 1 from public.zv_author_purchases p where p.item_id = i.id and p.owner = any (owners)))), '[]'::jsonb));
end $$;

NOTIFY pgrst, 'reload schema';
