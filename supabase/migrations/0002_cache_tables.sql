-- Shared L2 Cache Tables (EGM Phase 1 & 2)
-- Run in your Supabase project SQL Editor to offload high-cardinality benchmarks
-- and pre-warmed spotlight snapshots from Cloudflare KV (1,000 writes/day free limit).

-- 1. Shared 30-day benchmark cache (batched reads & upserts)
create table if not exists public.benchmark_cache (
  canonical_key text primary key,
  avg_price_30d bigint,
  sample_days integer not null default 0,
  updated_at timestamptz not null default now()
);

create index if not exists idx_benchmark_cache_updated_at
  on public.benchmark_cache (updated_at);

-- 2. Shared & Cron pre-warmed Spotlight snapshots
create table if not exists public.spotlight_snapshots (
  scope_key text primary key,
  payload jsonb not null,
  fetched_at timestamptz not null default now()
);

create index if not exists idx_spotlight_snapshots_fetched_at
  on public.spotlight_snapshots (fetched_at);

-- Strict RLS: deny all anon/authenticated direct access.
-- All reads and writes go through Cloudflare Pages Functions / Worker using SUPABASE_SERVICE_ROLE_KEY.
alter table public.benchmark_cache enable row level security;
alter table public.spotlight_snapshots enable row level security;
