-- =====================================================================
--  ZONTAS VISUALS — захист бази
--  Supabase → SQL Editor → встав і натисни Run (можна запускати повторно).
--  У кінці скрипт покаже звіт: якщо там є рядки з ⚠️ — надішли їх мені.
-- =====================================================================

-- 1. Ліміт запитів (перебір пароля адмінки, ключів, промокодів)
create table if not exists public.zv_rate (
  k        text primary key,
  n        int not null default 0,
  reset_at timestamptz not null
);
alter table public.zv_rate enable row level security;
revoke all on public.zv_rate from anon, authenticated;

create or replace function public.zv_hit(p_key text, p_limit int, p_window int)
returns boolean language plpgsql security definer set search_path = public as $$
declare cnt int;
begin
  insert into zv_rate as r (k, n, reset_at) values (p_key, 1, now() + make_interval(secs => p_window))
  on conflict (k) do update
     set n = case when r.reset_at < now() then 1 else r.n + 1 end,
         reset_at = case when r.reset_at < now() then now() + make_interval(secs => p_window) else r.reset_at end
  returning n into cnt;
  if random() < 0.01 then delete from zv_rate where reset_at < now() - interval '1 day'; end if;  -- прибирання
  return cnt <= p_limit;
end $$;
revoke all on function public.zv_hit(text, int, int) from public, anon, authenticated;
grant execute on function public.zv_hit(text, int, int) to service_role;

-- 2. Одна оплата = один ключ (навіть якщо прийде 10 перевірок одночасно)
alter table public.licenses add column if not exists invoice_id text;
create unique index if not exists licenses_invoice_id_uq on public.licenses (invoice_id) where invoice_id is not null;

-- 3. Рахунки, які ще не оплачені: ключ видасться, навіть якщо покупець закрив сайт
create table if not exists public.zv_invoices (
  invoice_id text primary key,
  tg_id      bigint,
  user_id    uuid,
  status     text not null default 'active',
  created_at timestamptz not null default now()
);
create index if not exists zv_invoices_tg_idx   on public.zv_invoices (tg_id);
create index if not exists zv_invoices_user_idx on public.zv_invoices (user_id);
alter table public.zv_invoices enable row level security;
revoke all on public.zv_invoices from anon, authenticated;

-- 4. ГОЛОВНЕ: таблиці з ключами, промокодами, відгуками не читаються публічним ключем сайту.
--    Сервер (service_role) працює як і раніше. Існуючі політики не чіпаємо.
do $$
declare t text;
begin
  foreach t in array array['licenses', 'promo_codes', 'reviews', 'zv_profiles', 'zv_ratings', 'zv_matches'] loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
    end if;
  end loop;
end $$;
-- запис/видалення ключів напряму з браузера — заборонено завжди
do $$ begin
  if to_regclass('public.licenses') is not null then
    revoke insert, update, delete, truncate on public.licenses from anon, authenticated;
  end if;
end $$;

NOTIFY pgrst, 'reload schema';

-- 5. ЗВІТ: що ще відкрито для публічного ключа (anon / authenticated)
select '⚠️ таблиця без RLS: ' || c.relname as "перевірка"
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
union all
select '⚠️ політика відкриває ' || p.tablename || ' (' || p.cmd || ') для ' || array_to_string(p.roles, ',') || ': ' || coalesce(p.qual, 'true')
  from pg_policies p
 where p.schemaname = 'public'
   and p.tablename in ('licenses', 'promo_codes', 'zv_invoices', 'zv_giveaways', 'zv_giveaway_entries', 'zv_giveaway_winners')
   and (p.roles && array['anon', 'public', 'authenticated']::name[])
union all
select '✅ перевірку завершено' ;
