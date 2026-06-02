// Starts a social OAuth connection.
//
// Verifies the caller, confirms they belong to the target workspace, stores a
// short-lived hashed CSRF state row, and returns the provider authorization URL.
// The provider redirects back to `social-oauth-callback` which finishes the job.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { jsonResponse, preflight } from '../_shared/http.ts';
import { randomToken, sha256Hex } from '../_shared/crypto.ts';
import {
  getProvider,
  getRedirectUri,
  isPlatform,
  platformLabels,
  readCredentials,
  type Platform
} from '../_shared/providers.ts';

interface StartRequest {
  workspace_id: string;
  platform: Platform;
  account_label?: string;
  redirect_to?: string;
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return preflight();
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const authorization = request.headers.get('Authorization') || '';

  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return jsonResponse({ error: 'Supabase Edge Function environment is incomplete.' }, 500);
  }
  if (!authorization.startsWith('Bearer ')) {
    return jsonResponse({ error: 'Authentication is required.' }, 401);
  }

  let body: StartRequest;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body.' }, 400);
  }

  if (!body?.workspace_id || typeof body.workspace_id !== 'string') {
    return jsonResponse({ error: 'workspace_id is required.' }, 400);
  }
  if (!isPlatform(body.platform)) {
    return jsonResponse({ error: 'Unsupported platform.' }, 400);
  }

  // Confirm credentials are configured before sending the user anywhere.
  const { credentials, missing } = readCredentials(body.platform);
  if (!credentials) {
    return jsonResponse({
      setup_required: true,
      error: `${platformLabels[body.platform]} connections are not enabled yet for this Pilot Post deployment.`,
      missing_env: missing
    });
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

  // RLS guarantees the user only sees workspaces they belong to.
  const { data: workspace, error: workspaceError } = await userClient
    .from('workspaces')
    .select('id')
    .eq('id', body.workspace_id)
    .maybeSingle();
  if (workspaceError) return jsonResponse({ error: workspaceError.message }, 400);
  if (!workspace) return jsonResponse({ error: 'Workspace not found or not accessible.' }, 403);

  const provider = getProvider(body.platform);
  const redirectUri = getRedirectUri(supabaseUrl);
  const stateToken = randomToken(32);
  const stateHash = await sha256Hex(stateToken);
  const redirectTo = safeRedirect(body.redirect_to || Deno.env.get('APP_BASE_URL') || '').toString();

  const { error: stateError } = await admin.from('oauth_connection_states').insert({
    workspace_id: body.workspace_id,
    created_by: userResult.user.id,
    platform: body.platform,
    state_hash: stateHash,
    account_label: body.account_label?.trim() || platformLabels[body.platform],
    redirect_to: redirectTo,
    requested_scopes: provider.scopes
  });
  if (stateError) return jsonResponse({ error: stateError.message }, 500);

  await admin.from('social_connection_events').insert({
    workspace_id: body.workspace_id,
    platform: body.platform,
    event_type: 'oauth_started',
    created_by: userResult.user.id,
    detail: { scopes: provider.scopes }
  });

  const authUrl = new URL(provider.authUrl);
  authUrl.searchParams.set(provider.clientIdParam, credentials.clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');

  // Facebook Login for Business does not accept inline scopes — permissions come
  // from a Login Configuration, passed as config_id. When META_LOGIN_CONFIG_ID is
  // set we use it for the Meta platforms; otherwise we fall back to inline scopes.
  const metaConfigId = Deno.env.get('META_LOGIN_CONFIG_ID');
  const useMetaConfig = body.platform === 'facebook' && Boolean(metaConfigId);

  if (useMetaConfig) {
    authUrl.searchParams.set('config_id', metaConfigId!);
  } else {
    authUrl.searchParams.set('scope', provider.scopes.join(provider.scopeSeparator));
  }
  authUrl.searchParams.set('state', stateToken);
  for (const [key, value] of Object.entries(provider.extraAuthParams)) {
    authUrl.searchParams.set(key, value);
  }

  return jsonResponse({
    authorization_url: authUrl.toString(),
    redirect_uri: redirectUri,
    scopes: provider.scopes
  });
});

function safeRedirect(value: string): URL {
  const fallback = Deno.env.get('APP_BASE_URL') || 'http://localhost:5173';
  try {
    const url = new URL(value || fallback);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return new URL(fallback);
    return url;
  } catch {
    return new URL(fallback);
  }
}
