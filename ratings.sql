-- =====================================================================
--  ZONTAS VISUALS — рейтинг шахи / карти на сайті
--  Рейтинг рахує ЛАУНЧЕР (таблиці zv_chess_rating і zv_card_rating із chess.sql / cards.sql).
--  Нік закріплений за ключем (licenses.nickname), тому рейтинг іде разом із ключем.
--  Supabase → SQL Editor → встав і натисни Run (можна запускати повторно).
-- =====================================================================

-- прибираємо тестову таблицю з попередньої версії сайту (лаунчер її не використовував)
drop function if exists public.zv_report_match(text, text, text, numeric, text);
drop table if exists public.zv_matches;
drop table if exists public.zv_ratings;

-- Публічна таблиця лідерів: нік, аватар акаунта Zontas (тільки з нашого сховища), рейтинг
create or replace function public.zv_leaderboard(p_game text default 'chess', p_limit int default 10)
returns jsonb language plpgsql security definer set search_path = public stable as $$
declare res jsonb;
begin
  with r as (
    select nick, rating, games, wins from public.zv_chess_rating where p_game <> 'cards' and games > 0
    union all
    select nick, rating, games, wins from public.zv_card_rating  where p_game = 'cards'  and games > 0
  )
  select coalesce(jsonb_agg(to_jsonb(t) order by t.rating desc, t.wins desc), '[]'::jsonb) into res
  from (
    select r.nick as name, r.rating, r.games, r.wins,
           case when (to_jsonb(p) ->> 'avatar_url') like '%/storage/v1/object/public/avatars/%'
                then to_jsonb(p) ->> 'avatar_url' end as avatar   -- тільки наше сховище, не чужі сайти
      from r
      left join public.licenses l on l.nickname = r.nick
      left join public.zv_profiles p on p.user_id = l.user_id
     order by r.rating desc, r.wins desc
     limit least(greatest(p_limit, 1), 50)
  ) t;
  return res;
end $$;
revoke all on function public.zv_leaderboard(text, int) from public;
grant execute on function public.zv_leaderboard(text, int) to anon, authenticated;

NOTIFY pgrst, 'reload schema';
