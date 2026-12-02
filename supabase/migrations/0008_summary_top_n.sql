-- PUMS v1.1 (dev): Configurable Fixed-Time Summary Top-N (5 or 10, default 10)
-- Run in Supabase SQL Editor after 0007_full_market_push_and_summary.sql.

alter table public.discord_push_config
  add column if not exists summary_top_n integer not null default 10
    check (summary_top_n in (5, 10));
