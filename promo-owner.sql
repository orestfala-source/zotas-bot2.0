-- =====================================================================
--  ZONTAS VISUALS — привязка промокодов к аккаунтам сайта
--  Supabase → SQL Editor → вставь и нажми Run (можно запускать повторно).
--  owner_username — имя владельца (Telegram / логин), как раньше.
--  owner_uid      — UID аккаунта Zontas (auth.users.id), если код привязан к аккаунту.
--  owner_label    — отображаемое имя владельца в кабинете/админке.
-- =====================================================================
alter table public.promo_codes add column if not exists owner_uid uuid;
alter table public.promo_codes add column if not exists owner_label text;
create index if not exists promo_codes_owner_uid_idx on public.promo_codes (owner_uid);
notify pgrst, 'reload schema';
