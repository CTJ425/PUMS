-- Single Admin Account Auth (Supabase pgcrypto bcrypt) + API/Cron Observability Logs (v0.7.0)
-- Removes WATCHLIST_WRITE_KEY / WEBHOOK_ENCRYPTION_KEY dependency completely.
-- Run in Supabase SQL Editor after 0004_discord_spotlight_push.sql.

create extension if not exists pgcrypto;

-- 1. Single Admin Account (user inserts their own username + bcrypt password via SQL Editor)
create table if not exists public.admin_accounts (
  id text primary key default 'admin' check (id = 'admin'),
  username text not null unique,
  password_hash text not null,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_admin_accounts_updated_at on public.admin_accounts;
create trigger trg_admin_accounts_updated_at
  before update on public.admin_accounts
  for each row execute function public.set_updated_at();

-- 2. Server-side Admin Sessions (stores only SHA-256 hash of random 32-byte cookie token)
create table if not exists public.admin_sessions (
  token_hash text primary key,
  admin_id text not null references public.admin_accounts(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_admin_sessions_expires_at
  on public.admin_sessions (expires_at);

-- 3. Observability API & Cron Logs (7-day auto-retention via prune_old_records RPC)
create table if not exists public.api_logs (
  id bigint generated always as identity primary key,
  ts timestamptz not null default now(),
  source text not null check (source in ('pages', 'cron')),
  level text not null check (level in ('info', 'warn', 'error')),
  event text not null,
  route text,
  status integer,
  cache text,
  via_relay boolean,
  ms integer,
  detail jsonb
);

create index if not exists idx_api_logs_ts
  on public.api_logs (ts desc);

-- 4. Simplify Discord Webhook storage to plaintext columns under strict RLS (no AES key needed)
alter table public.discord_push_config
  add column if not exists default_webhook_url text;

update public.discord_push_config
  set default_webhook_preview = null, enabled = false
  where default_webhook_url is null and default_webhook_preview is not null;

alter table public.discord_push_config
  drop column if exists default_webhook_url_enc;

alter table public.discord_job_rules
  add column if not exists webhook_url text;

update public.discord_job_rules
  set webhook_preview = null, enabled = false
  where webhook_url is null and webhook_preview is not null;

alter table public.discord_job_rules
  drop column if exists webhook_url_enc;

-- Strict RLS: deny all direct anon/authenticated access
alter table public.admin_accounts enable row level security;
alter table public.admin_sessions enable row level security;
alter table public.api_logs enable row level security;

-- 5. RPC: Constant-time bcrypt admin login with FOR UPDATE lock & 5-attempt / 15-min lockout
create or replace function public.verify_admin_login(
  p_username text,
  p_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_row public.admin_accounts%rowtype;
  -- Pre-computed bcrypt cost-10 dummy hash for uniform latency when user not found or locked
  v_dummy_hash constant text := '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';
  v_now timestamptz := now();
  v_next_attempts integer;
begin
  select * into v_row
  from public.admin_accounts
  where username = p_username
  for update;

  if not found then
    perform crypt(coalesce(p_password, ''), v_dummy_hash);
    return jsonb_build_object('ok', false, 'reason', 'invalid_credentials');
  end if;

  if v_row.locked_until is not null and v_row.locked_until > v_now then
    perform crypt(coalesce(p_password, ''), v_dummy_hash);
    return jsonb_build_object(
      'ok', false,
      'reason', 'locked',
      'locked_until', v_row.locked_until
    );
  end if;

  if crypt(coalesce(p_password, ''), v_row.password_hash) = v_row.password_hash then
    update public.admin_accounts
      set failed_attempts = 0, locked_until = null
      where id = v_row.id;
    return jsonb_build_object(
      'ok', true,
      'admin_id', v_row.id,
      'username', v_row.username
    );
  end if;

  v_next_attempts := coalesce(v_row.failed_attempts, 0) + 1;
  if v_next_attempts >= 5 then
    update public.admin_accounts
      set failed_attempts = v_next_attempts,
          locked_until = v_now + interval '15 minutes'
      where id = v_row.id;
    return jsonb_build_object(
      'ok', false,
      'reason', 'locked',
      'locked_until', v_now + interval '15 minutes'
    );
  end if;

  update public.admin_accounts
    set failed_attempts = v_next_attempts
    where id = v_row.id;
  return jsonb_build_object(
    'ok', false,
    'reason', 'invalid_credentials',
    'remaining_attempts', 5 - v_next_attempts
  );
end;
$$;

revoke all on function public.verify_admin_login(text, text) from public;
revoke all on function public.verify_admin_login(text, text) from anon, authenticated;
grant execute on function public.verify_admin_login(text, text) to service_role;

-- 6. RPC: 24-hour API & Cron metrics aggregation (avoids PostgREST 1,000-row cap)
create or replace function public.get_api_metrics_24h()
returns jsonb
language sql
security definer
set search_path = public, extensions, pg_temp
as $$
  with recent as (
    select *
    from public.api_logs
    where ts >= now() - interval '24 hours'
  ),
  summary as (
    select
      count(*)::int as total_events,
      count(*) filter (where source = 'pages')::int as api_events,
      count(*) filter (where source = 'cron')::int as cron_runs,
      count(*) filter (where level = 'error' or coalesce(status, 200) >= 400)::int as error_count,
      count(*) filter (where status = 429)::int as rate_limit_count,
      coalesce(round(avg(ms) filter (where source = 'pages' and ms is not null))::int, 0) as avg_ms,
      coalesce(round(percentile_cont(0.95) within group (order by ms) filter (where source = 'pages' and ms is not null))::int, 0) as p95_ms,
      count(*) filter (where via_relay is true)::int as relay_count
    from recent
  ),
  by_route as (
    select
      coalesce(route, event) as route,
      count(*)::int as count,
      coalesce(round(avg(ms) filter (where ms is not null))::int, 0) as avg_ms,
      coalesce(max(ms)::int, 0) as max_ms,
      count(*) filter (where level = 'error' or coalesce(status, 200) >= 400)::int as errors
    from recent
    where source = 'pages'
    group by coalesce(route, event)
    order by count desc
    limit 12
  )
  select jsonb_build_object(
    'summary', (select to_jsonb(summary) from summary),
    'byRoute', coalesce((select jsonb_agg(to_jsonb(by_route)) from by_route), '[]'::jsonb)
  );
$$;

revoke all on function public.get_api_metrics_24h() from public;
revoke all on function public.get_api_metrics_24h() from anon, authenticated;
grant execute on function public.get_api_metrics_24h() to service_role;

-- 7. RPC: Consolidated daily retention cleanup (replaces 5 separate Cron DELETE subrequests with 1)
create or replace function public.prune_old_records()
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_snapshots integer;
  v_benchmarks integer;
  v_push_hist integer;
  v_logs integer;
  v_sessions integer;
begin
  delete from public.price_snapshots where captured_at < now() - interval '30 days';
  get diagnostics v_snapshots = row_count;

  delete from public.benchmark_cache where updated_at < now() - interval '7 days';
  get diagnostics v_benchmarks = row_count;

  delete from public.discord_push_history where last_pushed_at < now() - interval '30 days';
  get diagnostics v_push_hist = row_count;

  delete from public.api_logs where ts < now() - interval '7 days';
  get diagnostics v_logs = row_count;

  delete from public.admin_sessions where expires_at < now();
  get diagnostics v_sessions = row_count;

  return jsonb_build_object(
    'snapshots', v_snapshots,
    'benchmarks', v_benchmarks,
    'pushHistory', v_push_hist,
    'apiLogs', v_logs,
    'sessions', v_sessions
  );
end;
$$;

revoke all on function public.prune_old_records() from public;
revoke all on function public.prune_old_records() from anon, authenticated;
grant execute on function public.prune_old_records() to service_role;
