-- =====================================================================
--  ZONTAS VISUALS — змінний банер особистого кабінету
--  Запустити один раз у Supabase → SQL Editor → Run.
--  Після цього банер зберігається в профілі назавжди і доступний
--  з будь-якого пристрою (не тільки в поточному браузері).
-- =====================================================================

alter table public.zv_profiles add column if not exists banner_url text;

-- Збереження банера (тільки для власного акаунта)
create or replace function public.zv_set_banner(p_url text)
returns void language plpgsql security definer set search_path = public as $$
declare
  u uuid := auth.uid();
begin
  if u is null then raise exception 'need_login'; end if;
  if p_url is not null and p_url !~ '^https://gczypvqctklayezlvdss\.supabase\.co/storage/v1/object/public/avatars/' then
    raise exception 'bad_url';
  end if;
  update public.zv_profiles set banner_url = p_url where user_id = u;
end $$;

-- Читання банера поточного користувача
create or replace function public.zv_my_banner()
returns text language sql security definer stable set search_path = public as $$
  select banner_url from public.zv_profiles where user_id = auth.uid();
$$;

revoke all on function public.zv_set_banner(text) from public, anon;
revoke all on function public.zv_my_banner() from public, anon;
grant execute on function public.zv_set_banner(text) to authenticated;
grant execute on function public.zv_my_banner() to authenticated;

notify pgrst, 'reload schema';
