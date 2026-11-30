-- Discord Spotlight Deal Pusher (v0.6.0)
-- Removes unused OAuth2 webhook table and introduces per-job Discord channel/thread push rules
-- Run in Supabase SQL Editor after 0001_init.sql, 0002_cache_tables.sql, and 0003_discord_auth_and_webhooks.sql

drop table if exists public.discord_webhooks;

-- 1. Global Discord push configuration (single row id='default')
create table if not exists public.discord_push_config (
  id text primary key default 'default',
  default_webhook_url_enc text,
  default_webhook_preview text,
  enabled boolean not null default false,
  cooldown_minutes integer not null default 360 check (cooldown_minutes between 5 and 10080),
  top_n integer not null default 3 check (top_n between 1 and 5),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_discord_push_config_updated_at on public.discord_push_config;
create trigger trg_discord_push_config_updated_at
  before update on public.discord_push_config
  for each row execute function public.set_updated_at();

insert into public.discord_push_config (id, enabled, cooldown_minutes, top_n)
values ('default', false, 360, 3)
on conflict (id) do nothing;

-- 2. Per-job Spotlight push rules (5 fixed rows matching SPOTLIGHT_JOB_ORDER)
create table if not exists public.discord_job_rules (
  job_id text primary key check (job_id in ('warrior', 'archer', 'thief', 'magician', 'pirate')),
  enabled boolean not null default false,
  webhook_url_enc text,
  webhook_preview text,
  thread_id text check (thread_id is null or thread_id ~ '^[0-9]{17,20}$'),
  push_weapon boolean not null default true,
  weapon_op text not null default 'gte' check (weapon_op in ('gte', 'gt', 'eq', 'lt')),
  weapon_threshold integer not null check (weapon_threshold between 1 and 120),
  weapon_max_price bigint check (weapon_max_price is null or weapon_max_price >= 0),
  push_armour boolean not null default true,
  armour_op text not null default 'gte' check (armour_op in ('gte', 'gt', 'eq', 'lt')),
  armour_threshold integer not null default 15 check (armour_threshold between 1 and 45),
  armour_max_price bigint check (armour_max_price is null or armour_max_price >= 0),
  last_weapon_scanned_at timestamptz,
  last_armour_scanned_at timestamptz,
  last_test_sent_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_discord_job_rules_updated_at on public.discord_job_rules;
create trigger trg_discord_job_rules_updated_at
  before update on public.discord_job_rules
  for each row execute function public.set_updated_at();

insert into public.discord_job_rules (job_id, weapon_threshold, armour_threshold)
values
  ('warrior', 28, 15),
  ('archer', 28, 15),
  ('thief', 28, 15),
  ('magician', 10, 15),
  ('pirate', 28, 15)
on conflict (job_id) do nothing;

-- 3. Deduplication history (30-day retention pruned daily by Cron Worker at 00:00–00:09 UTC)
create table if not exists public.discord_push_history (
  job_id text not null check (job_id in ('warrior', 'archer', 'thief', 'magician', 'pirate')),
  slot text not null check (slot in ('weapon', 'armour_accessory')),
  variant_id text not null,
  last_pushed_price bigint not null,
  last_pushed_at timestamptz not null default now(),
  primary key (job_id, slot, variant_id)
);

create index if not exists idx_discord_push_history_last_pushed_at
  on public.discord_push_history (last_pushed_at);

-- Strict RLS: deny all direct anon/authenticated access (service_role only via CF Functions / Worker)
alter table public.discord_push_config enable row level security;
alter table public.discord_job_rules enable row level security;
alter table public.discord_push_history enable row level security;
