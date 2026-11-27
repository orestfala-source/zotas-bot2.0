-- =====================================================================
--  ZONTAS VISUALS — рейтинг шахи / карти (привʼязаний до ліцензійного ключа)
--  Supabase → SQL Editor → встав і натисни Run (можна запускати повторно).
-- =====================================================================

-- 1. Рейтинг живе на ключі: передав ключ — передав і рейтинг
create table if not exists public.zv_ratings (
  key_string   text primary key,          -- = licenses.key_string
  chess        int  not null default 1000,
  chess_games  int  not null default 0,
  chess_wins   int  not null default 0,
  chess_peak   int  not null default 1000,
  cards        int  not null default 1000,
  cards_games  int  not null default 0,
  cards_wins   int  not null default 0,
  cards_peak   int  not null default 1000,
  updated_at   timestamptz not null default now()
);
alter table public.zv_ratings enable row level security;   -- напряму таблицю ніхто не читає

-- 2. Історія матчів (для захисту від повторних звітів і для статистики)
create table if not exists public.zv_matches (
  id          bigserial primary key,
  game        text not null check (game in ('chess', 'cards')),
  key_a       text not null,
  key_b       text,                      -- null = гра проти бота
  result      numeric not null check (result in (0, 0.5, 1)),   -- для гравця A: 1 перемога, 0.5 нічия, 0 поразка
  delta_a     int not null,
  delta_b     int,
  match_uid   text unique,               -- id матчу з лаунчера: той самий матч не зарахується двічі
  created_at  timestamptz not null default now()
);
create index if not exists zv_matches_key_a_idx on public.zv_matches (key_a);
create index if not exists zv_matches_key_b_idx on public.zv_matches (key_b);
alter table public.zv_matches enable row level security;

-- 3. Зарахувати матч (Elo, K=32; проти бота — бот має фіксовані 1200, K=16).
--    Викликає ТІЛЬКИ сервер (service_role): лаунчер / бекенд, не браузер.
create or replace function public.zv_report_match(
  p_game text, p_key_a text, p_key_b text, p_result numeric, p_match_uid text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  ra int; rb int; ea numeric; k int; da int; db int;
  col text := p_game;
begin
  if p_game not in ('chess', 'cards') then raise exception 'bad_game'; end if;
  if p_result not in (0, 0.5, 1) then raise exception 'bad_result'; end if;
  if p_key_a = p_key_b then raise exception 'same_key'; end if;
  if p_match_uid is not null and exists (select 1 from zv_matches where match_uid = p_match_uid) then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;

  insert into zv_ratings (key_string) values (p_key_a) on conflict do nothing;
  if p_key_b is not null then insert into zv_ratings (key_string) values (p_key_b) on conflict do nothing; end if;

  execute format('select %I from zv_ratings where key_string = $1 for update', col) into ra using p_key_a;
  if p_key_b is null then rb := 1200; k := 16;
  else execute format('select %I from zv_ratings where key_string = $1 for update', col) into rb using p_key_b; k := 32;
  end if;

  ea := 1 / (1 + power(10, (rb - ra) / 400.0));
  da := round(k * (p_result - ea));
  db := case when p_key_b is null then null else -da end;

  execute format(
    'update zv_ratings set %1$I = greatest(100, %1$I + $2), %2$I = %2$I + 1, %3$I = %3$I + $3,
            %4$I = greatest(%4$I, %1$I + $2), updated_at = now() where key_string = $1',
    col, col || '_games', col || '_wins', col || '_peak')
  using p_key_a, da, case when p_result = 1 then 1 else 0 end;

  if p_key_b is not null then
    execute format(
      'update zv_ratings set %1$I = greatest(100, %1$I + $2), %2$I = %2$I + 1, %3$I = %3$I + $3,
              %4$I = greatest(%4$I, %1$I + $2), updated_at = now() where key_string = $1',
      col, col || '_games', col || '_wins', col || '_peak')
    using p_key_b, db, case when p_result = 0 then 1 else 0 end;
  end if;

  insert into zv_matches (game, key_a, key_b, result, delta_a, delta_b, match_uid)
  values (p_game, p_key_a, p_key_b, p_result, da, db, p_match_uid);

  return jsonb_build_object('ok', true, 'delta_a', da, 'delta_b', db);
end $$;
revoke all on function public.zv_report_match(text, text, text, numeric, text) from public, anon, authenticated;
grant execute on function public.zv_report_match(text, text, text, numeric, text) to service_role;

-- 4. Публічна таблиця лідерів: тільки імʼя, аватар і рейтинг (ключі не світяться)
create or replace function public.zv_leaderboard(p_game text default 'chess', p_limit int default 10)
returns jsonb language sql security definer set search_path = public stable as $$
  with best as (
    select distinct on (coalesce(l.user_id::text, l.tg_id::text, r.key_string))
           coalesce(p.username,
                    case when l.tg_username is not null then '@' || l.tg_username end,
                    'Player ' || right(r.key_string, 4)) as name,
           case when (to_jsonb(p) ->> 'avatar_url') like '%/storage/v1/object/public/avatars/%'
                then to_jsonb(p) ->> 'avatar_url' end as avatar,   -- тільки наше сховище, не чужі сайти
           case when p_game = 'cards' then r.cards else r.chess end as rating,
           case when p_game = 'cards' then r.cards_games else r.chess_games end as games,
           case when p_game = 'cards' then r.cards_wins else r.chess_wins end as wins
      from zv_ratings r
      join licenses l on l.key_string = r.key_string and l.status = 'active'
      left join zv_profiles p on p.user_id = l.user_id
     where (case when p_game = 'cards' then r.cards_games else r.chess_games end) > 0
     order by coalesce(l.user_id::text, l.tg_id::text, r.key_string),
              (case when p_game = 'cards' then r.cards else r.chess end) desc
  )
  select coalesce(jsonb_agg(to_jsonb(b) order by b.rating desc), '[]'::jsonb)
    from (select * from best order by rating desc limit least(greatest(p_limit, 1), 50)) b;
$$;
revoke all on function public.zv_leaderboard(text, int) from public;
grant execute on function public.zv_leaderboard(text, int) to anon, authenticated;

NOTIFY pgrst, 'reload schema';
