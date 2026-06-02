-- Pilot Post publishing engine.
--
-- Adds retry/bookkeeping columns to scheduled_post_targets and the server-side
-- RPCs the publish worker relies on:
--   * claim_due_publish_targets  - atomically claim due targets (no double-send)
--   * rollup_scheduled_post_status - derive a post's status from its targets
--   * cleanup_expired_oauth_states - housekeeping for short-lived CSRF state
--
-- Run after 20260526195000_initial_pilot_post_schema.sql. Fully idempotent.

-- 1. Retry + async-job bookkeeping on each publish target. -------------------
alter table public.scheduled_post_targets
  add column if not exists attempts int not null default 0,
  add column if not exists max_attempts int not null default 5,
  add column if not exists last_attempt_at timestamptz,
  add column if not exists next_attempt_at timestamptz,
  add column if not exists provider_container_id text,
  add column if not exists published_at timestamptz;

-- Worker scans by (status, next_attempt_at); index it.
create index if not exists scheduled_post_targets_ready_idx
  on public.scheduled_post_targets(status, next_attempt_at);

-- Stamp published_at the moment a target flips to published.
create or replace function public.stamp_target_published_at()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'published' and (old.status is distinct from 'published') then
    new.published_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists stamp_scheduled_post_targets_published_at on public.scheduled_post_targets;
create trigger stamp_scheduled_post_targets_published_at
before update on public.scheduled_post_targets
for each row execute function public.stamp_target_published_at();

-- 2. Atomically claim due targets. ------------------------------------------
-- Uses FOR UPDATE SKIP LOCKED so concurrent worker runs never grab the same
-- row. When p_post_id is supplied (manual "publish now") the scheduled_at gate
-- is bypassed; otherwise only targets whose post is due are returned.
create or replace function public.claim_due_publish_targets(
  p_limit int default 10,
  p_post_id uuid default null
)
returns table (
  target_id uuid,
  workspace_id uuid,
  scheduled_post_id uuid,
  platform_account_id uuid,
  platform public.platform_kind,
  attempts int,
  max_attempts int,
  provider_container_id text,
  title text,
  caption text,
  hashtags text[],
  storage_path text,
  external_account_id text
)
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  with due as (
    select t.id
    from public.scheduled_post_targets t
    join public.scheduled_posts p on p.id = t.scheduled_post_id
    join public.platform_accounts a on a.id = t.platform_account_id
    where t.status = 'scheduled'
      and a.status = 'connected'
      and (t.next_attempt_at is null or t.next_attempt_at <= now())
      and (
        (p_post_id is not null and t.scheduled_post_id = p_post_id)
        or (p_post_id is null and p.scheduled_at <= now())
      )
    order by p.scheduled_at
    limit greatest(p_limit, 1)
    for update of t skip locked
  )
  update public.scheduled_post_targets t
  set status = 'publishing',
      attempts = t.attempts + 1,
      last_attempt_at = now(),
      updated_at = now()
  from public.scheduled_posts p,
       public.platform_accounts a
  where t.id in (select id from due)
    and p.id = t.scheduled_post_id
    and a.id = t.platform_account_id
  returning
    t.id,
    t.workspace_id,
    t.scheduled_post_id,
    t.platform_account_id,
    t.platform,
    t.attempts,
    coalesce(t.max_attempts, 5),
    t.provider_container_id,
    p.title,
    p.caption,
    p.hashtags,
    (select v.storage_path from public.videos v where v.id = p.video_id),
    a.external_account_id;
end;
$$;

-- 3. Roll a post's status up from its per-platform targets. ------------------
create or replace function public.rollup_scheduled_post_status(p_post_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  total int;
  published int;
  failed int;
  pending int;
begin
  select
    count(*),
    count(*) filter (where status = 'published'),
    count(*) filter (where status = 'failed'),
    count(*) filter (where status in ('scheduled', 'publishing'))
  into total, published, failed, pending
  from public.scheduled_post_targets
  where scheduled_post_id = p_post_id;

  if total = 0 then
    return;
  end if;

  update public.scheduled_posts
  set
    status = case
      when pending > 0 then 'publishing'::public.post_status
      when published = total then 'published'::public.post_status
      when failed = total then 'failed'::public.post_status
      else 'published'::public.post_status  -- partial success
    end,
    error_message = case
      when pending = 0 and failed > 0
        then failed || ' of ' || total || ' platform targets failed.'
      else null
    end,
    updated_at = now()
  where id = p_post_id;
end;
$$;

-- 4. Housekeeping for expired OAuth state rows. -----------------------------
create or replace function public.cleanup_expired_oauth_states()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  removed int;
begin
  delete from public.oauth_connection_states
  where expires_at < now() - interval '1 hour'
     or (consumed_at is not null and consumed_at < now() - interval '1 day');
  get diagnostics removed = row_count;
  return removed;
end;
$$;

-- 5. Lock these server-only RPCs down to the service role. ------------------
revoke all on function public.claim_due_publish_targets(int, uuid) from public;
revoke all on function public.rollup_scheduled_post_status(uuid) from public;
revoke all on function public.cleanup_expired_oauth_states() from public;
grant execute on function public.claim_due_publish_targets(int, uuid) to service_role;
grant execute on function public.rollup_scheduled_post_status(uuid) to service_role;
grant execute on function public.cleanup_expired_oauth_states() to service_role;
