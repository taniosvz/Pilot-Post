# Instagram Connection Setup For Pilot Post Operators

Run this after `supabase/pilot_post_social_oauth_upgrade.sql` has been applied in Supabase SQL Editor.

## Product Model

Pilot Post works like n8n or Buffer:

- Pilot Post owns one platform developer app for Instagram/Meta.
- End users do not create Meta developer apps.
- End users only click "Connect Instagram", sign in, approve access, and return to Pilot Post.
- The server stores encrypted tokens and uses them later for scheduling/publishing.

This file is only for the Pilot Post operator/developer who configures the shared Meta integration.

## Current Deployment Status

The OAuth Edge Functions have been deployed:

- `social-oauth-start`
- `social-oauth-callback`

The remaining setup is to create the shared Meta app and set its app ID and app secret as Supabase function secrets.

## Meta Requirements

For this implementation, use the Meta/Facebook Login flow:

- A Meta Developer app owned by Pilot Post.
- Facebook Login enabled for the app.
- An Instagram Professional account linked to a Facebook Page.
- Test users added to the Meta app as admin/developer/tester while testing.
- Permissions requested by the app:
  - `pages_show_list`
  - `pages_read_engagement`
  - `instagram_basic`
  - `instagram_content_publish`

Register this exact OAuth callback URL in the Meta app:

```text
https://acgrcotimbivjjtyalux.supabase.co/functions/v1/social-oauth-callback
```

## Set Meta Function Secrets

```powershell
npx.cmd supabase secrets set META_CLIENT_ID="your-meta-app-id" META_CLIENT_SECRET="your-meta-app-secret" META_GRAPH_VERSION="v24.0" --project-ref acgrcotimbivjjtyalux
```

Redeploy the start function after setting secrets:

```powershell
npx.cmd supabase functions deploy social-oauth-start --project-ref acgrcotimbivjjtyalux --use-api
```

## Test

1. Run `npm.cmd run dev`.
2. Sign in.
3. Open Accounts.
4. Select Instagram Reels.
5. Click Connect IG.
6. Complete Meta consent.
7. You should return to the local app and see the Instagram account listed.

## Publishing Note

This repo currently connects and stores Instagram tokens, uploads videos, and schedules posts. A dedicated Instagram publishing Edge Function still needs to be added before the Queue can actually publish a Reel to Instagram.

For a Reel, the server-side publishing flow will be:

1. Create a temporary public/signed URL for the scheduled video asset.
2. Create an Instagram media container with `media_type=REELS`.
3. Poll the container status until it is ready.
4. Call `media_publish`.
5. Write the result to `publish_events`.
