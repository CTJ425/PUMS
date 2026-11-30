-- Multi-user Discord OAuth2 Watchlist Isolation + Verified Discord Webhooks (v0.5.0)
-- Run in Supabase SQL Editor after 0001_init.sql and 0002_cache_tables.sql

-- 1. Migrate watchlist_items to per-user ownership and alert dedupe state
alter table public.watchlist_items
  add column if not exists owner_discord_id text not null default 'legacy',
  add column if not exists last_alerted_at timestamptz,
  add column if not exists last_alerted_price bigint;

-- Allow multiple users to watch the same item_key while sharing price_snapshots history
alter table public.price_snapshots
  drop constraint if exists price_snapshots_item_key_fkey;

alter table public.watchlist_items
  drop constraint if exists watchlist_items_item_key_key;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'watchlist_items_owner_item_key_unique'
  ) then
    alter table public.watchlist_items
      add constraint watchlist_items_owner_item_key_unique unique (owner_discord_id, item_key);
  end if;
end $$;

create index if not exists idx_watchlist_owner_active
  on public.watchlist_items (owner_discord_id, is_active, created_at desc);

-- 2. Per-user verified Discord Webhook channels (AES-GCM encrypted URL at rest)
create table if not exists public.discord_webhooks (
  owner_discord_id text primary key,
  discord_username text,
  webhook_url_enc text not null,
  webhook_preview text not null,
  verify_code_hash text,
  verify_expires_at timestamptz,
  verify_attempts integer not null default 0,
  last_verify_sent_at timestamptz,
  verified_at timestamptz,
  enabled boolean not null default false,
  invalid_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_discord_webhooks_updated_at on public.discord_webhooks;
create trigger trg_discord_webhooks_updated_at
  before update on public.discord_webhooks
  for each row execute function public.set_updated_at();

-- Strict RLS: deny all direct anon/authenticated access (service_role only via CF Functions / Worker)
alter table public.discord_webhooks enable row level security;
