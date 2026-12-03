-- Zontas: налаштування, які адмін змінює на сайті (ціни підписок, % при продажу ключа).
-- Supabase → SQL Editor → Run. Доступ тільки з сервера сайту (service_role).
create table if not exists public.zv_settings (
  key         text primary key,
  value       jsonb not null,
  updated_by  text,
  updated_at  timestamptz not null default now()
);
alter table public.zv_settings enable row level security;
revoke all on public.zv_settings from anon, authenticated;

-- продаж ключа: 50 % від його ціни (можна змінити в адмінці)
insert into public.zv_settings (key, value) values ('key_sell_percent', '50'::jsonb)
on conflict (key) do nothing;
