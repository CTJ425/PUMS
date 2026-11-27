-- Rebirth Maple Market Companion v1 Schema
-- Run in Supabase SQL Editor: https://supabase.com/dashboard/project/aimgibjqcsplqqcuzafs/sql

create extension if not exists pgcrypto;

-- 1. Watchlist items monitored by the 15-minute Cron Worker
create table if not exists public.watchlist_items (
  id uuid primary key default gen_random_uuid(),
  item_key text not null unique,
  item_code text not null,
  item_main_type text not null,
  item_sub_type text, -- nullable for ETC / top-level categories
  item_name_ko text not null,
  item_name_zhtw text,
  extra_filter jsonb not null default '{}'::jsonb,
  target_price bigint check (target_price is null or target_price >= 0), -- per-unit mesos
  is_active boolean not null default true,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_watchlist_active_sync
  on public.watchlist_items (is_active, last_synced_at asc nulls first);

-- 2. Deduplicated intraday snapshots (30-day retention pruned by Cron Worker)
create table if not exists public.price_snapshots (
  id bigint generated always as identity primary key,
  item_key text not null references public.watchlist_items(item_key) on delete cascade,
  bucket_ts timestamptz not null, -- 15-minute UTC floor bucket for atomic dedupe
  on_sale_count integer not null default 0,
  has_more_listings boolean not null default false,
  min_price bigint, -- per-unit lowest price (null when 0 matching listings)
  max_price bigint, -- max price within fetched page
  lowest_listing jsonb, -- { price, quantity, expiresDate, extra }
  captured_at timestamptz not null default now(),
  unique (item_key, bucket_ts)
);

create index if not exists idx_snapshots_item_time
  on public.price_snapshots (item_key, captured_at desc);

create index if not exists idx_snapshots_captured_at
  on public.price_snapshots (captured_at);

-- updated_at trigger
create or replace function public.set_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_watchlist_updated_at on public.watchlist_items;
create trigger trg_watchlist_updated_at
  before update on public.watchlist_items
  for each row execute function public.set_updated_at();

-- Strict RLS: deny all anon/authenticated direct access.
-- All reads and writes go through Cloudflare Pages Functions / Worker using SUPABASE_SERVICE_ROLE_KEY.
alter table public.watchlist_items enable row level security;
alter table public.price_snapshots enable row level security;
