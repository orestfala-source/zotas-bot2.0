-- =====================================================================
--  ZONTAS VISUALS — розіграші ключів
--  Supabase → SQL Editor → встав і натисни Run (можна запускати повторно).
-- =====================================================================
create table if not exists public.zv_giveaways (
  id           bigserial primary key,
  title        text not null,
  description  text,
  lang         text not null default 'uk',
  prizes       jsonb not null default '[]'::jsonb,   -- [{ "tariff": "30" | "60" | "90" | "180" | "0" | "beta", "count": 2 }]
  channels     jsonb not null default '[]'::jsonb,   -- [{ "id": -100…, "title": "…", "link": "https://t.me/…" }]
  ends_at      timestamptz not null,
  status       text not null default 'active' check (status in ('active', 'drawing', 'finished', 'cancelled')),
  posts        jsonb not null default '[]'::jsonb,   -- куди бот опублікував пост
  created_by   text,
  created_at   timestamptz not null default now(),
  finished_at  timestamptz
);

-- 1 Telegram-акаунт = 1 участь (первинний ключ)
create table if not exists public.zv_giveaway_entries (
  giveaway_id  bigint not null references public.zv_giveaways(id) on delete cascade,
  tg_id        bigint not null,
  tg_username  text,
  tg_name      text,
  lang         text,
  n            int,
  created_at   timestamptz not null default now(),
  primary key (giveaway_id, tg_id)
);

create table if not exists public.zv_giveaway_winners (
  id           bigserial primary key,
  giveaway_id  bigint not null references public.zv_giveaways(id) on delete cascade,
  tg_id        bigint not null,
  tg_username  text,
  tg_name      text,
  key_string   text not null,
  tariff       text not null,
  created_at   timestamptz not null default now(),
  unique (giveaway_id, tg_id)
);

-- таблиці читає/пише тільки сервер (service_role); з браузера доступу немає
alter table public.zv_giveaways        enable row level security;
alter table public.zv_giveaway_entries enable row level security;
alter table public.zv_giveaway_winners enable row level security;
revoke all on public.zv_giveaways, public.zv_giveaway_entries, public.zv_giveaway_winners from anon, authenticated;

NOTIFY pgrst, 'reload schema';
