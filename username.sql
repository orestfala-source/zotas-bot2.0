-- =====================================================================
--  ZONTAS VISUALS — зміна імені (логіна) акаунта сайту
--  Supabase → SQL Editor → встав і натисни Run (можна запускати повторно).
--  Правила: 3–16 символів (латиниця, цифри, _), ім'я унікальне, змінювати можна раз на 7 днів.
--  Після зміни вхід працює вже з новим логіном (пароль той самий).
-- =====================================================================
alter table public.zv_profiles add column if not exists username_changed_at timestamptz;

create or replace function public.zv_set_username(p_login text)
returns json language plpgsql security definer set search_path = public as $$
declare
  u    uuid := auth.uid();
  nm   text := trim(coalesce(p_login, ''));
  r    public.zv_profiles;
begin
  if u is null then raise exception 'need_login'; end if;
  if nm !~ '^[A-Za-z0-9_]{3,16}$' then raise exception 'bad_username'; end if;
  if lower(nm) in ('admin', 'administrator', 'zontas', 'zontasvisuals', 'support', 'moderator', 'system', 'root', 'dev')
     or lower(nm) like 'user\_%' then
    raise exception 'reserved_username';
  end if;
  perform public.zv_my_profile();                                   -- профіль має існувати
  select * into r from public.zv_profiles where user_id = u for update;
  if lower(r.username) = lower(nm) and r.username = nm then return json_build_object('ok', true, 'username', nm); end if;
  if r.username_changed_at is not null and r.username_changed_at > now() - interval '7 days'
     and lower(r.username) <> lower(nm) then
    raise exception 'too_soon';
  end if;
  if exists (select 1 from public.zv_profiles where lower(username) = lower(nm) and user_id <> u) then
    raise exception 'username_taken';
  end if;
  update public.zv_profiles
     set username = nm,
         username_changed_at = case when lower(r.username) <> lower(nm) then now() else username_changed_at end
   where user_id = u;
  update auth.users set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('username', nm) where id = u;
  return json_build_object('ok', true, 'username', nm);
exception when unique_violation then raise exception 'username_taken';
end $$;
revoke all on function public.zv_set_username(text) from public, anon;
grant execute on function public.zv_set_username(text) to authenticated;

NOTIFY pgrst, 'reload schema';
