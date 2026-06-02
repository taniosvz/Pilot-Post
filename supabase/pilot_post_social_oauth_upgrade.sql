-- Pilot Post social account connection upgrade.
-- Run this after the initial Pilot Post schema you already pasted into the Supabase SQL editor.

create extension if not exists pgcrypto;

alter table public.platform_accounts
  add column if not exists provider_user_id text,
  add column if not exists provider_username text,
  add column if not exists scopes text[] not null default '{}',
  add column if not exists connected_at timestamptz,
  add column if not exists token_expires_at timestamptz,
  add column if not exists last_error text;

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

create unique index if not exists platform_accounts_workspace_platform_external_uidx
  on public.platform_accounts(workspace_id, platform, external_account_id)
  where external_account_id is not null;

create index if not exists oauth_connection_states_state_idx
  on public.oauth_connection_states(state_hash, expires_at);

create index if not exists social_connection_tokens_workspace_idx
  on public.social_connection_tokens(workspace_id, platform);

create index if not exists social_connection_events_workspace_idx
  on public.social_connection_events(workspace_id, created_at desc);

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

drop trigger if exists set_social_connection_tokens_updated_at on public.social_connection_tokens;
create trigger set_social_connection_tokens_updated_at
before update on public.social_connection_tokens
for each row execute function public.set_updated_at();

alter table public.oauth_connection_states enable row level security;
alter table public.social_connection_tokens enable row level security;
alter table public.social_connection_events enable row level security;

-- Intentionally no browser-access RLS policies for oauth_connection_states.
-- Edge Functions use the service role key to create and consume short-lived OAuth state.

-- Intentionally no browser-access RLS policies for social_connection_tokens.
-- Provider access and refresh tokens stay server-side and encrypted.

drop policy if exists "Members can read social connection events" on public.social_connection_events;
create policy "Members can read social connection events"
on public.social_connection_events for select to authenticated
using (public.is_workspace_member(workspace_id));

drop policy if exists "Admins can create social connection events" on public.social_connection_events;
create policy "Admins can create social connection events"
on public.social_connection_events for insert to authenticated
with check (public.is_workspace_admin(workspace_id));
