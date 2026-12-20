-- Review only. Export the four posting tables securely before rolling back;
-- rollback permanently removes posting history/settings. No existing tables are modified.
begin;
drop function if exists public.resort_posting_queue_action(text,jsonb);
drop function if exists posting_queue_internal.sync(timestamptz,boolean);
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
