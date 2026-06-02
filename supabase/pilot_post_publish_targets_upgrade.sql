-- Pilot Post publish target upgrade.
-- Run after the initial schema and social OAuth upgrade.

create table if not exists public.scheduled_post_targets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  scheduled_post_id uuid not null references public.scheduled_posts(id) on delete cascade,
  platform_account_id uuid not null references public.platform_accounts(id) on delete cascade,
  platform public.platform_kind not null,
  status public.post_status not null default 'scheduled',
  provider_post_id text,
  publish_payload jsonb not null default '{}'::jsonb,
  response_payload jsonb not null default '{}'::jsonb,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (scheduled_post_id, platform_account_id)
);

create index if not exists scheduled_post_targets_workspace_idx
  on public.scheduled_post_targets(workspace_id, scheduled_post_id);

create index if not exists scheduled_post_targets_due_idx
  on public.scheduled_post_targets(status, platform, created_at);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists set_scheduled_post_targets_updated_at on public.scheduled_post_targets;
create trigger set_scheduled_post_targets_updated_at
before update on public.scheduled_post_targets
for each row execute function public.set_updated_at();

alter table public.scheduled_post_targets enable row level security;

drop policy if exists "Members can read scheduled post targets" on public.scheduled_post_targets;
create policy "Members can read scheduled post targets"
on public.scheduled_post_targets for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists "Members can create scheduled post targets" on public.scheduled_post_targets;
create policy "Members can create scheduled post targets"
on public.scheduled_post_targets for insert to authenticated
with check (public.is_workspace_member(workspace_id));

drop policy if exists "Members can update scheduled post targets" on public.scheduled_post_targets;
create policy "Members can update scheduled post targets"
on public.scheduled_post_targets for update to authenticated
using (public.is_workspace_member(workspace_id))
with check (public.is_workspace_member(workspace_id));

drop policy if exists "Admins can delete scheduled post targets" on public.scheduled_post_targets;
create policy "Admins can delete scheduled post targets"
on public.scheduled_post_targets for delete to authenticated
using (public.is_workspace_admin(workspace_id));
