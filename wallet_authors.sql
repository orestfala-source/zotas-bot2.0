-- =====================================================================
--  ZONTAS VISUALS — монети (ZC) і контент авторів (конфіги + ресурс-паки)
--  Supabase → SQL Editor → встав і натисни Run (можна запускати повторно).
--  Потрібні schema.sql лаунчера (функція _zv_license_status) і security.sql.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. МОНЕТИ. 1 ZC = 1 ₽. Тратяться тільки на сайті.
--    Власник гаманця: 'acc:<uuid>' (акаунт сайту) або 'tg:<id>' (тільки Telegram).
-- ---------------------------------------------------------------------
create table if not exists public.zv_wallet (
  owner      text primary key,
  balance    bigint not null default 0 check (balance >= 0),
  updated_at timestamptz not null default now()
);
create table if not exists public.zv_wallet_tx (
  id         bigserial primary key,
  owner      text not null,
  amount     bigint not null,               -- + зарахування, − витрата
  kind       text not null,                 -- redeem | purchase | refund | merge | admin
  ref        text,                          -- ключ / тариф
  created_at timestamptz not null default now()
);
create index if not exists zv_wallet_tx_owner_idx on public.zv_wallet_tx (owner, id desc);
alter table public.zv_wallet    enable row level security;
alter table public.zv_wallet_tx enable row level security;
revoke all on public.zv_wallet, public.zv_wallet_tx from anon, authenticated;

alter table public.licenses add column if not exists redeemed_to text;
alter table public.licenses add column if not exists redeemed_at timestamptz;

create or replace function public._zv_wallet_add(p_owner text, p_amount bigint, p_kind text, p_ref text)
returns bigint language plpgsql security definer set search_path = public as $$
declare b bigint;
begin
  insert into zv_wallet as w (owner, balance) values (p_owner, greatest(p_amount, 0))
  on conflict (owner) do update set balance = w.balance + p_amount, updated_at = now()
  returning balance into b;
  insert into zv_wallet_tx (owner, amount, kind, ref) values (p_owner, p_amount, p_kind, p_ref);
  return b;
end $$;

-- Ключ → монети. Атомарно: рядок ключа блокується, ключ стає 'redeemed' і більше ніде не працює.
-- Конвертувати можна тільки ще НЕ активований ключ, не DEV, не привʼязаний до чужого акаунта чи ПК.
create or replace function public.zv_wallet_redeem(p_key text, p_owner text, p_uid uuid, p_amount bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare l public.licenses%rowtype; k text := upper(trim(coalesce(p_key, ''))); b bigint;
begin
  if p_amount is null or p_amount <= 0 or p_amount > 100000 then return jsonb_build_object('ok', false, 'error', 'bad_amount'); end if;
  select * into l from public.licenses where key_string = k for update;
  if not found or l.status is distinct from 'active' then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if l.activated_at is not null or l.zv_hwid is not null then return jsonb_build_object('ok', false, 'error', 'already_activated'); end if;
  if coalesce(l.channel, 'stable') = 'dev' then return jsonb_build_object('ok', false, 'error', 'dev_key'); end if;
  if l.user_id is not null and l.user_id is distinct from p_uid then return jsonb_build_object('ok', false, 'error', 'other_account'); end if;
  update public.licenses set status = 'redeemed', redeemed_to = p_owner, redeemed_at = now() where key_string = k;
  b := public._zv_wallet_add(p_owner, p_amount, 'redeem', k);
  return jsonb_build_object('ok', true, 'amount', p_amount, 'balance', b);
end $$;

-- Витрата: списує тільки якщо вистачає (одним UPDATE — подвійна витрата неможлива)
create or replace function public.zv_wallet_spend(p_owner text, p_amount bigint, p_ref text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b bigint;
begin
  if p_amount is null or p_amount <= 0 then return jsonb_build_object('ok', false, 'error', 'bad_amount'); end if;
  update public.zv_wallet set balance = balance - p_amount, updated_at = now()
   where owner = p_owner and balance >= p_amount returning balance into b;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_enough'); end if;
  insert into public.zv_wallet_tx (owner, amount, kind, ref) values (p_owner, -p_amount, 'purchase', p_ref);
  return jsonb_build_object('ok', true, 'balance', b);
end $$;

create or replace function public.zv_wallet_refund(p_owner text, p_amount bigint, p_ref text)
returns bigint language sql security definer set search_path = public as $$
  select public._zv_wallet_add(p_owner, p_amount, 'refund', p_ref);
$$;

-- Telegram-гаманець переноситься на акаунт сайту, коли їх привʼязали
create or replace function public.zv_wallet_merge(p_from text, p_to text)
returns bigint language plpgsql security definer set search_path = public as $$
declare amt bigint;
begin
  if p_from = p_to then return 0; end if;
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
  foreach f in array array['_zv_wallet_add(text,bigint,text,text)', 'zv_wallet_redeem(text,text,uuid,bigint)',
    'zv_wallet_spend(text,bigint,text)', 'zv_wallet_refund(text,bigint,text)', 'zv_wallet_merge(text,text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 2. КОНТЕНТ АВТОРІВ. Автор = власник активного промокоду (promo_codes.owner_username).
--    Завантаження файлів — тільки через одноразові підписані посилання від сервера сайту.
-- ---------------------------------------------------------------------
create table if not exists public.zv_author_items (
  id           bigserial primary key,
  kind         text not null check (kind in ('config', 'resourcepack')),
  author       text not null,                         -- Telegram username автора (без @, малими)
  promo        text,
  title        text not null,
  description  text,
  mc_version   text,
  data         jsonb,                                 -- конфіг (пресет zontas-preset)
  file_url     text,                                  -- ресурс-пак (.zip у сховищі author-packs)
  file_size    bigint,
  images       jsonb not null default '[]'::jsonb,    -- публічні адреси картинок (author-media)
  status       text not null default 'published' check (status in ('published', 'hidden', 'removed')),
  downloads    int not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists zv_author_items_author_idx on public.zv_author_items (author);
alter table public.zv_author_items enable row level security;
revoke all on public.zv_author_items from anon, authenticated;

-- каталог для сайту (без даних конфігів)
create or replace function public.get_author_catalog()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'kind', kind, 'author', author, 'promo', promo, 'title', title, 'description', description,
    'mc_version', mc_version, 'images', images, 'file_url', file_url, 'file_size', file_size,
    'downloads', downloads, 'updated_at', updated_at) order by downloads desc, updated_at desc), '[]'::jsonb)
  from (select * from public.zv_author_items where status = 'published' order by updated_at desc limit 200) t
$$;
revoke all on function public.get_author_catalog() from public;
grant execute on function public.get_author_catalog() to anon, authenticated;

-- для ЛАУНЧЕРА: усе опубліковане — тільки з дійсним ключем (ключ + ПК)
create or replace function public.zv_author_content(p_key text, p_hwid text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s jsonb;
begin
  s := public._zv_license_status(p_key, p_hwid, false);
  if not coalesce((s->>'ok')::boolean, false) then return jsonb_build_object('ok', false, 'error', coalesce(s->>'error', 'auth')); end if;
  return jsonb_build_object('ok', true, 'items', coalesce((select jsonb_agg(jsonb_build_object(
      'id', id, 'kind', kind, 'author', author, 'title', title, 'mc_version', mc_version,
      'data', case when kind = 'config' then data end,
      'file_url', file_url, 'file_size', file_size, 'updated_at', updated_at) order by id)
    from public.zv_author_items where status = 'published'), '[]'::jsonb));
end $$;
revoke all on function public.zv_author_content(text, text) from public;
grant execute on function public.zv_author_content(text, text) to anon, authenticated;

-- лічильник завантажень (лаунчер викликає після встановлення)
create or replace function public.zv_author_downloaded(p_key text, p_hwid text, p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if coalesce((public._zv_license_status(p_key, p_hwid, false)->>'ok')::boolean, false) then
    update public.zv_author_items set downloads = downloads + 1 where id = p_id and status = 'published';
  end if;
end $$;
revoke all on function public.zv_author_downloaded(text, text, bigint) from public;
grant execute on function public.zv_author_downloaded(text, text, bigint) to anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. СХОВИЩА: картинки публічні, паки ПРИВАТНІ (див. market.sql); запис — ТІЛЬКИ через підписані посилання від сервера
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('author-media', 'author-media', true, 2097152, array['image/webp', 'image/png', 'image/jpeg'])
on conflict (id) do update set public = true, file_size_limit = 2097152, allowed_mime_types = array['image/webp', 'image/png', 'image/jpeg'];
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('author-packs', 'author-packs', false, 52428800, array['application/zip', 'application/x-zip-compressed', 'application/octet-stream'])
on conflict (id) do update set public = false, file_size_limit = 52428800,
  allowed_mime_types = array['application/zip', 'application/x-zip-compressed', 'application/octet-stream'];

NOTIFY pgrst, 'reload schema';
