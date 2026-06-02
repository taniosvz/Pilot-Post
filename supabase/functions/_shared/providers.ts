// Single source of truth for every social platform Pilot Post integrates with.
// The OAuth start, OAuth callback, and token refresh logic all read from here so
// scopes, endpoints, and credential env names can never drift apart.

export type Platform = 'youtube' | 'tiktok' | 'instagram' | 'facebook' | 'linkedin';

export const PLATFORMS: Platform[] = ['youtube', 'tiktok', 'instagram', 'facebook', 'linkedin'];

export const platformLabels: Record<Platform, string> = {
  youtube: 'YouTube Shorts',
  tiktok: 'TikTok',
  instagram: 'Instagram Reels',
  facebook: 'Facebook Reels',
  linkedin: 'LinkedIn Video'
};

export function isPlatform(value: unknown): value is Platform {
  return typeof value === 'string' && (PLATFORMS as string[]).includes(value);
}

export function metaGraphVersion(): string {
  return Deno.env.get('META_GRAPH_VERSION') || 'v21.0';
}

export interface ProviderConfig {
  /** Authorization (consent screen) URL. */
  authUrl: string;
  /** Token exchange / refresh URL. */
  tokenUrl: string;
  /** Env var holding the public client id / client key. */
  clientIdEnv: string;
  /** Some providers name the client id parameter differently (TikTok = client_key). */
  clientIdParam: string;
  clientSecretEnv: string;
  scopes: string[];
  scopeSeparator: string;
  /** Extra query params appended to the authorization URL. */
  extraAuthParams: Record<string, string>;
  /** Whether the token exchange expects GET (Meta) instead of POST form body. */
  tokenExchangeMethod: 'GET' | 'POST';
  /** Whether the provider issues refresh tokens we can use to stay connected. */
  supportsRefresh: boolean;
}

export function getProvider(platform: Platform): ProviderConfig {
  const graph = metaGraphVersion();
  const metaAuthUrl = `https://www.facebook.com/${graph}/dialog/oauth`;
  const metaTokenUrl = `https://graph.facebook.com/${graph}/oauth/access_token`;

  const providers: Record<Platform, ProviderConfig> = {
    youtube: {
      authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      clientIdEnv: 'GOOGLE_CLIENT_ID',
      clientIdParam: 'client_id',
      clientSecretEnv: 'GOOGLE_CLIENT_SECRET',
      scopes: [
        'https://www.googleapis.com/auth/youtube.upload',
        'https://www.googleapis.com/auth/youtube.readonly'
      ],
      scopeSeparator: ' ',
      extraAuthParams: {
        access_type: 'offline',
        include_granted_scopes: 'true',
        prompt: 'consent'
      },
      tokenExchangeMethod: 'POST',
      supportsRefresh: true
    },
    tiktok: {
      authUrl: 'https://www.tiktok.com/v2/auth/authorize/',
      tokenUrl: 'https://open.tiktokapis.com/v2/oauth/token/',
      clientIdEnv: 'TIKTOK_CLIENT_KEY',
      clientIdParam: 'client_key',
      clientSecretEnv: 'TIKTOK_CLIENT_SECRET',
      scopes: ['user.info.basic', 'video.upload', 'video.publish'],
      scopeSeparator: ',',
      extraAuthParams: {},
      tokenExchangeMethod: 'POST',
      supportsRefresh: true
    },
    // Instagram API with Instagram Login (Meta's recommended path for publishing
    // to a creator's own IG): the creator signs in directly with Instagram, no
    // Facebook Page needed. Tokens + publishing run on graph.instagram.com.
    instagram: {
      authUrl: 'https://www.instagram.com/oauth/authorize',
      tokenUrl: 'https://api.instagram.com/oauth/access_token',
      clientIdEnv: 'INSTAGRAM_CLIENT_ID',
      clientIdParam: 'client_id',
      clientSecretEnv: 'INSTAGRAM_CLIENT_SECRET',
      scopes: ['instagram_business_basic', 'instagram_business_content_publish'],
      scopeSeparator: ',',
      extraAuthParams: {},
      tokenExchangeMethod: 'POST',
      // We exchange for a 60-day long-lived token after connecting.
      supportsRefresh: false
    },
    facebook: {
      authUrl: metaAuthUrl,
      tokenUrl: metaTokenUrl,
      clientIdEnv: 'META_CLIENT_ID',
      clientIdParam: 'client_id',
      clientSecretEnv: 'META_CLIENT_SECRET',
      scopes: [
        'pages_show_list',
        'pages_read_engagement',
        'pages_manage_posts',
        'business_management'
      ],
      scopeSeparator: ',',
      extraAuthParams: {},
      tokenExchangeMethod: 'GET',
      supportsRefresh: false
    },
    linkedin: {
      authUrl: 'https://www.linkedin.com/oauth/v2/authorization',
      tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
      clientIdEnv: 'LINKEDIN_CLIENT_ID',
      clientIdParam: 'client_id',
      clientSecretEnv: 'LINKEDIN_CLIENT_SECRET',
      scopes: ['openid', 'profile', 'w_member_social'],
      scopeSeparator: ' ',
      extraAuthParams: {},
      tokenExchangeMethod: 'POST',
      supportsRefresh: true
    }
  };

  return providers[platform];
}

export interface ProviderCredentials {
  clientId: string;
  clientSecret: string;
}

/** Returns credentials or the list of missing env names (never throws). */
export function readCredentials(
  platform: Platform
): { credentials?: ProviderCredentials; missing: string[] } {
  const provider = getProvider(platform);
  const clientId = Deno.env.get(provider.clientIdEnv) || '';
  const clientSecret = Deno.env.get(provider.clientSecretEnv) || '';
  const missing: string[] = [];
  if (!clientId) missing.push(provider.clientIdEnv);
  if (!clientSecret) missing.push(provider.clientSecretEnv);
  if (!Deno.env.get('SOCIAL_TOKEN_ENCRYPTION_KEY')) missing.push('SOCIAL_TOKEN_ENCRYPTION_KEY');
  if (missing.length) return { missing };
  return { credentials: { clientId, clientSecret }, missing: [] };
}

export function getRedirectUri(supabaseUrl: string): string {
  return (
    Deno.env.get('SOCIAL_OAUTH_REDIRECT_URI') ||
    `${supabaseUrl.replace(/\/$/, '')}/functions/v1/social-oauth-callback`
  );
}

export function normalizeScopes(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (typeof value === 'string') {
    return value
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}
