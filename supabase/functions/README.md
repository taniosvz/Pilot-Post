# Supabase Edge Functions

## `generate-caption`

Server-side AI caption generator for Pilot Post. It requires an authenticated Supabase user and verifies that the requested workspace is visible through RLS before calling the AI provider.

Required Supabase function secrets:

```powershell
supabase secrets set AI_API_KEY="sk-..."
```

Optional secrets:

```powershell
supabase secrets set AI_MODEL="gpt-4o-mini"
supabase secrets set AI_API_BASE_URL="https://api.openai.com/v1"
```

Deploy:

```powershell
supabase functions deploy generate-caption
```

The key must stay in Supabase secrets. Do not put it in `.env.local` or any frontend file.

## `social-oauth-start` and `social-oauth-callback`

Server-side social account connection flow. The frontend calls `social-oauth-start`; the provider redirects back to
`social-oauth-callback`, which verifies state, exchanges the code, encrypts provider tokens, and updates
`platform_accounts`.

Required shared secret:

```powershell
supabase secrets set SOCIAL_TOKEN_ENCRYPTION_KEY="32+ random characters"
```

Required per provider:

```powershell
supabase secrets set TIKTOK_CLIENT_KEY="..." TIKTOK_CLIENT_SECRET="..."
supabase secrets set META_CLIENT_ID="..." META_CLIENT_SECRET="..." META_GRAPH_VERSION="v24.0"
supabase secrets set GOOGLE_CLIENT_ID="..." GOOGLE_CLIENT_SECRET="..."
supabase secrets set LINKEDIN_CLIENT_ID="..." LINKEDIN_CLIENT_SECRET="..."
```

Optional routing:

```powershell
supabase secrets set APP_BASE_URL="https://your-app.example"
supabase secrets set SOCIAL_OAUTH_REDIRECT_URI="https://acgrcotimbivjjtyalux.supabase.co/functions/v1/social-oauth-callback"
```

Deploy:

```powershell
supabase functions deploy social-oauth-start
supabase functions deploy social-oauth-callback --no-verify-jwt
```

Register the callback URL above in each provider console. Keep provider client secrets and token encryption keys in Supabase
secrets only.

## `social-disconnect`

Authenticated function that disconnects a connected account: best-effort revokes the provider token, deletes the encrypted
token row, flips `platform_accounts.status` to `disconnected`, and writes an audit event. Verified via the user JWT and RLS.

```powershell
supabase functions deploy social-disconnect
```

## `publish-scheduled-posts` — the automation engine

Processes the publishing queue. Two trigger modes:

- **Scheduled (pg_cron):** called every minute with the `x-cron-secret` header. Claims every due
  `scheduled_post_targets` row across all workspaces and publishes it.
- **Manual ("Publish now"):** called by an authenticated user with `{ "scheduled_post_id": "..." }`. The function
  verifies the user belongs to that post's workspace and publishes only that post.

How it works:

1. `claim_due_publish_targets` RPC claims due targets atomically (`FOR UPDATE SKIP LOCKED`), so overlapping runs never
   double-publish, and flips them to `publishing`.
2. For each target it signs a 1-hour URL for the private video, decrypts (and refreshes if needed) the provider token,
   and publishes: Instagram Reels (container flow), Facebook Reels (hosted upload), TikTok (PULL_FROM_URL),
   YouTube (resumable upload), LinkedIn (member video share).
3. Results are written to `scheduled_post_targets` + `publish_events`, failures are retried with exponential backoff up
   to `max_attempts`, and `rollup_scheduled_post_status` derives the parent post's status.

```powershell
supabase secrets set CRON_SECRET="another 32+ random secret"
supabase functions deploy publish-scheduled-posts --no-verify-jwt
```

Then enable the schedule with `supabase/pilot_post_cron_setup.sql`.

> Shared code for all functions lives in `supabase/functions/_shared/` (HTTP helpers, AES-GCM crypto, provider config,
> token lifecycle, and the per-platform publishers).

The easiest path is the one-shot script `scripts/deploy-edge-functions.ps1`, which sets every secret and deploys all
functions. See `BACKEND_SETUP.md` for the full credential walkthrough.
