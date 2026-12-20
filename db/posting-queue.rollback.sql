-- Review only. Export the four posting tables securely before rolling back;
-- rollback permanently removes posting history/settings. No existing tables are modified.
begin;
-- Remove the unattended pg_cron jobs first so nothing fires mid-rollback.
-- Skipped when pg_cron is not enabled (e.g. local tests). The pg_cron
-- extension itself is left installed; disabling it would delete unrelated jobs.
do $$
begin
 if exists (select 1 from pg_catalog.pg_extension where extname='pg_cron') then
   execute 'select cron.unschedule(jobid) from cron.job where jobname in ($1,$2)'
     using 'posting-queue-generate-0930-jst','posting-queue-recheck-1800-jst';
 end if;
end $$;
drop function if exists public.resort_posting_queue_action(text,jsonb);
drop function if exists posting_queue_internal.run_scheduled_sync();
drop function if exists posting_queue_internal.sync(timestamptz,boolean);
drop function if exists posting_queue_internal.render(date,text,text,text,jsonb,public.posting_price_settings,text);
drop function if exists posting_queue_internal.render(date,text,text,text,jsonb,public.posting_price_settings);
drop function if exists posting_queue_internal.snapshot(date,text);
drop function if exists posting_queue_internal.hash(jsonb);
drop function if exists posting_queue_internal.shift_time(time,time);
drop function if exists posting_queue_internal.suggest_theme(date);
drop function if exists posting_queue_internal.business_day(timestamptz);
drop table if exists public.posting_queue_audit;
drop table if exists public.posting_queue_items;
drop table if exists public.posting_price_settings;
drop table if exists public.posting_channels;
drop schema if exists posting_queue_internal;
commit;
