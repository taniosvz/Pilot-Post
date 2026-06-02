// Per-platform video publishers.
//
// Every publisher receives a `PublishContext` (the already-decrypted access
// token, the externally fetchable signed video URL, and the caption) and returns
// a `PublishResult`. Publishers throw on failure with a human-readable message;
// the worker turns that into a retry or a terminal failure.

import {
  extractProviderError,
  fetchWithTimeout,
  safeJson,
  safeText,
  sleep
} from './http.ts';
import { metaGraphVersion, type Platform } from './providers.ts';

export interface PublishContext {
  platform: Platform;
  accessToken: string;
  /** Time-limited, publicly fetchable URL to the video asset. */
  videoUrl: string;
  /** Caption with hashtags already appended. */
  caption: string;
  title: string;
  /** Provider account id (IG user id, FB page id, YouTube channel id, ...). */
  externalAccountId: string;
  /** Optional: a container/publish id from a previous attempt to resume polling. */
  resumeContainerId?: string | null;
}

export interface PublishResult {
  providerPostId: string | null;
  /** Saved so a retry can resume an async job instead of re-uploading. */
  containerId?: string | null;
  raw: Record<string, unknown>;
}

export function buildCaption(caption: string, hashtags: string[] | undefined, limit = 2200): string {
  const tags = (hashtags || []).filter(Boolean).join(' ');
  const combined = [caption?.trim(), tags].filter(Boolean).join('\n\n');
  return combined.slice(0, limit);
}

export async function publishToPlatform(ctx: PublishContext): Promise<PublishResult> {
  switch (ctx.platform) {
    case 'instagram':
      return publishInstagramReel(ctx);
    case 'facebook':
      return publishFacebookReel(ctx);
    case 'tiktok':
      return publishTikTok(ctx);
    case 'youtube':
      return publishYouTube(ctx);
    case 'linkedin':
      return publishLinkedIn(ctx);
    default:
      throw new Error(`No publisher implemented for ${ctx.platform}.`);
  }
}

// ---------------------------------------------------------------------------
// Instagram Reels — Graph API container flow.
// 1. create REELS container with video_url  2. poll status  3. media_publish
// ---------------------------------------------------------------------------
async function publishInstagramReel(ctx: PublishContext): Promise<PublishResult> {
  const graph = metaGraphVersion();
  // Instagram Login publishes on graph.instagram.com with the IG user token.
  const base = `https://graph.instagram.com/${graph}`;

  let containerId = ctx.resumeContainerId || null;
  if (!containerId) {
    const createParams = new URLSearchParams({
      media_type: 'REELS',
      video_url: ctx.videoUrl,
      caption: ctx.caption,
      access_token: ctx.accessToken,
      share_to_feed: 'true'
    });
    const createRes = await fetchWithTimeout(`${base}/${ctx.externalAccountId}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: createParams
    });
    const createJson = await safeJson(createRes);
    if (!createRes.ok || !createJson.id) {
      throw new Error(extractProviderError(createJson, 'Instagram container creation failed.'));
    }
    containerId = String(createJson.id);
  }

  await waitForInstagramContainer(base, containerId, ctx.accessToken);

  const publishParams = new URLSearchParams({
    creation_id: containerId,
    access_token: ctx.accessToken
  });
  const publishRes = await fetchWithTimeout(`${base}/${ctx.externalAccountId}/media_publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: publishParams
  });
  const publishJson = await safeJson(publishRes);
  if (!publishRes.ok || !publishJson.id) {
    throw new Error(extractProviderError(publishJson, 'Instagram publish failed.'));
  }
  return { providerPostId: String(publishJson.id), containerId, raw: publishJson };
}

async function waitForInstagramContainer(base: string, containerId: string, token: string): Promise<void> {
  // Reels encoding can take a while; poll up to ~90s, then let the worker retry.
  const maxPolls = 18;
  for (let i = 0; i < maxPolls; i++) {
    const res = await fetchWithTimeout(
      `${base}/${containerId}?fields=status_code,status&access_token=${encodeURIComponent(token)}`
    );
    const json = await safeJson(res);
    const status = String(json.status_code || '');
    if (status === 'FINISHED') return;
    if (status === 'ERROR' || status === 'EXPIRED') {
      throw new Error(`Instagram media processing ${status}: ${String(json.status || '')}`);
    }
    await sleep(5000);
  }
  throw new Error('RETRY:Instagram media still processing; will retry shortly.');
}

// ---------------------------------------------------------------------------
// Facebook Reels — hosted-file (file_url) upload to a Page.
// start -> (hosted upload) -> finish(PUBLISHED)
// ---------------------------------------------------------------------------
async function publishFacebookReel(ctx: PublishContext): Promise<PublishResult> {
  const graph = metaGraphVersion();
  const base = `https://graph.facebook.com/${graph}`;

  const startRes = await fetchWithTimeout(
    `${base}/${ctx.externalAccountId}/video_reels?upload_phase=start&access_token=${encodeURIComponent(ctx.accessToken)}`,
    { method: 'POST' }
  );
  const startJson = await safeJson(startRes);
  const videoId = startJson.video_id ? String(startJson.video_id) : '';
  if (!startRes.ok || !videoId) {
    throw new Error(extractProviderError(startJson, 'Facebook Reels start failed.'));
  }

  // Ask Meta to pull the hosted file (the signed Supabase URL).
  const uploadRes = await fetchWithTimeout(`https://rupload.facebook.com/video-upload/${graph}/${videoId}`, {
    method: 'POST',
    headers: {
      Authorization: `OAuth ${ctx.accessToken}`,
      file_url: ctx.videoUrl
    }
  });
  const uploadJson = await safeJson(uploadRes);
  if (!uploadRes.ok || uploadJson.success === false) {
    throw new Error(extractProviderError(uploadJson, 'Facebook Reels upload failed.'));
  }

  // Poll until the uploaded video finishes processing, then publish.
  await waitForFacebookReel(base, videoId, ctx.accessToken);

  const finishParams = new URLSearchParams({
    upload_phase: 'finish',
    video_id: videoId,
    video_state: 'PUBLISHED',
    description: ctx.caption,
    access_token: ctx.accessToken
  });
  const finishRes = await fetchWithTimeout(
    `${base}/${ctx.externalAccountId}/video_reels?${finishParams.toString()}`,
    { method: 'POST' }
  );
  const finishJson = await safeJson(finishRes);
  if (!finishRes.ok || finishJson.success === false) {
    throw new Error(extractProviderError(finishJson, 'Facebook Reels finish failed.'));
  }
  return { providerPostId: videoId, containerId: videoId, raw: finishJson };
}

async function waitForFacebookReel(base: string, videoId: string, token: string): Promise<void> {
  const maxPolls = 18;
  for (let i = 0; i < maxPolls; i++) {
    const res = await fetchWithTimeout(
      `${base}/${videoId}?fields=status&access_token=${encodeURIComponent(token)}`
    );
    const json = await safeJson(res);
    const status = (json.status as Record<string, unknown> | undefined) || {};
    const processing = String(status.processing_phase ? (status.processing_phase as Record<string, unknown>).status : status.video_status || '');
    const uploadPhase = status.uploading_phase ? String((status.uploading_phase as Record<string, unknown>).status) : '';
    if (processing === 'complete' || processing === 'ready') return;
    if (processing === 'error' || uploadPhase === 'error') {
      throw new Error('Facebook Reels processing error.');
    }
    await sleep(5000);
  }
  // Not fatal — finishing often still succeeds, but signal a retry to be safe.
  throw new Error('RETRY:Facebook Reels still processing; will retry shortly.');
}

// ---------------------------------------------------------------------------
// TikTok — Content Posting API, PULL_FROM_URL.
// ---------------------------------------------------------------------------
async function publishTikTok(ctx: PublishContext): Promise<PublishResult> {
  const privacyLevel = Deno.env.get('TIKTOK_PRIVACY_LEVEL') || 'SELF_ONLY';
  let publishId = ctx.resumeContainerId || null;

  if (!publishId) {
    const initRes = await fetchWithTimeout('https://open.tiktokapis.com/v2/post/publish/video/init/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8'
      },
      body: JSON.stringify({
        post_info: {
          title: ctx.caption.slice(0, 2200),
          privacy_level: privacyLevel,
          disable_comment: false,
          disable_duet: false,
          disable_stitch: false
        },
        source_info: {
          source: 'PULL_FROM_URL',
          video_url: ctx.videoUrl
        }
      })
    });
    const initJson = await safeJson(initRes);
    const data = (initJson.data as Record<string, unknown> | undefined) || {};
    publishId = data.publish_id ? String(data.publish_id) : '';
    if (!initRes.ok || !publishId) {
      throw new Error(extractTikTokError(initJson, 'TikTok publish init failed.'));
    }
  }

  // Poll status.
  const maxPolls = 18;
  for (let i = 0; i < maxPolls; i++) {
    const statusRes = await fetchWithTimeout('https://open.tiktokapis.com/v2/post/publish/status/fetch/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8'
      },
      body: JSON.stringify({ publish_id: publishId })
    });
    const statusJson = await safeJson(statusRes);
    const data = (statusJson.data as Record<string, unknown> | undefined) || {};
    const status = String(data.status || '');
    if (status === 'PUBLISH_COMPLETE') {
      const postId = Array.isArray(data.publicaly_available_post_id)
        ? String((data.publicaly_available_post_id as unknown[])[0])
        : publishId;
      return { providerPostId: postId, containerId: publishId, raw: statusJson };
    }
    if (status === 'FAILED') {
      throw new Error(extractTikTokError(statusJson, 'TikTok publishing failed.'));
    }
    await sleep(5000);
  }
  throw new Error('RETRY:TikTok still processing; will retry shortly.');
}

function extractTikTokError(json: Record<string, unknown>, fallback: string): string {
  const err = json.error as Record<string, unknown> | undefined;
  if (err && err.code && String(err.code) !== 'ok') {
    return String(err.message || err.code);
  }
  return fallback;
}

// ---------------------------------------------------------------------------
// YouTube — resumable upload (single PUT of the fetched bytes).
// ---------------------------------------------------------------------------
async function publishYouTube(ctx: PublishContext): Promise<PublishResult> {
  const metadata = {
    snippet: {
      title: (ctx.title || 'Pilot Post upload').slice(0, 100),
      description: ctx.caption.slice(0, 4900)
    },
    status: {
      privacyStatus: Deno.env.get('YOUTUBE_PRIVACY_STATUS') || 'private',
      selfDeclaredMadeForKids: false
    }
  };

  const initRes = await fetchWithTimeout(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': 'video/*'
      },
      body: JSON.stringify(metadata)
    }
  );
  if (!initRes.ok) {
    throw new Error(extractProviderError(await safeJson(initRes), 'YouTube upload init failed.'));
  }
  const uploadUrl = initRes.headers.get('location');
  if (!uploadUrl) throw new Error('YouTube did not return a resumable upload URL.');

  const videoRes = await fetchWithTimeout(ctx.videoUrl, {}, 120_000);
  if (!videoRes.ok || !videoRes.body) {
    throw new Error('Could not fetch the video asset for the YouTube upload.');
  }
  const bytes = new Uint8Array(await videoRes.arrayBuffer());

  const putRes = await fetchWithTimeout(
    uploadUrl,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'video/*', 'Content-Length': String(bytes.length) },
      body: bytes
    },
    180_000
  );
  const putJson = await safeJson(putRes);
  if (!putRes.ok || !putJson.id) {
    throw new Error(extractProviderError(putJson, 'YouTube upload failed.'));
  }
  return { providerPostId: String(putJson.id), raw: putJson };
}

// ---------------------------------------------------------------------------
// LinkedIn — member video share (Versioned Posts API).
// ---------------------------------------------------------------------------
async function publishLinkedIn(ctx: PublishContext): Promise<PublishResult> {
  const version = Deno.env.get('LINKEDIN_API_VERSION') || '202405';
  const author = `urn:li:person:${ctx.externalAccountId}`;
  const headers = {
    Authorization: `Bearer ${ctx.accessToken}`,
    'Content-Type': 'application/json',
    'LinkedIn-Version': version,
    'X-Restli-Protocol-Version': '2.0.0'
  };

  // 1. Initialize the upload.
  const initRes = await fetchWithTimeout('https://api.linkedin.com/rest/videos?action=initializeUpload', {
    method: 'POST',
    headers,
    body: JSON.stringify({ initializeUploadRequest: { owner: author } })
  });
  const initJson = await safeJson(initRes);
  const value = (initJson.value as Record<string, unknown> | undefined) || {};
  const videoUrn = value.video ? String(value.video) : '';
  const uploadInstructions = (value.uploadInstructions as Record<string, unknown>[] | undefined) || [];
  if (!initRes.ok || !videoUrn || !uploadInstructions.length) {
    throw new Error(extractProviderError(initJson, 'LinkedIn upload init failed.'));
  }

  // 2. Fetch the asset and PUT it to the single upload URL (short-form video).
  const videoRes = await fetchWithTimeout(ctx.videoUrl, {}, 120_000);
  if (!videoRes.ok) throw new Error('Could not fetch the video asset for the LinkedIn upload.');
  const bytes = new Uint8Array(await videoRes.arrayBuffer());
  const uploadUrl = String(uploadInstructions[0].uploadUrl);
  const putRes = await fetchWithTimeout(uploadUrl, { method: 'PUT', body: bytes }, 180_000);
  if (!putRes.ok) throw new Error(`LinkedIn video upload failed (${putRes.status}).`);
  const etag = putRes.headers.get('etag') || '';

  // 3. Finalize the upload.
  const finalizeRes = await fetchWithTimeout('https://api.linkedin.com/rest/videos?action=finalizeUpload', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      finalizeUploadRequest: {
        video: videoUrn,
        uploadToken: '',
        uploadedPartIds: etag ? [etag.replaceAll('"', '')] : []
      }
    })
  });
  if (!finalizeRes.ok) {
    throw new Error(extractProviderError(await safeJson(finalizeRes), 'LinkedIn finalize failed.'));
  }

  // 4. Create the post that references the uploaded video.
  const postRes = await fetchWithTimeout('https://api.linkedin.com/rest/posts', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      author,
      commentary: ctx.caption.slice(0, 3000),
      visibility: 'PUBLIC',
      distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
      content: { media: { title: (ctx.title || 'Video').slice(0, 100), id: videoUrn } },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false
    })
  });
  if (!postRes.ok) {
    throw new Error(extractProviderError(await safeJson(postRes), 'LinkedIn post creation failed.'));
  }
  const postId = postRes.headers.get('x-restli-id') || (await safeText(postRes));
  return { providerPostId: postId || videoUrn, raw: { videoUrn, postId } };
}
