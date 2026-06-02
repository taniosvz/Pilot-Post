// Disconnects a connected social account.
//
// Verifies the caller belongs to the workspace (via RLS-backed read), best-effort
// revokes the provider token, deletes the encrypted token row, flips the account
// to `disconnected`, and writes an audit event. Tokens never reach the browser.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { jsonResponse, preflight, fetchWithTimeout } from '../_shared/http.ts';
import { decryptSecret } from '../_shared/crypto.ts';
import type { Platform } from '../_shared/providers.ts';

interface DisconnectRequest {
  platform_account_id: string;
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return preflight();
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const encryptionKey = Deno.env.get('SOCIAL_TOKEN_ENCRYPTION_KEY');
  const authorization = request.headers.get('Authorization') || '';

  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return jsonResponse({ error: 'Supabase Edge Function environment is incomplete.' }, 500);
  }
  if (!authorization.startsWith('Bearer ')) {
    return jsonResponse({ error: 'Authentication is required.' }, 401);
  }

  let body: DisconnectRequest;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body.' }, 400);
  }
  if (!body?.platform_account_id) {
    return jsonResponse({ error: 'platform_account_id is required.' }, 400);
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false }
  });
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });

  const { data: userResult, error: userError } = await userClient.auth.getUser();
  if (userError || !userResult.user) {
    return jsonResponse({ error: 'Invalid or expired user session.' }, 401);
  }

  // RLS ensures the user can only read accounts in their own workspaces.
  const { data: account, error: accountError } = await userClient
    .from('platform_accounts')
    .select('id, workspace_id, platform, account_label')
    .eq('id', body.platform_account_id)
    .maybeSingle();
  if (accountError) return jsonResponse({ error: accountError.message }, 400);
  if (!account) return jsonResponse({ error: 'Account not found or not accessible.' }, 403);

  // Best-effort provider-side revocation.
  if (encryptionKey) {
    const { data: tokenRow } = await admin
      .from('social_connection_tokens')
      .select('access_token_ciphertext')
      .eq('platform_account_id', account.id)
      .maybeSingle();
    if (tokenRow?.access_token_ciphertext) {
      try {
        const accessToken = await decryptSecret(tokenRow.access_token_ciphertext, encryptionKey);
        await revokeProviderToken(account.platform as Platform, accessToken);
      } catch (_) {
        // Revocation is best-effort; we still remove the local token below.
      }
    }
  }

  await admin.from('social_connection_tokens').delete().eq('platform_account_id', account.id);
  await admin
    .from('platform_accounts')
    .update({
      status: 'disconnected',
      connected_at: null,
      token_expires_at: null,
      last_error: null,
      last_checked_at: new Date().toISOString()
    })
    .eq('id', account.id);

  await admin.from('social_connection_events').insert({
    workspace_id: account.workspace_id,
    platform_account_id: account.id,
    platform: account.platform,
    event_type: 'disconnected',
    detail: { account_label: account.account_label },
    created_by: userResult.user.id
  });

  return jsonResponse({ ok: true, status: 'disconnected' });
});

async function revokeProviderToken(platform: Platform, accessToken: string): Promise<void> {
  if (platform === 'youtube') {
    await fetchWithTimeout('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: accessToken })
    });
  } else if (platform === 'tiktok') {
    const clientKey = Deno.env.get('TIKTOK_CLIENT_KEY') || '';
    const clientSecret = Deno.env.get('TIKTOK_CLIENT_SECRET') || '';
    if (clientKey && clientSecret) {
      await fetchWithTimeout('https://open.tiktokapis.com/v2/oauth/revoke/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_key: clientKey, client_secret: clientSecret, token: accessToken })
      });
    }
  }
  // Meta and LinkedIn tokens are simply discarded server-side.
}
