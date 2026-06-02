// Pilot Post publishing worker — the scheduling/automation engine.
//
// Invoked two ways:
//   1. By pg_cron (every minute) with the `x-cron-secret` header. It claims every
//      due target across all workspaces and publishes them.
//   2. By an authenticated user (Bearer JWT) with `{ scheduled_post_id }` to
//      "publish now" — the worker verifies the caller is a member of that post's
//      workspace before processing only that post.
//
// Targets are claimed atomically (FOR UPDATE SKIP LOCKED inside an RPC) so two
// overlapping invocations never double-publish. Each target is fully isolated:
// one platform failing never blocks the others, and failures are retried with
// exponential backoff up to max_attempts.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { jsonResponse, preflight } from '../_shared/http.ts';
import { isPlatform, type Platform } from '../_shared/providers.ts';
import { getUsableAccessToken } from '../_shared/tokens.ts';
import { buildCaption, publishToPlatform } from '../_shared/publishers.ts';

interface ClaimedTarget {
  target_id: string;
  workspace_id: string;
  scheduled_post_id: string;
  platform_account_id: string;
  platform: Platform;
  attempts: number;
  max_attempts: number;
  provider_container_id: string | null;
  title: string;
  caption: string;
  hashtags: string[];
  storage_path: string | null;
  external_account_id: string | null;
}

const SIGNED_URL_TTL_SECONDS = 60 * 60; // 1 hour
const DEFAULT_BATCH = 10;

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return preflight();
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const encryptionKey = Deno.env.get('SOCIAL_TOKEN_ENCRYPTION_KEY');
  const cronSecret = Deno.env.get('CRON_SECRET');

  if (!supabaseUrl || !serviceRoleKey || !anonKey || !encryptionKey) {
    return jsonResponse({ error: 'Publishing worker environment is incomplete.' }, 500);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });

  let body: { scheduled_post_id?: string; limit?: number } = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  // ---- Authorization: cron secret OR authenticated workspace member. --------
  const providedSecret = request.headers.get('x-cron-secret') || '';
  const authorization = request.headers.get('Authorization') || '';
  let restrictToPostId: string | null = null;

  const isCron = Boolean(cronSecret) && timingSafeEqual(providedSecret, cronSecret!);

  if (!isCron) {
    if (!authorization.startsWith('Bearer ')) {
      return jsonResponse({ error: 'Authentication is required.' }, 401);
    }
    if (!body.scheduled_post_id) {
      return jsonResponse({ error: 'scheduled_post_id is required for manual publishing.' }, 400);
    }
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false }
    });
    const { data: userResult, error: userError } = await userClient.auth.getUser();
    if (userError || !userResult.user) {
      return jsonResponse({ error: 'Invalid or expired user session.' }, 401);
    }
    // RLS on scheduled_posts ensures the user can only see their own workspace posts.
    const { data: post, error: postError } = await userClient
      .from('scheduled_posts')
      .select('id')
      .eq('id', body.scheduled_post_id)
      .maybeSingle();
    if (postError || !post) {
      return jsonResponse({ error: 'Post not found or not accessible.' }, 403);
    }
    restrictToPostId = body.scheduled_post_id;
  }

  // ---- Claim due targets atomically. ----------------------------------------
  const limit = Math.min(Math.max(Number(body.limit) || DEFAULT_BATCH, 1), 50);
  const { data: claimed, error: claimError } = await admin.rpc('claim_due_publish_targets', {
    p_limit: limit,
    p_post_id: restrictToPostId
  });

  if (claimError) {
    return jsonResponse({ error: `Failed to claim targets: ${claimError.message}` }, 500);
  }

  const targets = (claimed || []) as ClaimedTarget[];
  if (!targets.length) {
    return jsonResponse({ processed: 0, results: [], message: 'No due targets.' });
  }

  const results = [];
  for (const target of targets) {
    results.push(await processTarget(admin, target, supabaseUrl, serviceRoleKey, encryptionKey!));
  }

  // Roll up parent post statuses for everything we touched.
  const postIds = [...new Set(targets.map((t) => t.scheduled_post_id))];
  for (const postId of postIds) {
    await admin.rpc('rollup_scheduled_post_status', { p_post_id: postId });
  }

  return jsonResponse({
    processed: results.length,
    succeeded: results.filter((r) => r.status === 'published').length,
    failed: results.filter((r) => r.status === 'failed').length,
    retrying: results.filter((r) => r.status === 'retry').length,
    results
  });
});

async function processTarget(
  admin: ReturnType<typeof createClient>,
  target: ClaimedTarget,
  supabaseUrl: string,
  serviceRoleKey: string,
  encryptionKey: string
) {
  try {
    if (!isPlatform(target.platform)) throw new Error(`Unsupported platform ${target.platform}.`);
    if (!target.storage_path) throw new Error('Scheduled post has no uploaded video to publish.');
    if (!target.external_account_id) {
      throw new Error('Connected account is missing its provider id. Reconnect it.');
    }

    // 1. Sign the private video so the provider can pull it.
    const { data: signed, error: signError } = await admin.storage
      .from('videos')
      .createSignedUrl(target.storage_path, SIGNED_URL_TTL_SECONDS);
    if (signError || !signed?.signedUrl) {
      throw new Error(`Could not sign the video URL: ${signError?.message || 'unknown error'}`);
    }
    const videoUrl = signed.signedUrl.startsWith('http')
      ? signed.signedUrl
      : `${supabaseUrl.replace(/\/$/, '')}${signed.signedUrl}`;

    // 2. Decrypt (and refresh if needed) the access token.
    const token = await getUsableAccessToken({
      client: admin as unknown as { from: (t: string) => any },
      platformAccountId: target.platform_account_id,
      platform: target.platform,
      encryptionKey
    });

    // 3. Publish.
    const caption = buildCaption(target.caption, target.hashtags);
    const result = await publishToPlatform({
      platform: target.platform,
      accessToken: token.accessToken,
      videoUrl,
      caption,
      title: target.title,
      externalAccountId: target.external_account_id,
      resumeContainerId: target.provider_container_id
    });

    // 4. Mark published + audit.
    await admin
      .from('scheduled_post_targets')
      .update({
        status: 'published',
        provider_post_id: result.providerPostId,
        provider_container_id: result.containerId ?? target.provider_container_id,
        response_payload: result.raw,
        error_message: null,
        next_attempt_at: null
      })
      .eq('id', target.target_id);

    await admin.from('publish_events').insert({
      workspace_id: target.workspace_id,
      scheduled_post_id: target.scheduled_post_id,
      platform: target.platform,
      status: 'published',
      response_payload: { provider_post_id: result.providerPostId }
    });

    return { target_id: target.target_id, platform: target.platform, status: 'published' };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Publishing failed.';
    const isRetryable = message.startsWith('RETRY:') || isTransient(message);
    const cleanMessage = message.replace(/^RETRY:/, '');
    const canRetry = isRetryable && target.attempts < target.max_attempts;

    if (canRetry) {
      // Exponential backoff: 2^attempts minutes, capped at 30 min.
      const delayMinutes = Math.min(2 ** target.attempts, 30);
      const nextAttemptAt = new Date(Date.now() + delayMinutes * 60_000).toISOString();
      await admin
        .from('scheduled_post_targets')
        .update({
          status: 'scheduled',
          error_message: cleanMessage,
          next_attempt_at: nextAttemptAt
        })
        .eq('id', target.target_id);
      return { target_id: target.target_id, platform: target.platform, status: 'retry', error: cleanMessage };
    }

    await admin
      .from('scheduled_post_targets')
      .update({ status: 'failed', error_message: cleanMessage, next_attempt_at: null })
      .eq('id', target.target_id);

    await admin.from('publish_events').insert({
      workspace_id: target.workspace_id,
      scheduled_post_id: target.scheduled_post_id,
      platform: target.platform,
      status: 'failed',
      error_message: cleanMessage
    });

    // Surface the latest error on the connected account for the UI.
    await admin
      .from('platform_accounts')
      .update({ last_error: cleanMessage, last_checked_at: new Date().toISOString() })
      .eq('id', target.platform_account_id);

    return { target_id: target.target_id, platform: target.platform, status: 'failed', error: cleanMessage };
  }
}

/** Network / rate-limit style errors are worth retrying even without the RETRY prefix. */
function isTransient(message: string): boolean {
  return /\b(timeout|timed out|rate limit|429|temporarily|try again|processing|ECONN|network|fetch failed|503|502|500)\b/i.test(
    message
  );
}

/** Constant-time string comparison to avoid leaking the cron secret via timing. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}
