-- Upgrade get_api_metrics_24h() to include 24-hour hourly buckets & level breakdown for visual charts (v0.8.0)
-- Run in Supabase SQL Editor after 0005_admin_auth_and_logs.sql.

create or replace function public.get_api_metrics_24h()
returns jsonb
language sql
security definer
set search_path = public, extensions, pg_temp
as $$
  with hours as (
    select generate_series(
      date_trunc('hour', now() - interval '23 hours'),
      date_trunc('hour', now()),
      interval '1 hour'
    ) as bucket
  ),
  recent as (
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
  ),
  hourly as (
    select
      h.bucket as hour,
      count(r.id)::int as total,
      count(r.id) filter (where r.source = 'pages')::int as api_count,
      count(r.id) filter (where r.level = 'error' or coalesce(r.status, 200) >= 400)::int as errors,
      coalesce(round(avg(r.ms) filter (where r.source = 'pages' and r.ms is not null))::int, 0) as avg_ms
    from hours h
    left join recent r on date_trunc('hour', r.ts) = h.bucket
    group by h.bucket
    order by h.bucket asc
  ),
  by_level as (
    select
      count(*) filter (where level = 'info')::int as info,
      count(*) filter (where level = 'warn')::int as warn,
      count(*) filter (where level = 'error')::int as error
    from recent
  )
  select jsonb_build_object(
    'summary', (select to_jsonb(summary) from summary),
    'byRoute', coalesce((select jsonb_agg(to_jsonb(by_route)) from by_route), '[]'::jsonb),
    'hourly', coalesce((select jsonb_agg(to_jsonb(hourly)) from hourly), '[]'::jsonb),
    'byLevel', (select to_jsonb(by_level) from by_level)
  );
$$;

revoke all on function public.get_api_metrics_24h() from public;
revoke all on function public.get_api_metrics_24h() from anon, authenticated;
grant execute on function public.get_api_metrics_24h() to service_role;
