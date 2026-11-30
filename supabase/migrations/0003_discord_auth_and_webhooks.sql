-- Discord OAuth2 Verification + Shared Watchlist Alert State + Verified Discord Webhook (v0.5.1)
-- Run in Supabase SQL Editor after 0001_init.sql and 0002_cache_tables.sql

-- 1. Add alert deduplication columns to the shared watchlist_items table
alter table public.watchlist_items
  add column if not exists last_alerted_at timestamptz,
  add column if not exists last_alerted_price bigint;

-- 2. Single shared verified Discord Webhook channel (AES-GCM encrypted URL at rest)
create table if not exists public.discord_webhooks (
  id text primary key default 'default',
  updated_by_discord_id text,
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
