-- Pilot Post automation scheduler.
--
-- Runs the publish worker once a minute and cleans up OAuth state hourly using
-- pg_cron + pg_net (both available on Supabase). Run this in the Supabase SQL
-- editor AFTER you have:
--   1. Deployed the publish-scheduled-posts Edge Function.
--   2. Set the CRON_SECRET function secret.
--
-- Replace the two placeholders below before running:
--   <PROJECT_REF>  e.g. acgrcotimbivjjtyalux
--   <CRON_SECRET>  the exact value you set with `supabase secrets set CRON_SECRET=...`

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Remove any previous schedules so re-running this file is safe.
select cron.unschedule('pilot-post-publish')
  where exists (select 1 from cron.job where jobname = 'pilot-post-publish');
select cron.unschedule('pilot-post-cleanup-oauth')
  where exists (select 1 from cron.job where jobname = 'pilot-post-cleanup-oauth');

-- Publish due posts every minute.
select cron.schedule(
  'pilot-post-publish',
  '* * * * *',
  $$
  select net.http_post(
    url     := 'https://<PROJECT_REF>.supabase.co/functions/v1/publish-scheduled-posts',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', '<CRON_SECRET>'
    ),
    body    := jsonb_build_object('limit', 10),
    timeout_milliseconds := 55000
  );
  $$
);

-- Clean up expired OAuth CSRF state every hour.
select cron.schedule(
  'pilot-post-cleanup-oauth',
  '0 * * * *',
  $$ select public.cleanup_expired_oauth_states(); $$
);

-- Inspect schedules:
--   select jobname, schedule, active from cron.job;
-- Inspect recent runs:
--   select * from cron.job_run_details order by start_time desc limit 20;
