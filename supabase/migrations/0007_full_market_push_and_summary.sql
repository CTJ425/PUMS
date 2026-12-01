-- PUMS v1.0: Full-Market Fingerprint Delta Sweep, Zero-Duplicate Claim-Before-Send,
-- Fixed-Time Top-5 Summary (Dual-Plane CQRS), and Weapon Threshold Constraint Fix
-- Run in Supabase SQL Editor after 0006_metrics_hourly.sql.

-- 1. Fix discord_job_rules weapon_threshold constraint (1..150 matching shared/spotlight.ts)
--    and add baseline seeding, webhook_id dedupe, and summary state columns
alter table public.discord_job_rules
  drop constraint if exists discord_job_rules_weapon_threshold_check;

alter table public.discord_job_rules
  add constraint discord_job_rules_weapon_threshold_check
  check (weapon_threshold between 1 and 150);

alter table public.discord_job_rules
  add column if not exists webhook_id text,
  add column if not exists rule_signature text,
  add column if not exists weapon_baseline_seeded boolean not null default false,
  add column if not exists armour_baseline_seeded boolean not null default false,
  add column if not exists last_summary_message_ids jsonb not null default '{}'::jsonb,
  add column if not exists last_summary_top5 jsonb not null default '{}'::jsonb;

-- Backfill webhook_id for existing rules with Discord webhook URLs
update public.discord_job_rules
  set webhook_id = substring(webhook_url from '/api/webhooks/([0-9]{17,20})/')
  where webhook_url is not null and webhook_id is null;

-- 2. Extend discord_push_config with strict anti-duplicate & fixed-time Top-5 summary settings
alter table public.discord_push_config
  add column if not exists push_on_price_drop boolean not null default false,
  add column if not exists min_drop_pct integer not null default 5 check (min_drop_pct between 1 and 50),
  add column if not exists summary_enabled boolean not null default false,
  add column if not exists summary_hours_tw integer[] not null default '{12,21}',
  add column if not exists summary_replace_previous boolean not null default false,
  add column if not exists last_summary_slot_key text;

-- 3. Upgrade discord_push_history for Claim-Before-Send, cross-job webhook dedupe, & active listing touch
alter table public.discord_push_history
  add column if not exists webhook_id text,
  add column if not exists last_seen_at timestamptz not null default now(),
  add column if not exists claim_state text not null default 'sent'
    check (claim_state in ('sending', 'sent'));

-- Backfill webhook_id from discord_job_rules for cross-job dedupe continuity
update public.discord_push_history h
set webhook_id = r.webhook_id
from public.discord_job_rules r
where h.job_id = r.job_id
  and h.webhook_id is null
  and r.webhook_id is not null;

-- Backfill last_seen_at for existing rows so 90-day retention reflects actual last push time
update public.discord_push_history
  set last_seen_at = last_pushed_at
  where last_pushed_at is not null
    and last_seen_at > last_pushed_at;

create index if not exists idx_discord_push_history_webhook_variant
  on public.discord_push_history (webhook_id, variant_id);

create index if not exists idx_discord_push_history_last_seen_at
  on public.discord_push_history (last_seen_at);

-- 4. Extend spotlight_snapshots for fingerprint-gated delta sweep & multi-tick cursor continuation
alter table public.spotlight_snapshots
  add column if not exists base_fingerprints jsonb not null default '{}'::jsonb,
  add column if not exists sweep_complete boolean not null default true,
  add column if not exists dirty_remaining integer not null default 0;

-- 5. Update prune_old_records() RPC: retain discord_push_history 90 days after last_seen_at
--    so still-listed items never re-trigger as "new" after 30 days
create or replace function public.prune_old_records()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_snapshots integer := 0;
  v_benchmarks integer := 0;
  v_spotlight integer := 0;
  v_history integer := 0;
  v_sessions integer := 0;
  v_logs integer := 0;
begin
  delete from public.price_snapshots
    where captured_at < now() - interval '30 days';
  get diagnostics v_snapshots = row_count;

  delete from public.benchmark_cache
    where updated_at < now() - interval '14 days';
  get diagnostics v_benchmarks = row_count;

  delete from public.spotlight_snapshots
    where fetched_at < now() - interval '7 days';
  get diagnostics v_spotlight = row_count;

  delete from public.discord_push_history
    where coalesce(last_seen_at, last_pushed_at) < now() - interval '90 days';
  get diagnostics v_history = row_count;

  delete from public.admin_sessions
    where expires_at < now();
  get diagnostics v_sessions = row_count;

  delete from public.api_logs
    where ts < now() - interval '7 days';
  get diagnostics v_logs = row_count;

  return jsonb_build_object(
    'price_snapshots', v_snapshots,
    'benchmark_cache', v_benchmarks,
    'spotlight_snapshots', v_spotlight,
    'discord_push_history', v_history,
    'admin_sessions', v_sessions,
    'api_logs', v_logs
  );
end;
$$;
