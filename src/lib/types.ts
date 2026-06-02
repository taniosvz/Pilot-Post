export type Platform = 'youtube' | 'tiktok' | 'instagram' | 'facebook' | 'linkedin';

export type PostStatus = 'draft' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'cancelled';

export interface PlatformAccount {
  id: string;
  workspace_id?: string;
  platform: Platform;
  account_label: string;
  external_account_id?: string | null;
  provider_user_id?: string | null;
  provider_username?: string | null;
  status: 'connected' | 'needs_review' | 'disconnected';
  scopes?: string[] | null;
  connected_at?: string | null;
  token_expires_at?: string | null;
  last_error?: string | null;
}

export interface VideoAsset {
  id: string;
  workspace_id?: string;
  title: string;
  storage_path?: string | null;
  status: 'uploaded' | 'processing' | 'ready' | 'failed';
  created_at: string;
}

export interface ScheduledPost {
  id: string;
  workspace_id?: string;
  video_id?: string | null;
  title: string;
  caption: string;
  hashtags: string[];
  platforms: Platform[];
  scheduled_at: string;
  status: PostStatus;
  preview_payload?: Record<string, unknown> | null;
  created_at: string;
}

export interface Workspace {
  id: string;
  name: string;
  timezone: string;
}
