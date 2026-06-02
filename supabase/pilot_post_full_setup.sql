create extension if not exists pgcrypto;

do $$
begin
  create type public.platform_kind as enum ('youtube', 'tiktok', 'instagram', 'facebook', 'linkedin');
exception when duplicate_object then null;
end $$;

do $$
begin
  create type public.post_status as enum ('draft', 'scheduled', 'publishing', 'published', 'failed', 'cancelled');
exception when duplicate_object then null;
end $$;

do $$
begin
  create type public.asset_status as enum ('uploaded', 'processing', 'ready', 'failed');
exception when duplicate_object then null;
end $$;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  company text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null default 'Pilot Post Workspace',
  timezone text not null default 'UTC',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'admin', 'member')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create table if not exists public.platform_accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade default auth.uid(),
  platform public.platform_kind not null,
  account_label text not null,
  external_account_id text,
  provider_user_id text,
  provider_username text,
  status text not null default 'needs_review' check (status in ('connected', 'needs_review', 'disconnected')),
  token_ref text,
  scopes text[] not null default '{}',
  connected_at timestamptz,
  token_expires_at timestamptz,
  last_checked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.platform_accounts
  add column if not exists provider_user_id text,
  add column if not exists provider_username text,
  add column if not exists scopes text[] not null default '{}',
  add column if not exists connected_at timestamptz,
  add column if not exists token_expires_at timestamptz,
  add column if not exists last_error text;

create table if not exists public.campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade default auth.uid(),
  name text not null,
  objective text,
  status text not null default 'active' check (status in ('active', 'paused', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.videos (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade default auth.uid(),
  title text not null,
  description text,
  storage_path text,
  thumbnail_path text,
  duration_seconds integer,
  file_size_bytes bigint,
  status public.asset_status not null default 'uploaded',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.caption_generations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  video_id uuid references public.videos(id) on delete set null,
  created_by uuid not null references auth.users(id) on delete cascade default auth.uid(),
  tone text not null default 'clear',
  prompt text,
  caption_options jsonb not null default '[]'::jsonb,
  hashtags text[] not null default '{}',
  selected_caption text,
  created_at timestamptz not null default now()
);

create table if not exists public.scheduled_posts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_id uuid references public.campaigns(id) on delete set null,
  video_id uuid references public.videos(id) on delete set null,
  platform_account_id uuid references public.platform_accounts(id) on delete set null,
  created_by uuid not null references auth.users(id) on delete cascade default auth.uid(),
  title text not null,
  caption text not null,
  hashtags text[] not null default '{}',
  platforms public.platform_kind[] not null default '{}',
  cover_path text,
  scheduled_at timestamptz not null,
  status public.post_status not null default 'scheduled',
  preview_payload jsonb not null default '{}'::jsonb,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.publish_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  scheduled_post_id uuid not null references public.scheduled_posts(id) on delete cascade,
  platform public.platform_kind not null,
  status public.post_status not null,
  response_payload jsonb not null default '{}'::jsonb,
  error_message text,
  occurred_at timestamptz not null default now()
);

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

create table if not exists public.oauth_connection_states (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  platform public.platform_kind not null,
  state_hash text not null unique,
  account_label text,
  redirect_to text,
  requested_scopes text[] not null default '{}',
  expires_at timestamptz not null default (now() + interval '10 minutes'),
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.social_connection_tokens (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  platform_account_id uuid not null references public.platform_accounts(id) on delete cascade,
  platform public.platform_kind not null,
  provider_user_id text,
  access_token_ciphertext text not null,
  refresh_token_ciphertext text,
  token_type text,
  scopes text[] not null default '{}',
  expires_at timestamptz,
  provider_payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (platform_account_id)
);

create table if not exists public.social_connection_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  platform_account_id uuid references public.platform_accounts(id) on delete set null,
  platform public.platform_kind not null,
  event_type text not null check (event_type in ('oauth_started', 'oauth_completed', 'oauth_failed', 'token_refreshed', 'disconnected')),
  detail jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists platform_accounts_workspace_idx on public.platform_accounts(workspace_id);
create unique index if not exists platform_accounts_workspace_platform_external_uidx
  on public.platform_accounts(workspace_id, platform, external_account_id)
  where external_account_id is not null;
create index if not exists campaigns_workspace_idx on public.campaigns(workspace_id);
create index if not exists videos_workspace_idx on public.videos(workspace_id, created_at desc);
create index if not exists caption_generations_workspace_idx on public.caption_generations(workspace_id, created_at desc);
create index if not exists scheduled_posts_workspace_schedule_idx on public.scheduled_posts(workspace_id, scheduled_at desc);
create index if not exists publish_events_post_idx on public.publish_events(scheduled_post_id, occurred_at desc);
create index if not exists scheduled_post_targets_workspace_idx on public.scheduled_post_targets(workspace_id, scheduled_post_id);
create index if not exists scheduled_post_targets_due_idx on public.scheduled_post_targets(status, platform, created_at);
create index if not exists oauth_connection_states_state_idx on public.oauth_connection_states(state_hash, expires_at);
create index if not exists social_connection_tokens_workspace_idx on public.social_connection_tokens(workspace_id, platform);
create index if not exists social_connection_events_workspace_idx on public.social_connection_events(workspace_id, created_at desc);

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

drop trigger if exists set_profiles_updated_at on public.profiles;
create trigger set_profiles_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

drop trigger if exists set_workspaces_updated_at on public.workspaces;
create trigger set_workspaces_updated_at
before update on public.workspaces
for each row execute function public.set_updated_at();

drop trigger if exists set_platform_accounts_updated_at on public.platform_accounts;
create trigger set_platform_accounts_updated_at
before update on public.platform_accounts
for each row execute function public.set_updated_at();

drop trigger if exists set_campaigns_updated_at on public.campaigns;
create trigger set_campaigns_updated_at
before update on public.campaigns
for each row execute function public.set_updated_at();

drop trigger if exists set_videos_updated_at on public.videos;
create trigger set_videos_updated_at
before update on public.videos
for each row execute function public.set_updated_at();

drop trigger if exists set_scheduled_posts_updated_at on public.scheduled_posts;
create trigger set_scheduled_posts_updated_at
before update on public.scheduled_posts
for each row execute function public.set_updated_at();

drop trigger if exists set_scheduled_post_targets_updated_at on public.scheduled_post_targets;
create trigger set_scheduled_post_targets_updated_at
before update on public.scheduled_post_targets
for each row execute function public.set_updated_at();

drop trigger if exists set_social_connection_tokens_updated_at on public.social_connection_tokens;
create trigger set_social_connection_tokens_updated_at
before update on public.social_connection_tokens
for each row execute function public.set_updated_at();

create or replace function public.is_workspace_member(target_workspace uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.workspace_members member
    where member.workspace_id = target_workspace
      and member.user_id = auth.uid()
  );
$$;

create or replace function public.is_workspace_admin(target_workspace uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.workspace_members member
    where member.workspace_id = target_workspace
      and member.user_id = auth.uid()
      and member.role in ('owner', 'admin')
  );
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace_id uuid;
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', ''))
  on conflict (id) do nothing;

  insert into public.workspaces (owner_id, name)
  values (new.id, 'Pilot Post Workspace')
  returning id into workspace_id;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (workspace_id, new.id, 'owner')
  on conflict do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.platform_accounts enable row level security;
alter table public.campaigns enable row level security;
alter table public.videos enable row level security;
alter table public.caption_generations enable row level security;
alter table public.scheduled_posts enable row level security;
alter table public.publish_events enable row level security;
alter table public.scheduled_post_targets enable row level security;
alter table public.oauth_connection_states enable row level security;
alter table public.social_connection_tokens enable row level security;
alter table public.social_connection_events enable row level security;

drop policy if exists "Profiles are visible to their owner" on public.profiles;
create policy "Profiles are visible to their owner"
on public.profiles for select to authenticated
using (id = auth.uid());

drop policy if exists "Profiles can be updated by their owner" on public.profiles;
create policy "Profiles can be updated by their owner"
on public.profiles for update to authenticated
using (id = auth.uid())
with check (id = auth.uid());

drop policy if exists "Users can read their workspaces" on public.workspaces;
create policy "Users can read their workspaces"
on public.workspaces for select to authenticated
using (owner_id = auth.uid() or public.is_workspace_member(id));

drop policy if exists "Users can create owned workspaces" on public.workspaces;
create policy "Users can create owned workspaces"
on public.workspaces for insert to authenticated
with check (owner_id = auth.uid());

drop policy if exists "Admins can update workspaces" on public.workspaces;
create policy "Admins can update workspaces"
on public.workspaces for update to authenticated
using (public.is_workspace_admin(id))
with check (public.is_workspace_admin(id));

drop policy if exists "Owners can delete workspaces" on public.workspaces;
create policy "Owners can delete workspaces"
on public.workspaces for delete to authenticated
using (owner_id = auth.uid());

drop policy if exists "Members can read workspace membership" on public.workspace_members;
create policy "Members can read workspace membership"
on public.workspace_members for select to authenticated
using (user_id = auth.uid() or public.is_workspace_admin(workspace_id));

drop policy if exists "Owners can add workspace members" on public.workspace_members;
create policy "Owners can add workspace members"
on public.workspace_members for insert to authenticated
with check (
  public.is_workspace_admin(workspace_id)
  or (
    user_id = auth.uid()
    and role = 'owner'
    and exists (
      select 1
      from public.workspaces workspace
      where workspace.id = workspace_id
        and workspace.owner_id = auth.uid()
    )
  )
);

drop policy if exists "Admins can update workspace members" on public.workspace_members;
create policy "Admins can update workspace members"
on public.workspace_members for update to authenticated
using (public.is_workspace_admin(workspace_id))
with check (public.is_workspace_admin(workspace_id));

drop policy if exists "Admins can delete workspace members" on public.workspace_members;
create policy "Admins can delete workspace members"
on public.workspace_members for delete to authenticated
using (public.is_workspace_admin(workspace_id));

drop policy if exists "Members can read platform accounts" on public.platform_accounts;
create policy "Members can read platform accounts"
on public.platform_accounts for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists "Members can create platform accounts" on public.platform_accounts;
create policy "Members can create platform accounts"
on public.platform_accounts for insert to authenticated
with check (public.is_workspace_member(workspace_id) and created_by = auth.uid());

drop policy if exists "Admins can manage platform accounts" on public.platform_accounts;
create policy "Admins can manage platform accounts"
on public.platform_accounts for update to authenticated
using (public.is_workspace_admin(workspace_id))
with check (public.is_workspace_admin(workspace_id));

drop policy if exists "Admins can delete platform accounts" on public.platform_accounts;
create policy "Admins can delete platform accounts"
on public.platform_accounts for delete to authenticated
using (public.is_workspace_admin(workspace_id));

drop policy if exists "Members can read campaigns" on public.campaigns;
create policy "Members can read campaigns"
on public.campaigns for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists "Members can create campaigns" on public.campaigns;
create policy "Members can create campaigns"
on public.campaigns for insert to authenticated
with check (public.is_workspace_member(workspace_id) and created_by = auth.uid());

drop policy if exists "Members can update campaigns" on public.campaigns;
create policy "Members can update campaigns"
on public.campaigns for update to authenticated
using (public.is_workspace_member(workspace_id))
with check (public.is_workspace_member(workspace_id));

drop policy if exists "Admins can delete campaigns" on public.campaigns;
create policy "Admins can delete campaigns"
on public.campaigns for delete to authenticated
using (public.is_workspace_admin(workspace_id));

drop policy if exists "Members can read videos" on public.videos;
create policy "Members can read videos"
on public.videos for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists "Members can create videos" on public.videos;
create policy "Members can create videos"
on public.videos for insert to authenticated
with check (public.is_workspace_member(workspace_id) and created_by = auth.uid());

drop policy if exists "Members can update videos" on public.videos;
create policy "Members can update videos"
on public.videos for update to authenticated
using (public.is_workspace_member(workspace_id))
with check (public.is_workspace_member(workspace_id));

drop policy if exists "Admins can delete videos" on public.videos;
create policy "Admins can delete videos"
on public.videos for delete to authenticated
using (public.is_workspace_admin(workspace_id));

drop policy if exists "Members can read caption generations" on public.caption_generations;
create policy "Members can read caption generations"
on public.caption_generations for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists "Members can create caption generations" on public.caption_generations;
create policy "Members can create caption generations"
on public.caption_generations for insert to authenticated
with check (public.is_workspace_member(workspace_id) and created_by = auth.uid());

drop policy if exists "Members can read scheduled posts" on public.scheduled_posts;
create policy "Members can read scheduled posts"
on public.scheduled_posts for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists "Members can create scheduled posts" on public.scheduled_posts;
create policy "Members can create scheduled posts"
on public.scheduled_posts for insert to authenticated
with check (public.is_workspace_member(workspace_id) and created_by = auth.uid());

drop policy if exists "Members can update scheduled posts" on public.scheduled_posts;
create policy "Members can update scheduled posts"
on public.scheduled_posts for update to authenticated
using (public.is_workspace_member(workspace_id))
with check (public.is_workspace_member(workspace_id));

drop policy if exists "Admins can delete scheduled posts" on public.scheduled_posts;
create policy "Admins can delete scheduled posts"
on public.scheduled_posts for delete to authenticated
using (public.is_workspace_admin(workspace_id));

drop policy if exists "Members can read publish events" on public.publish_events;
create policy "Members can read publish events"
on public.publish_events for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists "Members can create publish events" on public.publish_events;
create policy "Members can create publish events"
on public.publish_events for insert to authenticated
with check (public.is_workspace_member(workspace_id));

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

drop policy if exists "Members can read social connection events" on public.social_connection_events;
create policy "Members can read social connection events"
on public.social_connection_events for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists "Admins can create social connection events" on public.social_connection_events;
create policy "Admins can create social connection events"
on public.social_connection_events for insert to authenticated
with check (public.is_workspace_admin(workspace_id));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'videos',
  'videos',
  false,
  524288000,
  array['video/mp4', 'video/quicktime', 'video/webm']::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'covers',
  'covers',
  false,
  10485760,
  array['image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Users can read own videos" on storage.objects;
create policy "Users can read own videos"
on storage.objects for select to authenticated
using (bucket_id = 'videos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can upload own videos" on storage.objects;
create policy "Users can upload own videos"
on storage.objects for insert to authenticated
with check (bucket_id = 'videos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can update own videos" on storage.objects;
create policy "Users can update own videos"
on storage.objects for update to authenticated
using (bucket_id = 'videos' and (storage.foldername(name))[1] = auth.uid()::text)
with check (bucket_id = 'videos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can delete own videos" on storage.objects;
create policy "Users can delete own videos"
on storage.objects for delete to authenticated
using (bucket_id = 'videos' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can read own covers" on storage.objects;
create policy "Users can read own covers"
on storage.objects for select to authenticated
using (bucket_id = 'covers' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can upload own covers" on storage.objects;
create policy "Users can upload own covers"
on storage.objects for insert to authenticated
with check (bucket_id = 'covers' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can update own covers" on storage.objects;
create policy "Users can update own covers"
on storage.objects for update to authenticated
using (bucket_id = 'covers' and (storage.foldername(name))[1] = auth.uid()::text)
with check (bucket_id = 'covers' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can delete own covers" on storage.objects;
create policy "Users can delete own covers"
on storage.objects for delete to authenticated
using (bucket_id = 'covers' and (storage.foldername(name))[1] = auth.uid()::text);
