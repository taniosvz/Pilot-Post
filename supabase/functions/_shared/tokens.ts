// Token exchange, long-lived upgrade, refresh, and decryption.
//
// Used by the OAuth callback (exchange) and the publish worker (decrypt +
// refresh-on-demand). Keeping all of it here means the encryption format and the
// refresh rules live in exactly one place.

import { decryptSecret, encryptSecret } from './crypto.ts';
import {
  extractProviderError,
  fetchWithTimeout,
  safeJson
} from './http.ts';
import {
  getProvider,
  metaGraphVersion,
  normalizeScopes,
  type Platform
} from './providers.ts';

// Minimal structural type so this module does not depend on a specific
// @supabase/supabase-js version's generics.
export interface AdminClient {
  from: (table: string) => any;
}

export interface TokenResult {
  accessToken: string;
  refreshToken: string | null;
  tokenType: string | null;
  scopes: string[];
  expiresAt: string | null;
  raw: Record<string, unknown>;
}

/** Exchange an authorization code for an access token. */
export async function exchangeCodeForToken(
  platform: Platform,
  code: string,
  redirectUri: string,
  clientId: string,
  clientSecret: string
): Promise<TokenResult> {
  const provider = getProvider(platform);
  const params = new URLSearchParams({
    code,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code'
  });
  params.set(provider.clientIdParam, clientId);
  params.set('client_secret', clientSecret);

  const response =
    provider.tokenExchangeMethod === 'GET'
      ? await fetchWithTimeout(`${provider.tokenUrl}?${params.toString()}`)
      : await fetchWithTimeout(provider.tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: params
        });

  const json = await safeJson(response);
  if (!response.ok || !json.access_token) {
    throw new Error(extractProviderError(json, 'Token exchange failed.'));
  }
  return toTokenResult(json);
}

/**
 * Meta (Instagram/Facebook) issues a short-lived user token. Upgrade it to a
 * ~60 day long-lived token so connections survive past one hour.
 */
export async function exchangeMetaLongLivedToken(
  shortLivedToken: string,
  clientId: string,
  clientSecret: string
): Promise<TokenResult> {
  const url = `https://graph.facebook.com/${metaGraphVersion()}/oauth/access_token`;
  const params = new URLSearchParams({
    grant_type: 'fb_exchange_token',
    client_id: clientId,
    client_secret: clientSecret,
    fb_exchange_token: shortLivedToken
  });
  const response = await fetchWithTimeout(`${url}?${params.toString()}`);
  const json = await safeJson(response);
  if (!response.ok || !json.access_token) {
    throw new Error(extractProviderError(json, 'Meta long-lived token exchange failed.'));
  }
  return toTokenResult(json);
}

/**
 * Instagram Login issues a ~1 hour token. Upgrade it to a ~60 day long-lived
 * token via graph.instagram.com so connections survive.
 */
export async function exchangeInstagramLongLivedToken(
  shortLivedToken: string,
  clientSecret: string
): Promise<TokenResult> {
  const params = new URLSearchParams({
    grant_type: 'ig_exchange_token',
    client_secret: clientSecret,
    access_token: shortLivedToken
  });
  const response = await fetchWithTimeout(
    `https://graph.instagram.com/access_token?${params.toString()}`
  );
  const json = await safeJson(response);
  if (!response.ok || !json.access_token) {
    throw new Error(extractProviderError(json, 'Instagram long-lived token exchange failed.'));
  }
  return toTokenResult(json);
}

interface RefreshContext {
  client: AdminClient;
  platformAccountId: string;
  platform: Platform;
  encryptionKey: string;
}

/**
 * Decrypt the stored access token for an account and, when it is expired or
 * close to expiry and the provider supports refresh, transparently refresh and
 * persist the new token. Returns a token ready to call provider APIs with.
 */
export async function getUsableAccessToken(ctx: RefreshContext): Promise<{
  accessToken: string;
  tokenType: string | null;
  expiresAt: string | null;
}> {
  const { data: row, error } = await ctx.client
    .from('social_connection_tokens')
    .select(
      'access_token_ciphertext, refresh_token_ciphertext, token_type, expires_at'
    )
    .eq('platform_account_id', ctx.platformAccountId)
    .maybeSingle();

  if (error) throw new Error(`Token lookup failed: ${error.message}`);
  if (!row) throw new Error('No stored token for this account. Reconnect it.');

  const accessToken = await decryptSecret(row.access_token_ciphertext, ctx.encryptionKey);
  const expiresAt: string | null = row.expires_at;
  const provider = getProvider(ctx.platform);

  const skewMs = 120_000; // refresh 2 minutes before actual expiry
  const isExpiring = expiresAt ? new Date(expiresAt).getTime() - Date.now() < skewMs : false;

  if (!isExpiring || !provider.supportsRefresh || !row.refresh_token_ciphertext) {
    if (isExpiring && !provider.supportsRefresh) {
      throw new Error(
        `${ctx.platform} access token has expired. Reconnect the account to continue publishing.`
      );
    }
    return { accessToken, tokenType: row.token_type, expiresAt };
  }

  // Refresh path.
  const refreshToken = await decryptSecret(row.refresh_token_ciphertext, ctx.encryptionKey);
  const refreshed = await refreshAccessToken(ctx.platform, refreshToken);

  await ctx.client
    .from('social_connection_tokens')
    .update({
      access_token_ciphertext: await encryptSecret(refreshed.accessToken, ctx.encryptionKey),
      refresh_token_ciphertext: refreshed.refreshToken
        ? await encryptSecret(refreshed.refreshToken, ctx.encryptionKey)
        : row.refresh_token_ciphertext,
      token_type: refreshed.tokenType,
      expires_at: refreshed.expiresAt
    })
    .eq('platform_account_id', ctx.platformAccountId);

  await ctx.client
    .from('platform_accounts')
    .update({ token_expires_at: refreshed.expiresAt })
    .eq('id', ctx.platformAccountId);

  return {
    accessToken: refreshed.accessToken,
    tokenType: refreshed.tokenType,
    expiresAt: refreshed.expiresAt
  };
}

async function refreshAccessToken(platform: Platform, refreshToken: string): Promise<TokenResult> {
  const provider = getProvider(platform);
  const clientId = Deno.env.get(provider.clientIdEnv) || '';
  const clientSecret = Deno.env.get(provider.clientSecretEnv) || '';
  if (!clientId || !clientSecret) {
    throw new Error(`OAuth credentials are missing for ${platform}.`);
  }

  const params = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken });
  params.set(provider.clientIdParam, clientId);
  params.set('client_secret', clientSecret);

  const response = await fetchWithTimeout(provider.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params
  });
  const json = await safeJson(response);
  if (!response.ok || !json.access_token) {
    throw new Error(extractProviderError(json, `${platform} token refresh failed.`));
  }
  return toTokenResult(json);
}

function toTokenResult(json: Record<string, unknown>): TokenResult {
  const expiresIn = Number(json.expires_in || 0);
  return {
    accessToken: String(json.access_token),
    refreshToken: json.refresh_token ? String(json.refresh_token) : null,
    tokenType: json.token_type ? String(json.token_type) : null,
    scopes: normalizeScopes(json.scope || json.scopes),
    expiresAt: expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000).toISOString() : null,
    raw: json
  };
}

export function redactTokenPayload(value: Record<string, unknown>): Record<string, unknown> {
  const clone = { ...value };
  delete clone.access_token;
  delete clone.refresh_token;
  delete clone.id_token;
  return clone;
}
