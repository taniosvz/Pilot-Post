# Pilot Post

Production-oriented React + Supabase implementation for the Pilot Post deck: an AI-assisted multi-platform video posting system.

## What Is Included

- Authenticated workspace shell with Supabase Auth.
- Video upload path using private Supabase Storage buckets.
- AI caption drafting UX with saved caption generation records.
- Multi-platform account registry with server-side OAuth connection flow.
- Scheduled post queue, preview, statuses, and publish event schema.
- RLS policies for workspaces, posts, videos, captions, platform accounts, OAuth audit events, and storage objects.

## Local Setup

```powershell
npm.cmd install
npm.cmd run dev
```

The browser-safe Supabase values are in `.env.local`. Keep service-role and `sb_secret_...` keys out of frontend code.

## Supabase Schema

The migration is at:

```text
supabase/migrations/20260526195000_initial_pilot_post_schema.sql
```

It creates the required tables, enum types, triggers, RLS policies, and private storage buckets.

Remote SQL deployment through `scripts/apply-supabase-schema.ps1` requires a Supabase Management API personal access token (`sbp_...`) with database write permission. Project API keys (`sb_publishable_...`, `sb_secret_...`, `anon`, and `service_role`) are for project data APIs, not Management API DDL.

```powershell
.\scripts\apply-supabase-schema.ps1 -AccessToken "sbp_your_management_pat"
```

## AI Caption Backend

The AI caption backend lives in:

```text
supabase/functions/generate-caption/index.ts
```

Set the AI provider key as a Supabase Edge Function secret, not in frontend `.env.local`:

```powershell
supabase secrets set AI_API_KEY="your_server_only_ai_key"
supabase secrets set AI_MODEL="gpt-4o-mini"
supabase functions deploy generate-caption
```

Optional, for an OpenAI-compatible provider with a custom base URL:

```powershell
supabase secrets set AI_API_BASE_URL="https://api.openai.com/v1"
```

After deployment, the Composer page's **Generate caption** button calls `generate-caption`, saves a row in `caption_generations`, and fills the caption and hashtags in the form.

## Social Account Connection Backend

The Accounts page calls Supabase Edge Functions for social OAuth:

```text
supabase/functions/social-oauth-start/index.ts
supabase/functions/social-oauth-callback/index.ts
```

`social-oauth-start` creates a short-lived state row and returns the provider authorization URL. `social-oauth-callback`
exchanges the provider code, stores encrypted token rows in `social_connection_tokens`, updates `platform_accounts`, and
writes `social_connection_events`.

This is a managed SaaS integration model. Pilot Post owns one approved provider app per platform; end users only click
**Connect**, sign into Instagram/TikTok/YouTube/etc., approve access, and return to the workspace. End users do not create
developer apps or configure API keys.

Required operator-only function secrets include `SOCIAL_TOKEN_ENCRYPTION_KEY` plus provider app credentials such as
`TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `META_CLIENT_ID`, `META_CLIENT_SECRET`, `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET`, `LINKEDIN_CLIENT_ID`, and `LINKEDIN_CLIENT_SECRET`. Register this callback URL in each provider:

```text
https://acgrcotimbivjjtyalux.supabase.co/functions/v1/social-oauth-callback
```

## Publishing Automation Engine

The scheduling/automation engine from the deck is implemented by the `publish-scheduled-posts` Edge Function plus a
`pg_cron` job. Every minute the cron job calls the worker, which atomically claims due `scheduled_post_targets`, signs the
private video, decrypts/refreshes the provider token, and publishes to Instagram Reels, Facebook Reels, TikTok, YouTube,
and LinkedIn. Failures retry with exponential backoff, and every attempt is recorded in `publish_events`. Users can also
trigger an immediate publish from the Queue with **Publish now**.

Enable it with `supabase/pilot_post_cron_setup.sql` after deploying the functions.

## Finishing the backend — credentials

Follow **[`BACKEND_SETUP.md`](BACKEND_SETUP.md)** for the complete, step-by-step guide to obtaining every API token
(Supabase, OpenAI, Meta, Google/YouTube, TikTok, LinkedIn) and deploying the whole backend with the two scripts in
`scripts/`.
