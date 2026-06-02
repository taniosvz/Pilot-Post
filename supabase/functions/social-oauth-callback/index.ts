// Finishes a social OAuth connection.
//
// The provider redirects the user's browser here with `code` + `state`. We verify
// the state, exchange the code for tokens (upgrading Meta tokens to long-lived),
// resolve the provider account identity, encrypt and store the tokens, upsert the
// platform_accounts row, then redirect the browser back to the app.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';
import { encryptSecret, sha256Hex } from '../_shared/crypto.ts';
import { extractProviderError, fetchWithTimeout, safeJson } from '../_shared/http.ts';
import {
  getRedirectUri,
  metaGraphVersion,
  readCredentials,
  type Platform
} from '../_shared/providers.ts';
import {
  exchangeCodeForToken,
  exchangeInstagramLongLivedToken,
  exchangeMetaLongLivedToken,
  redactTokenPayload,
  type TokenResult
} from '../_shared/tokens.ts';

interface OAuthStateRow {
  id: string;
  workspace_id: string;
  created_by: string;
  platform: Platform;
  account_label: string | null;
  redirect_to: string | null;
  requested_scopes: string[] | null;
}

interface AccountIdentity {
  externalAccountId: string;
  providerUserId: string | null;
  providerUsername: string | null;
  label: string;
  accessToken?: string;
  refreshToken?: string | null;
  rawProfile: Record<string, unknown>;
}

Deno.serve(async (request) => {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const encryptionKey = Deno.env.get('SOCIAL_TOKEN_ENCRYPTION_KEY');

  if (!supabaseUrl || !serviceRoleKey || !encryptionKey) {
    return redirectWithStatus(null, 'error', null, 'OAuth backend is missing required Supabase secrets.');
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
  const callbackUrl = new URL(request.url);
  const stateToken = callbackUrl.searchParams.get('state') || '';
  const code = callbackUrl.searchParams.get('code') || '';
  const providerError =
    callbackUrl.searchParams.get('error_description') || callbackUrl.searchParams.get('error');

  if (!stateToken) return redirectWithStatus(null, 'error', null, 'Missing OAuth state.');

  const stateHash = await sha256Hex(stateToken);
  const { data: stateRow, error: stateError } = await admin
    .from('oauth_connection_states')
    .select('id, workspace_id, created_by, platform, account_label, redirect_to, requested_scopes')
    .eq('state_hash', stateHash)
    .is('consumed_at', null)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle();

  if (stateError || !stateRow) {
    return redirectWithStatus(null, 'error', null, 'OAuth state expired or could not be verified.');
  }

  const state = stateRow as OAuthStateRow;
  const redirectTo = state.redirect_to;

  if (providerError) {
    await consumeStateAndAudit(admin, state, 'oauth_failed', { error: providerError });
    return redirectWithStatus(redirectTo, 'error', state.platform, providerError);
  }
  if (!code) {
    await consumeStateAndAudit(admin, state, 'oauth_failed', { error: 'missing_code' });
    return redirectWithStatus(redirectTo, 'error', state.platform, 'Missing provider authorization code.');
  }

  try {
    const { credentials, missing } = readCredentials(state.platform);
    if (!credentials) throw new Error(`Missing provider credentials: ${missing.join(', ')}`);

    const redirectUri = getRedirectUri(supabaseUrl);
    let token = await exchangeCodeForToken(
      state.platform,
      code,
      redirectUri,
      credentials.clientId,
      credentials.clientSecret
    );

    // Upgrade to long-lived tokens (~60 days) before we resolve identity.
    if (state.platform === 'instagram') {
      // Instagram Login uses graph.instagram.com ig_exchange_token.
      token = await exchangeInstagramLongLivedToken(token.accessToken, credentials.clientSecret);
    } else if (state.platform === 'facebook') {
      try {
        token = await exchangeMetaLongLivedToken(
          token.accessToken,
          credentials.clientId,
          credentials.clientSecret
        );
      } catch (_) {
        // Non-fatal: fall back to the short-lived token if the upgrade fails.
      }
    }

    const identity = await resolveAccountIdentity(state.platform, token);
    const accountLabel = state.account_label?.trim() || identity.label;
    const tokenScopes = token.scopes.length ? token.scopes : state.requested_scopes || [];

    const accountPayload = {
      workspace_id: state.workspace_id,
      created_by: state.created_by,
      platform: state.platform,
      account_label: accountLabel,
      external_account_id: identity.externalAccountId,
      provider_user_id: identity.providerUserId,
      provider_username: identity.providerUsername,
      status: 'connected',
      scopes: tokenScopes,
      connected_at: new Date().toISOString(),
      token_expires_at: token.expiresAt,
      last_checked_at: new Date().toISOString(),
      last_error: null
    };

    const { data: existing } = await admin
      .from('platform_accounts')
      .select('id')
      .eq('workspace_id', state.workspace_id)
      .eq('platform', state.platform)
      .eq('external_account_id', identity.externalAccountId)
      .maybeSingle();

    let platformAccountId: string;
    if (existing?.id) {
      const { data, error } = await admin
        .from('platform_accounts')
        .update(accountPayload)
        .eq('id', existing.id)
        .select('id')
        .single();
      if (error) throw error;
      platformAccountId = data.id;
    } else {
      const { data, error } = await admin
        .from('platform_accounts')
        .insert(accountPayload)
        .select('id')
        .single();
      if (error) throw error;
      platformAccountId = data.id;
    }

    // For Instagram/Facebook we store the long-lived *page* token (never expires
    // while the user token is valid); for everyone else the user/refresh token.
    const accessToken = identity.accessToken || token.accessToken;
    const refreshToken = identity.refreshToken === undefined ? token.refreshToken : identity.refreshToken;

    const { error: tokenError } = await admin.from('social_connection_tokens').upsert(
      {
        workspace_id: state.workspace_id,
        platform_account_id: platformAccountId,
        platform: state.platform,
        provider_user_id: identity.providerUserId,
        access_token_ciphertext: await encryptSecret(accessToken, encryptionKey),
        refresh_token_ciphertext: refreshToken ? await encryptSecret(refreshToken, encryptionKey) : null,
        token_type: token.tokenType,
        scopes: tokenScopes,
        expires_at: token.expiresAt,
        provider_payload: { token: redactTokenPayload(token.raw), profile: identity.rawProfile }
      },
      { onConflict: 'platform_account_id' }
    );
    if (tokenError) throw tokenError;

    await consumeStateAndAudit(
      admin,
      state,
      'oauth_completed',
      {
        platform_account_id: platformAccountId,
        external_account_id: identity.externalAccountId,
        scopes: tokenScopes
      },
      platformAccountId
    );

    return redirectWithStatus(redirectTo, 'success', state.platform, `${accountLabel} connected.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'OAuth callback failed.';
    await consumeStateAndAudit(admin, state, 'oauth_failed', { error: message });
    return redirectWithStatus(redirectTo, 'error', state.platform, message);
  }
});

async function resolveAccountIdentity(platform: Platform, token: TokenResult): Promise<AccountIdentity> {
  if (platform === 'tiktok') return resolveTikTok(token);
  if (platform === 'youtube') return resolveYouTube(token);
  if (platform === 'instagram') return resolveInstagram(token);
  if (platform === 'facebook') return resolveMeta('facebook', token);
  return resolveLinkedIn(token);
}

async function resolveInstagram(token: TokenResult): Promise<AccountIdentity> {
  // Instagram Login: the IG-scoped user id is what publishing addresses.
  const json = await fetchJson(
    `https://graph.instagram.com/v21.0/me?fields=user_id,username&access_token=${encodeURIComponent(token.accessToken)}`
  );
  const userId = String(json.user_id || json.id || '');
  if (!userId) throw new Error('Instagram did not return an account id. Make sure it is a Business/Creator account.');
  const username = String(json.username || 'Instagram account');
  return {
    externalAccountId: userId,
    providerUserId: userId,
    providerUsername: username,
    label: username,
    rawProfile: json
  };
}

async function resolveTikTok(token: TokenResult): Promise<AccountIdentity> {
  const json = await fetchJson(
    'https://open.tiktokapis.com/v2/user/info/?fields=open_id,union_id,avatar_url,display_name',
    token.accessToken
  );
  const user = (json.data as Record<string, unknown> | undefined)?.user as Record<string, unknown> | undefined;
  const openId = String(user?.open_id || token.raw.open_id || '');
  if (!openId) throw new Error('TikTok did not return an account id.');
  const displayName = String(user?.display_name || 'TikTok account');
  return { externalAccountId: openId, providerUserId: openId, providerUsername: displayName, label: displayName, rawProfile: json };
}

async function resolveYouTube(token: TokenResult): Promise<AccountIdentity> {
  const json = await fetchJson(
    'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
    token.accessToken
  );
  const channel = Array.isArray(json.items) ? (json.items[0] as Record<string, unknown> | undefined) : undefined;
  if (!channel?.id) throw new Error('YouTube did not return a channel for this account.');
  const snippet = channel.snippet as Record<string, unknown> | undefined;
  const title = String(snippet?.title || 'YouTube channel');
  return { externalAccountId: String(channel.id), providerUserId: String(channel.id), providerUsername: title, label: title, rawProfile: json };
}

async function resolveMeta(platform: 'instagram' | 'facebook', token: TokenResult): Promise<AccountIdentity> {
  const graph = metaGraphVersion();
  const pagesUrl = `https://graph.facebook.com/${graph}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username}&access_token=${encodeURIComponent(token.accessToken)}`;
  const pagesJson = await fetchJson(pagesUrl);
  const pages = Array.isArray(pagesJson.data) ? (pagesJson.data as Record<string, unknown>[]) : [];

  if (platform === 'instagram') {
    const page = pages.find((p) => Boolean(p.instagram_business_account));
    const ig = page?.instagram_business_account as Record<string, unknown> | undefined;
    if (!page || !ig?.id) {
      throw new Error(
        'No Instagram professional account is linked to this login. In Instagram, switch to a Business/Creator account and link it to a Facebook Page, then reconnect.'
      );
    }
    const username = String(ig.username || 'Instagram account');
    return {
      externalAccountId: String(ig.id),
      providerUserId: String(ig.id),
      providerUsername: username,
      label: username,
      // Page token is what publishes IG content; store it as the usable token.
      accessToken: page.access_token ? String(page.access_token) : token.accessToken,
      refreshToken: null,
      rawProfile: { page, instagram: ig }
    };
  }

  const page = pages[0];
  if (page?.id) {
    const name = String(page.name || 'Facebook Page');
    return {
      externalAccountId: String(page.id),
      providerUserId: String(page.id),
      providerUsername: name,
      label: name,
      accessToken: page.access_token ? String(page.access_token) : token.accessToken,
      refreshToken: null,
      rawProfile: { page }
    };
  }
  throw new Error('No Facebook Page was found for this login. Create or grant access to a Page, then reconnect.');
}

async function resolveLinkedIn(token: TokenResult): Promise<AccountIdentity> {
  const json = await fetchJson('https://api.linkedin.com/v2/userinfo', token.accessToken);
  const subject = String(json.sub || '');
  if (!subject) throw new Error('LinkedIn did not return a member id.');
  const name = String(json.name || json.given_name || 'LinkedIn member');
  return { externalAccountId: subject, providerUserId: subject, providerUsername: name, label: name, rawProfile: json };
}

async function fetchJson(url: string, bearerToken?: string): Promise<Record<string, unknown>> {
  const response = await fetchWithTimeout(url, {
    headers: bearerToken ? { Authorization: `Bearer ${bearerToken}` } : undefined
  });
  const json = await safeJson(response);
  if (!response.ok) throw new Error(extractProviderError(json, 'Provider profile request failed.'));
  return json;
}

async function consumeStateAndAudit(
  admin: ReturnType<typeof createClient>,
  state: OAuthStateRow,
  eventType: 'oauth_completed' | 'oauth_failed',
  detail: Record<string, unknown>,
  platformAccountId?: string
) {
  await Promise.all([
    admin.from('oauth_connection_states').update({ consumed_at: new Date().toISOString() }).eq('id', state.id),
    admin.from('social_connection_events').insert({
      workspace_id: state.workspace_id,
      platform_account_id: platformAccountId || null,
      platform: state.platform,
      event_type: eventType,
      detail,
      created_by: state.created_by
    })
  ]);
}

function safeRedirect(value: string | null | undefined): URL {
  const fallback = Deno.env.get('APP_BASE_URL') || 'http://localhost:5173';
  try {
    const url = new URL(value || fallback);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return new URL(fallback);
    return url;
  } catch {
    return new URL(fallback);
  }
}

function redirectWithStatus(
  value: string | null | undefined,
  status: 'success' | 'error',
  platform: Platform | null,
  message: string
): Response {
  const target = safeRedirect(value);
  target.searchParams.set('connection_status', status);
  if (platform) target.searchParams.set('platform', platform);
  target.searchParams.set('message', message.slice(0, 220));
  return Response.redirect(target.toString(), 302);
}
