import { FormEvent, useEffect, useMemo, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  AlertTriangle,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  Clock,
  Database,
  Eye,
  Film,
  KeyRound,
  LayoutDashboard,
  Link2,
  Loader2,
  LogOut,
  Plus,
  Radio,
  RefreshCw,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Upload,
  Users
} from 'lucide-react';
import { hasSupabaseConfig, supabase } from './lib/supabase';
import type { Platform, PlatformAccount, ScheduledPost, VideoAsset, Workspace } from './lib/types';

const platformMeta: Record<Platform, { label: string; short: string; accent: string }> = {
  youtube: { label: 'YouTube Shorts', short: 'YT', accent: '#d92d20' },
  tiktok: { label: 'TikTok', short: 'TT', accent: '#111214' },
  instagram: { label: 'Instagram Reels', short: 'IG', accent: '#c23b77' },
  facebook: { label: 'Facebook Reels', short: 'FB', accent: '#145cff' },
  linkedin: { label: 'LinkedIn Video', short: 'IN', accent: '#0a66c2' }
};

const navItems = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'compose', label: 'Composer', icon: Sparkles },
  { id: 'queue', label: 'Queue', icon: Calendar },
  { id: 'accounts', label: 'Accounts', icon: Radio },
  { id: 'controls', label: 'Controls', icon: ShieldCheck }
] as const;

type PanelId = (typeof navItems)[number]['id'];

interface ComposerState {
  title: string;
  tone: string;
  platforms: Platform[];
  scheduledAt: string;
  caption: string;
  hashtags: string;
}

interface AiCaptionResponse {
  caption: string;
  hashtags: string[];
  options?: Array<{
    caption: string;
    hashtags: string[];
    platform_notes?: Record<string, string>;
  }>;
  model?: string;
  saved?: boolean;
  save_error?: string | null;
}

interface OAuthStartResponse {
  authorization_url?: string;
  setup_required?: boolean;
  missing_env?: string[];
  error?: string;
}

const initialComposer: ComposerState = {
  title: 'Summer launch teaser',
  tone: 'confident',
  platforms: ['youtube', 'tiktok', 'instagram'],
  scheduledAt: nextDatetimeLocal(2),
  caption:
    'New launch window is ready. Pilot Post keeps the caption, cover, schedule, and platform checks in one approval flow.',
  hashtags: '#PilotPost #VideoMarketing #ContentOps'
};

const demoWorkspace: Workspace = {
  id: 'demo-workspace',
  name: 'Pilot Post Studio',
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
};

const demoAccounts: PlatformAccount[] = [
  {
    id: 'account-youtube',
    platform: 'youtube',
    account_label: 'Pilot Post Channel',
    provider_username: 'Pilot Post Channel',
    scopes: ['youtube.upload'],
    connected_at: new Date(Date.now() - 1000 * 60 * 60 * 36).toISOString(),
    token_expires_at: new Date(Date.now() + 1000 * 60 * 45).toISOString(),
    status: 'connected'
  },
  {
    id: 'account-instagram',
    platform: 'instagram',
    account_label: 'Client Reels Account',
    provider_username: '@clientreels',
    scopes: ['instagram_basic', 'instagram_content_publish'],
    connected_at: new Date(Date.now() - 1000 * 60 * 60 * 18).toISOString(),
    status: 'connected'
  },
  {
    id: 'account-tiktok',
    platform: 'tiktok',
    account_label: 'Creator Lab',
    provider_username: 'Creator Lab',
    scopes: ['user.info.basic', 'video.upload'],
    last_error: 'Publishing scope needs provider review.',
    status: 'needs_review'
  }
];

const demoPosts: ScheduledPost[] = [
  {
    id: 'post-1',
    title: 'Creator workflow walkthrough',
    caption: 'A cleaner handoff from upload to scheduled release, with AI copy variants checked before publishing.',
    hashtags: ['#PilotPost', '#CreatorTools', '#Automation'],
    platforms: ['youtube', 'instagram', 'linkedin'],
    scheduled_at: new Date(Date.now() + 1000 * 60 * 60 * 7).toISOString(),
    status: 'scheduled',
    created_at: new Date().toISOString()
  },
  {
    id: 'post-2',
    title: 'Client campaign recap',
    caption: 'One asset, three platform-ready posts, and a visible publishing trail for every client account.',
    hashtags: ['#VideoOps', '#Scheduling', '#ContentMarketing'],
    platforms: ['facebook', 'instagram'],
    scheduled_at: new Date(Date.now() + 1000 * 60 * 60 * 30).toISOString(),
    status: 'draft',
    created_at: new Date().toISOString()
  },
  {
    id: 'post-3',
    title: 'Launch cover reveal',
    caption: 'Preview the final post before it goes live so mistakes are caught early.',
    hashtags: ['#Launch', '#SocialMedia', '#Preview'],
    platforms: ['tiktok', 'youtube'],
    scheduled_at: new Date(Date.now() - 1000 * 60 * 60 * 9).toISOString(),
    status: 'published',
    created_at: new Date(Date.now() - 1000 * 60 * 60 * 20).toISOString()
  }
];

const demoVideos: VideoAsset[] = [
  {
    id: 'video-1',
    title: 'Creator workflow walkthrough',
    status: 'ready',
    created_at: new Date().toISOString()
  },
  {
    id: 'video-2',
    title: 'Client campaign recap',
    status: 'uploaded',
    created_at: new Date(Date.now() - 1000 * 60 * 60 * 18).toISOString()
  }
];

function nextDatetimeLocal(hoursFromNow: number) {
  const date = new Date(Date.now() + hoursFromNow * 60 * 60 * 1000);
  date.setMinutes(Math.ceil(date.getMinutes() / 15) * 15, 0, 0);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function sanitizeFileName(name: string) {
  return name.replace(/[^a-zA-Z0-9._-]/g, '-').replace(/-+/g, '-').toLowerCase();
}

function statusTone(status: ScheduledPost['status'] | PlatformAccount['status'] | VideoAsset['status']) {
  if (status === 'published' || status === 'connected' || status === 'ready') return 'good';
  if (status === 'failed' || status === 'disconnected') return 'bad';
  if (status === 'needs_review' || status === 'processing') return 'warn';
  return 'neutral';
}

function generateCaptionDraft(state: ComposerState) {
  const platformList = state.platforms.map((platform) => platformMeta[platform].label).join(', ');
  const title = state.title.trim() || 'this video';
  const toneLead =
    state.tone === 'direct'
      ? 'Here is the clear version:'
      : state.tone === 'warm'
        ? 'A warm launch note:'
        : state.tone === 'urgent'
          ? 'Ready for the next posting window:'
          : 'Built for a cleaner publishing flow:';

  return `${toneLead} ${title} is prepared for ${platformList}. Upload once, review the caption and cover, then keep every scheduled release visible before it goes live.`;
}

function parseHashtags(value: string) {
  return value
    .split(/[\s,]+/)
    .map((tag) => tag.trim())
    .filter(Boolean)
    .map((tag) => (tag.startsWith('#') ? tag : `#${tag}`));
}

function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [demoMode, setDemoMode] = useState(false);
  const [authMode, setAuthMode] = useState<'sign-in' | 'sign-up'>('sign-in');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authName, setAuthName] = useState('');
  const [authStatus, setAuthStatus] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [activePanel, setActivePanel] = useState<PanelId>('overview');
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [posts, setPosts] = useState<ScheduledPost[]>(demoPosts);
  const [accounts, setAccounts] = useState<PlatformAccount[]>(demoAccounts);
  const [videos, setVideos] = useState<VideoAsset[]>(demoVideos);
  const [composer, setComposer] = useState<ComposerState>(initialComposer);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [accountDraft, setAccountDraft] = useState({ platform: 'instagram' as Platform, label: '' });
  const [isLoadingData, setIsLoadingData] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isGeneratingCaption, setIsGeneratingCaption] = useState(false);
  const [connectingPlatform, setConnectingPlatform] = useState<Platform | null>(null);
  const [publishingPostId, setPublishingPostId] = useState<string | null>(null);
  const [appMessage, setAppMessage] = useState<string | null>(null);
  const [appMessageTone, setAppMessageTone] = useState<'success' | 'error'>('success');
  const [schemaIssue, setSchemaIssue] = useState<string | null>(null);

  useEffect(() => {
    if (!hasSupabaseConfig) {
      setSchemaIssue('Supabase environment values are missing. Demo mode is available.');
      return;
    }

    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const {
      data: { subscription }
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
      if (nextSession) setDemoMode(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const connectionStatus = params.get('connection_status');
    if (!connectionStatus) return;

    const platform = params.get('platform');
    const message = params.get('message');
    setActivePanel('accounts');
    setAppMessageTone(connectionStatus === 'success' ? 'success' : 'error');
    setAppMessage(message || (connectionStatus === 'success' ? 'Social account connected.' : 'Social connection failed.'));

    params.delete('connection_status');
    params.delete('platform');
    params.delete('message');
    const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', nextUrl);

    if (connectionStatus === 'success' && platform) {
      setConnectingPlatform(null);
    }
  }, []);

  useEffect(() => {
    if (demoMode) {
      setWorkspace(demoWorkspace);
      setPosts(demoPosts);
      setAccounts(demoAccounts);
      setVideos(demoVideos);
      setSchemaIssue(null);
      return;
    }

    if (session) {
      void loadWorkspaceData(session);
    }
  }, [demoMode, session]);

  const stats = useMemo(() => {
    const scheduled = posts.filter((post) => post.status === 'scheduled').length;
    const drafts = posts.filter((post) => post.status === 'draft').length;
    const published = posts.filter((post) => post.status === 'published').length;
    const activePlatforms = new Set(accounts.filter((account) => account.status === 'connected').map((account) => account.platform));
    return { scheduled, drafts, published, activePlatforms: activePlatforms.size };
  }, [accounts, posts]);

  const upcomingPost = useMemo(
    () =>
      posts
        .filter((post) => new Date(post.scheduled_at).getTime() > Date.now())
        .sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime())[0],
    [posts]
  );

  async function loadWorkspaceData(currentSession: Session) {
    setIsLoadingData(true);
    setSchemaIssue(null);

    try {
      let { data: workspaceRows, error: workspaceError } = await supabase
        .from('workspaces')
        .select('id, name, timezone')
        .order('created_at', { ascending: true })
        .limit(1);

      if (workspaceError) throw workspaceError;

      if (!workspaceRows?.length) {
        const { data: createdWorkspace, error: createWorkspaceError } = await supabase
          .from('workspaces')
          .insert({
            owner_id: currentSession.user.id,
            name: 'Pilot Post Workspace',
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
          })
          .select('id, name, timezone')
          .single();

        if (createWorkspaceError) throw createWorkspaceError;

        await supabase.from('workspace_members').insert({
          workspace_id: createdWorkspace.id,
          user_id: currentSession.user.id,
          role: 'owner'
        });

        workspaceRows = [createdWorkspace];
      }

      const currentWorkspace = workspaceRows[0] as Workspace;
      setWorkspace(currentWorkspace);

      const [accountResult, postResult, videoResult] = await Promise.all([
        supabase
          .from('platform_accounts')
          .select(
            'id, workspace_id, platform, account_label, external_account_id, provider_user_id, provider_username, status, scopes, connected_at, token_expires_at, last_error'
          )
          .eq('workspace_id', currentWorkspace.id)
          .order('created_at', { ascending: true }),
        supabase
          .from('scheduled_posts')
          .select('id, workspace_id, video_id, title, caption, hashtags, platforms, scheduled_at, status, preview_payload, created_at')
          .eq('workspace_id', currentWorkspace.id)
          .order('scheduled_at', { ascending: true }),
        supabase
          .from('videos')
          .select('id, workspace_id, title, storage_path, status, created_at')
          .eq('workspace_id', currentWorkspace.id)
          .order('created_at', { ascending: false })
      ]);

      if (accountResult.error) throw accountResult.error;
      if (postResult.error) throw postResult.error;
      if (videoResult.error) throw videoResult.error;

      setAccounts((accountResult.data || []) as PlatformAccount[]);
      setPosts((postResult.data || []) as ScheduledPost[]);
      setVideos((videoResult.data || []) as VideoAsset[]);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to load Supabase workspace data.';
      setSchemaIssue(message);
      setWorkspace(demoWorkspace);
      setPosts(demoPosts);
      setAccounts(demoAccounts);
      setVideos(demoVideos);
    } finally {
      setIsLoadingData(false);
    }
  }

  async function handleAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAuthBusy(true);
    setAuthStatus(null);

    try {
      if (authMode === 'sign-in') {
        const { error } = await supabase.auth.signInWithPassword({
          email: authEmail,
          password: authPassword
        });
        if (error) throw error;
      } else {
        const { error } = await supabase.auth.signUp({
          email: authEmail,
          password: authPassword,
          options: {
            data: { full_name: authName }
          }
        });
        if (error) throw error;
        setAuthStatus('Account created. Confirm the email if your Supabase auth settings require it.');
      }
    } catch (error) {
      setAuthStatus(error instanceof Error ? error.message : 'Authentication failed.');
    } finally {
      setAuthBusy(false);
    }
  }

  function updateComposer(partial: Partial<ComposerState>) {
    setComposer((current) => ({ ...current, ...partial }));
  }

  function togglePlatform(platform: Platform) {
    setComposer((current) => {
      const exists = current.platforms.includes(platform);
      return {
        ...current,
        platforms: exists ? current.platforms.filter((item) => item !== platform) : [...current.platforms, platform]
      };
    });
  }

  async function handleGenerateCaption() {
    if (!composer.title.trim()) {
      setAppMessage('Add a post title before generating a caption.');
      setAppMessageTone('error');
      return;
    }

    if (!composer.platforms.length) {
      setAppMessage('Select at least one platform before generating a caption.');
      setAppMessageTone('error');
      return;
    }

    if (!workspace || !session || demoMode || schemaIssue) {
      updateComposer({ caption: generateCaptionDraft(composer) });
      setAppMessageTone('success');
      setAppMessage('Demo caption generated locally.');
      return;
    }

    setIsGeneratingCaption(true);
    setAppMessage(null);

    try {
      const { data, error } = await supabase.functions.invoke<AiCaptionResponse>('generate-caption', {
        body: {
          workspace_id: workspace.id,
          video_id: null,
          title: composer.title,
          tone: composer.tone,
          platforms: composer.platforms,
          current_caption: composer.caption
        }
      });

      if (error) throw error;
      if (!data?.caption) throw new Error('AI did not return a caption.');

      updateComposer({
        caption: data.caption,
        hashtags: data.hashtags?.length ? data.hashtags.join(' ') : composer.hashtags
      });

      setAppMessageTone(data.saved === false ? 'error' : 'success');
      setAppMessage(data.saved === false ? `AI caption generated, but history was not saved: ${data.save_error}` : 'AI caption generated and saved.');
    } catch (error) {
      setAppMessageTone('error');
      setAppMessage(error instanceof Error ? error.message : 'Unable to generate AI caption.');
    } finally {
      setIsGeneratingCaption(false);
    }
  }

  async function handleCreatePost() {
    if (!workspace) {
      setAppMessage('Workspace is not ready yet.');
      setAppMessageTone('error');
      return;
    }

    if (!composer.title.trim() || !composer.caption.trim() || !composer.platforms.length || !composer.scheduledAt) {
      setAppMessage('Add a title, caption, schedule time, and at least one platform.');
      setAppMessageTone('error');
      return;
    }

    setIsSaving(true);
    setAppMessage(null);

    const hashtags = parseHashtags(composer.hashtags);
    const scheduledAtIso = new Date(composer.scheduledAt).toISOString();
    const selectedAccounts = composer.platforms.map((platform) => ({
      platform,
      account: accounts.find((account) => account.platform === platform && account.status === 'connected')
    }));

    try {
      if (!session || demoMode || schemaIssue) {
        const nextPost: ScheduledPost = {
          id: crypto.randomUUID(),
          workspace_id: workspace.id,
          title: composer.title,
          caption: composer.caption,
          hashtags,
          platforms: composer.platforms,
          scheduled_at: scheduledAtIso,
          status: 'scheduled',
          created_at: new Date().toISOString(),
          preview_payload: { demo: true }
        };
        setPosts((current) => [nextPost, ...current]);
        setVideos((current) =>
          selectedFile
            ? [
                {
                  id: crypto.randomUUID(),
                  workspace_id: workspace.id,
                  title: composer.title,
                  status: 'ready',
                  created_at: new Date().toISOString()
                },
                ...current
              ]
            : current
        );
        setAppMessageTone('success');
        setAppMessage('Demo schedule created locally.');
        return;
      }

      const missingAccountPlatforms = selectedAccounts.filter((item) => !item.account).map((item) => platformMeta[item.platform].label);
      if (missingAccountPlatforms.length) {
        setAppMessageTone('error');
        setAppMessage(`Connect an account for ${missingAccountPlatforms.join(', ')} before scheduling this post.`);
        return;
      }

      let videoId: string | null = null;
      let storagePath: string | null = null;

      if (selectedFile) {
        storagePath = `${session.user.id}/${Date.now()}-${sanitizeFileName(selectedFile.name)}`;
        const { error: uploadError } = await supabase.storage.from('videos').upload(storagePath, selectedFile, {
          cacheControl: '3600',
          upsert: false
        });
        if (uploadError) throw uploadError;
      }

      const { data: videoData, error: videoError } = await supabase
        .from('videos')
        .insert({
          workspace_id: workspace.id,
          title: composer.title,
          storage_path: storagePath,
          file_size_bytes: selectedFile?.size || null,
          status: selectedFile ? 'ready' : 'uploaded'
        })
        .select('id, workspace_id, title, storage_path, status, created_at')
        .single();

      if (videoError) throw videoError;
      videoId = videoData.id;
      setVideos((current) => [videoData as VideoAsset, ...current]);

      await supabase.from('caption_generations').insert({
        workspace_id: workspace.id,
        video_id: videoId,
        tone: composer.tone,
        prompt: composer.title,
        caption_options: [{ caption: composer.caption, source: 'client-draft' }],
        hashtags,
        selected_caption: composer.caption
      });

      const { data: postData, error: postError } = await supabase
        .from('scheduled_posts')
        .insert({
          workspace_id: workspace.id,
          video_id: videoId,
          title: composer.title,
          caption: composer.caption,
          hashtags,
          platforms: composer.platforms,
          scheduled_at: scheduledAtIso,
          status: 'scheduled',
          preview_payload: {
            sourceFile: selectedFile?.name || null,
            selectedPlatforms: composer.platforms,
            selectedAccounts: selectedAccounts.map((item) => ({
              platform: item.platform,
              platform_account_id: item.account!.id,
              account_label: item.account!.account_label
            }))
          }
        })
        .select('id, workspace_id, video_id, title, caption, hashtags, platforms, scheduled_at, status, preview_payload, created_at')
        .single();

      if (postError) throw postError;

      const targetRows = selectedAccounts.map((item) => ({
        workspace_id: workspace.id,
        scheduled_post_id: postData.id,
        platform_account_id: item.account!.id,
        platform: item.platform,
        status: 'scheduled',
        publish_payload: {
          title: composer.title,
          caption: composer.caption,
          hashtags,
          storage_path: storagePath
        }
      }));

      const { error: targetError } = await supabase.from('scheduled_post_targets').insert(targetRows);
      if (targetError) throw targetError;

      setPosts((current) => [postData as ScheduledPost, ...current]);
      setAppMessageTone('success');
      setAppMessage('Post scheduled in Supabase.');
    } catch (error) {
      setAppMessageTone('error');
      setAppMessage(error instanceof Error ? error.message : 'Unable to create scheduled post.');
    } finally {
      setIsSaving(false);
    }
  }

  async function handleConnectAccount() {
    if (!workspace) {
      setAppMessage('Workspace is not ready yet.');
      setAppMessageTone('error');
      return;
    }

    const platform = accountDraft.platform;
    const accountLabel = accountDraft.label.trim() || platformMeta[platform].label;
    setConnectingPlatform(platform);
    setAppMessage(null);

    const nextAccount: PlatformAccount = {
      id: crypto.randomUUID(),
      workspace_id: workspace.id,
      platform,
      account_label: accountLabel,
      scopes: [],
      status: 'needs_review'
    };

    if (!session || demoMode || schemaIssue) {
      setAccounts((current) => [...current, nextAccount]);
      setAccountDraft({ platform: 'instagram', label: '' });
      setConnectingPlatform(null);
      setAppMessageTone('success');
      setAppMessage('Demo connection request created locally.');
      return;
    }

    try {
      const { data, error } = await supabase.functions.invoke<OAuthStartResponse>('social-oauth-start', {
        body: {
          workspace_id: workspace.id,
          platform,
          account_label: accountLabel,
          redirect_to: window.location.origin + window.location.pathname
        }
      });

      if (error) throw error;
      if (data?.setup_required) {
        throw new Error(data.error || `${platformMeta[platform].label} connections are not enabled yet for this Pilot Post workspace.`);
      }
      if (!data?.authorization_url) {
        throw new Error(data?.error || 'OAuth provider did not return an authorization URL.');
      }

      window.location.assign(data.authorization_url);
    } catch (error) {
      setConnectingPlatform(null);
      const message = error instanceof Error ? error.message : 'Unable to start social account connection.';
      setAppMessageTone('error');
      setAppMessage(
        message.toLowerCase().includes('failed to send')
          ? 'Social OAuth Edge Functions are not deployed yet. Deploy social-oauth-start and social-oauth-callback, then try Connect again.'
          : message
      );
    }
  }

  async function handleDisconnectAccount(account: PlatformAccount) {
    if (!session || demoMode || schemaIssue) {
      setAccounts((current) =>
        current.map((item) => (item.id === account.id ? { ...item, status: 'disconnected' } : item))
      );
      setAppMessageTone('success');
      setAppMessage('Demo account disconnected locally.');
      return;
    }

    setConnectingPlatform(account.platform);
    setAppMessage(null);
    try {
      const { data, error } = await supabase.functions.invoke<{ ok?: boolean; error?: string }>('social-disconnect', {
        body: { platform_account_id: account.id }
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      setAccounts((current) =>
        current.map((item) =>
          item.id === account.id ? { ...item, status: 'disconnected', connected_at: null, token_expires_at: null } : item
        )
      );
      setAppMessageTone('success');
      setAppMessage(`${account.account_label} disconnected.`);
    } catch (error) {
      setAppMessageTone('error');
      setAppMessage(error instanceof Error ? error.message : 'Unable to disconnect account.');
    } finally {
      setConnectingPlatform(null);
    }
  }

  async function handlePublishNow(post: ScheduledPost) {
    if (!session || demoMode || schemaIssue) {
      setPosts((current) => current.map((item) => (item.id === post.id ? { ...item, status: 'published' } : item)));
      setAppMessageTone('success');
      setAppMessage('Demo post marked as published locally.');
      return;
    }

    setPublishingPostId(post.id);
    setAppMessage(null);
    try {
      const { data, error } = await supabase.functions.invoke<{
        processed?: number;
        succeeded?: number;
        failed?: number;
        retrying?: number;
        error?: string;
      }>('publish-scheduled-posts', {
        body: { scheduled_post_id: post.id }
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);

      const processed = data?.processed || 0;
      if (!processed) {
        setAppMessageTone('error');
        setAppMessage('Nothing to publish for this post. Make sure a video is attached and an account is connected.');
      } else {
        setAppMessageTone((data?.failed || 0) > 0 ? 'error' : 'success');
        setAppMessage(
          `Publish run: ${data?.succeeded || 0} sent, ${data?.failed || 0} failed, ${data?.retrying || 0} retrying.`
        );
      }
      if (session) void loadWorkspaceData(session);
    } catch (error) {
      setAppMessageTone('error');
      setAppMessage(error instanceof Error ? error.message : 'Unable to start publishing.');
    } finally {
      setPublishingPostId(null);
    }
  }

  if (!session && !demoMode) {
    return (
      <AuthScreen
        authMode={authMode}
        authEmail={authEmail}
        authPassword={authPassword}
        authName={authName}
        authBusy={authBusy}
        authStatus={authStatus}
        onAuthModeChange={setAuthMode}
        onEmailChange={setAuthEmail}
        onPasswordChange={setAuthPassword}
        onNameChange={setAuthName}
        onSubmit={handleAuth}
        onDemo={() => setDemoMode(true)}
      />
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="Primary navigation">
        <div className="brand-lockup">
          <div className="brand-sigil" aria-hidden="true">
            <Film size={22} />
          </div>
          <div>
            <strong>Pilot Post</strong>
            <span>Publishing console</span>
          </div>
        </div>

        <nav className="nav-stack">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                className={activePanel === item.id ? 'nav-item is-active' : 'nav-item'}
                key={item.id}
                type="button"
                onClick={() => setActivePanel(item.id)}
              >
                <Icon size={18} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="sync-state">
            {isLoadingData ? <Loader2 className="spin" size={18} /> : <Database size={18} />}
            <span>{demoMode || schemaIssue ? 'Demo data' : 'Supabase live'}</span>
          </div>
          <button
            className="text-button"
            type="button"
            onClick={() => {
              if (demoMode) {
                setDemoMode(false);
              } else {
                void supabase.auth.signOut();
              }
            }}
          >
            <LogOut size={17} />
            <span>{demoMode ? 'Exit demo' : 'Sign out'}</span>
          </button>
        </div>
      </aside>

      <main className="workspace">
        <header className="workspace-header">
          <div>
            <span className="eyebrow">AI-based multi-platform video posting system</span>
            <h1>{workspace?.name || 'Pilot Post Workspace'}</h1>
          </div>
          <div className="header-actions">
            <button className="ghost-button" type="button" onClick={() => setActivePanel('accounts')}>
              <Users size={18} />
              <span>{accounts.length} accounts</span>
            </button>
            <button className="primary-button" type="button" onClick={() => setActivePanel('compose')}>
              <Plus size={18} />
              <span>New post</span>
            </button>
          </div>
        </header>

        {(schemaIssue || appMessage) && (
          <div className={schemaIssue || appMessageTone === 'error' ? 'notice notice-warning' : 'notice'} role="status">
            {schemaIssue || appMessageTone === 'error' ? <AlertTriangle size={18} /> : <CheckCircle2 size={18} />}
            <span>{schemaIssue || appMessage}</span>
          </div>
        )}

        {activePanel === 'overview' && (
          <OverviewPanel
            stats={stats}
            posts={posts}
            videos={videos}
            upcomingPost={upcomingPost}
            setActivePanel={setActivePanel}
          />
        )}

        {activePanel === 'compose' && (
          <ComposerPanel
            composer={composer}
            selectedFile={selectedFile}
            accounts={accounts}
            isSaving={isSaving}
            isGeneratingCaption={isGeneratingCaption}
            onFileChange={setSelectedFile}
            onComposerChange={updateComposer}
            onTogglePlatform={togglePlatform}
            onGenerateCaption={handleGenerateCaption}
            onCreatePost={handleCreatePost}
          />
        )}

        {activePanel === 'queue' && (
          <QueuePanel posts={posts} publishingPostId={publishingPostId} onPublishNow={handlePublishNow} />
        )}

        {activePanel === 'accounts' && (
          <AccountsPanel
            accounts={accounts}
            accountDraft={accountDraft}
            connectingPlatform={connectingPlatform}
            onDraftChange={setAccountDraft}
            onConnectAccount={handleConnectAccount}
            onDisconnectAccount={handleDisconnectAccount}
            onRefresh={() => (session ? loadWorkspaceData(session) : undefined)}
          />
        )}

        {activePanel === 'controls' && <ControlsPanel workspace={workspace} session={session} demoMode={demoMode} />}
      </main>
    </div>
  );
}

interface AuthScreenProps {
  authMode: 'sign-in' | 'sign-up';
  authEmail: string;
  authPassword: string;
  authName: string;
  authBusy: boolean;
  authStatus: string | null;
  onAuthModeChange: (mode: 'sign-in' | 'sign-up') => void;
  onEmailChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onNameChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onDemo: () => void;
}

function AuthScreen(props: AuthScreenProps) {
  return (
    <main className="auth-page">
      <section className="auth-visual" aria-label="Pilot Post product preview">
        <img src="/pilot-flow.png" alt="" aria-hidden="true" />
        <div className="auth-copy">
          <span className="eyebrow">Pilot Post</span>
          <h1>AI-assisted video publishing control room.</h1>
          <p>
            Upload video assets, draft captions, connect client channels, preview every post, and keep the schedule visible.
          </p>
          <div className="proof-row" aria-label="Core capabilities">
            <span>Upload</span>
            <span>Caption</span>
            <span>Schedule</span>
            <span>Preview</span>
          </div>
        </div>
      </section>

      <section className="auth-panel" aria-label="Authentication">
        <div>
          <span className="eyebrow">Secure workspace</span>
          <h2>{props.authMode === 'sign-in' ? 'Sign in to Pilot Post' : 'Create your Pilot Post account'}</h2>
        </div>

        <form className="auth-form" onSubmit={props.onSubmit}>
          {props.authMode === 'sign-up' && (
            <label>
              <span>Full name</span>
              <input value={props.authName} onChange={(event) => props.onNameChange(event.target.value)} autoComplete="name" />
            </label>
          )}

          <label>
            <span>Email</span>
            <input
              required
              type="email"
              value={props.authEmail}
              onChange={(event) => props.onEmailChange(event.target.value)}
              autoComplete="email"
            />
          </label>

          <label>
            <span>Password</span>
            <input
              required
              minLength={6}
              type="password"
              value={props.authPassword}
              onChange={(event) => props.onPasswordChange(event.target.value)}
              autoComplete={props.authMode === 'sign-in' ? 'current-password' : 'new-password'}
            />
          </label>

          {props.authStatus && (
            <div className="form-message" role="status">
              {props.authStatus}
            </div>
          )}

          <button className="primary-button full-width" type="submit" disabled={props.authBusy}>
            {props.authBusy ? <Loader2 className="spin" size={18} /> : <Send size={18} />}
            <span>{props.authMode === 'sign-in' ? 'Sign in' : 'Create account'}</span>
          </button>
        </form>

        <div className="auth-switcher">
          <button
            className="text-button"
            type="button"
            onClick={() => props.onAuthModeChange(props.authMode === 'sign-in' ? 'sign-up' : 'sign-in')}
          >
            {props.authMode === 'sign-in' ? 'Create account' : 'Use existing account'}
          </button>
          <button className="ghost-button" type="button" onClick={props.onDemo}>
            <Eye size={17} />
            <span>View demo</span>
          </button>
        </div>
      </section>
    </main>
  );
}

interface OverviewPanelProps {
  stats: { scheduled: number; drafts: number; published: number; activePlatforms: number };
  posts: ScheduledPost[];
  videos: VideoAsset[];
  upcomingPost?: ScheduledPost;
  setActivePanel: (panel: PanelId) => void;
}

function OverviewPanel({ stats, posts, videos, upcomingPost, setActivePanel }: OverviewPanelProps) {
  const latestPosts = posts.slice(0, 4);

  return (
    <section className="panel-grid overview-grid">
      <div className="command-panel hero-panel">
        <img className="panel-ribbon" src="/pilot-flow.png" alt="" aria-hidden="true" />
        <div className="hero-text">
          <span className="eyebrow">Today in queue</span>
          <h2>Keep every client video moving from upload to scheduled release.</h2>
          <p>
            The workspace mirrors the deck requirements: a dashboard, video storage, AI caption drafting, scheduling, preview,
            automation status, and social platform connections.
          </p>
          <div className="hero-actions">
            <button className="primary-button" type="button" onClick={() => setActivePanel('compose')}>
              <Sparkles size={18} />
              <span>Open composer</span>
            </button>
            <button className="ghost-button" type="button" onClick={() => setActivePanel('queue')}>
              <Calendar size={18} />
              <span>Review queue</span>
            </button>
          </div>
        </div>
      </div>

      <div className="metrics-strip">
        <Metric label="Scheduled" value={stats.scheduled} icon={<Clock size={20} />} />
        <Metric label="Drafts" value={stats.drafts} icon={<Film size={20} />} />
        <Metric label="Published" value={stats.published} icon={<CheckCircle2 size={20} />} />
        <Metric label="Live accounts" value={stats.activePlatforms} icon={<Radio size={20} />} />
      </div>

      <div className="command-panel">
        <div className="section-heading">
          <div>
            <span className="eyebrow">Next scheduled post</span>
            <h2>{upcomingPost ? upcomingPost.title : 'No upcoming post'}</h2>
          </div>
          <Calendar size={22} />
        </div>
        {upcomingPost ? (
          <PostPreview post={upcomingPost} />
        ) : (
          <div className="empty-state">
            <p>Use the composer to add the first scheduled post.</p>
            <button className="primary-button" type="button" onClick={() => setActivePanel('compose')}>
              <Plus size={18} />
              <span>Create post</span>
            </button>
          </div>
        )}
      </div>

      <div className="command-panel">
        <div className="section-heading">
          <div>
            <span className="eyebrow">Recent queue</span>
            <h2>Publishing trail</h2>
          </div>
          <ArrowUpRight size={22} />
        </div>
        <div className="compact-list">
          {latestPosts.map((post) => (
            <QueueRow key={post.id} post={post} compact />
          ))}
        </div>
      </div>

      <div className="command-panel">
        <div className="section-heading">
          <div>
            <span className="eyebrow">Assets</span>
            <h2>Video library</h2>
          </div>
          <Upload size={22} />
        </div>
        <div className="asset-stack">
          {videos.slice(0, 4).map((video) => (
            <div className="asset-row" key={video.id}>
              <Film size={18} />
              <span>{video.title}</span>
              <StatusPill status={video.status} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function Metric({ label, value, icon }: { label: string; value: number; icon: JSX.Element }) {
  return (
    <div className="metric">
      <div className="metric-icon">{icon}</div>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

interface ComposerPanelProps {
  composer: ComposerState;
  selectedFile: File | null;
  accounts: PlatformAccount[];
  isSaving: boolean;
  isGeneratingCaption: boolean;
  onFileChange: (file: File | null) => void;
  onComposerChange: (partial: Partial<ComposerState>) => void;
  onTogglePlatform: (platform: Platform) => void;
  onGenerateCaption: () => Promise<void>;
  onCreatePost: () => void;
}

function ComposerPanel({
  composer,
  selectedFile,
  accounts,
  isSaving,
  isGeneratingCaption,
  onFileChange,
  onComposerChange,
  onTogglePlatform,
  onGenerateCaption,
  onCreatePost
}: ComposerPanelProps) {
  const connectedAccountByPlatform = new Map(
    accounts.filter((account) => account.status === 'connected').map((account) => [account.platform, account])
  );
  const previewPost: ScheduledPost = {
    id: 'preview',
    title: composer.title || 'Untitled post',
    caption: composer.caption || 'Generated caption preview appears here.',
    hashtags: parseHashtags(composer.hashtags),
    platforms: composer.platforms,
    scheduled_at: composer.scheduledAt ? new Date(composer.scheduledAt).toISOString() : new Date().toISOString(),
    status: 'scheduled',
    created_at: new Date().toISOString()
  };

  return (
    <section className="compose-layout">
      <div className="command-panel compose-panel">
        <div className="section-heading">
          <div>
            <span className="eyebrow">Composer</span>
            <h2>Prepare one video for every selected platform.</h2>
          </div>
          <Sparkles size={22} />
        </div>

        <div className="form-grid">
          <label className="file-drop">
            <input
              type="file"
              accept="video/mp4,video/quicktime,video/webm"
              onChange={(event) => onFileChange(event.target.files?.[0] || null)}
            />
            <Upload size={28} />
            <strong>{selectedFile ? selectedFile.name : 'Upload video asset'}</strong>
            <span>{selectedFile ? `${Math.round(selectedFile.size / 1024 / 1024)} MB selected` : 'MP4, MOV, or WebM up to 500 MB'}</span>
          </label>

          <label>
            <span>Post title</span>
            <input value={composer.title} onChange={(event) => onComposerChange({ title: event.target.value })} />
          </label>

          <fieldset className="platform-fieldset">
            <legend>Platforms</legend>
            <div className="platform-grid">
              {(Object.keys(platformMeta) as Platform[]).map((platform) => (
                <button
                  key={platform}
                  className={composer.platforms.includes(platform) ? 'platform-toggle selected' : 'platform-toggle'}
                  type="button"
                  onClick={() => onTogglePlatform(platform)}
                >
                  <span style={{ borderColor: platformMeta[platform].accent }}>{platformMeta[platform].short}</span>
                  <strong>{platformMeta[platform].label}</strong>
                  <em>{connectedAccountByPlatform.get(platform)?.account_label || 'Connect account'}</em>
                </button>
              ))}
            </div>
          </fieldset>

          <div className="inline-grid">
            <label>
              <span>Caption tone</span>
              <select value={composer.tone} onChange={(event) => onComposerChange({ tone: event.target.value })}>
                <option value="confident">Confident</option>
                <option value="direct">Direct</option>
                <option value="warm">Warm</option>
                <option value="urgent">Urgent</option>
              </select>
            </label>

            <label>
              <span>Schedule time</span>
              <input
                type="datetime-local"
                value={composer.scheduledAt}
                onChange={(event) => onComposerChange({ scheduledAt: event.target.value })}
              />
            </label>
          </div>

          <label>
            <span>Caption</span>
            <textarea value={composer.caption} onChange={(event) => onComposerChange({ caption: event.target.value })} />
          </label>

          <label>
            <span>Hashtags</span>
            <input value={composer.hashtags} onChange={(event) => onComposerChange({ hashtags: event.target.value })} />
          </label>
        </div>

        <div className="composer-actions">
          <button className="ghost-button" type="button" disabled={isGeneratingCaption} onClick={onGenerateCaption}>
            {isGeneratingCaption ? <Loader2 className="spin" size={18} /> : <Sparkles size={18} />}
            <span>{isGeneratingCaption ? 'Generating' : 'Generate caption'}</span>
          </button>
          <button className="primary-button" type="button" disabled={isSaving} onClick={onCreatePost}>
            {isSaving ? <Loader2 className="spin" size={18} /> : <Calendar size={18} />}
            <span>Schedule post</span>
          </button>
        </div>
      </div>

      <div className="command-panel preview-panel">
        <div className="section-heading">
          <div>
            <span className="eyebrow">Post preview</span>
            <h2>Approval view</h2>
          </div>
          <Eye size={22} />
        </div>
        <PostPreview post={previewPost} />
      </div>
    </section>
  );
}

interface QueuePanelProps {
  posts: ScheduledPost[];
  publishingPostId: string | null;
  onPublishNow: (post: ScheduledPost) => void;
}

function QueuePanel({ posts, publishingPostId, onPublishNow }: QueuePanelProps) {
  return (
    <section className="command-panel">
      <div className="section-heading">
        <div>
          <span className="eyebrow">Schedule</span>
          <h2>Publishing queue</h2>
        </div>
        <Calendar size={22} />
      </div>
      <div className="queue-table" role="table" aria-label="Scheduled posts">
        <div className="queue-head" role="row">
          <span>Post</span>
          <span>Platforms</span>
          <span>Schedule</span>
          <span>Status</span>
        </div>
        {posts.map((post) => (
          <QueueRow
            key={post.id}
            post={post}
            isPublishing={publishingPostId === post.id}
            onPublishNow={onPublishNow}
          />
        ))}
      </div>
    </section>
  );
}

interface QueueRowProps {
  post: ScheduledPost;
  compact?: boolean;
  isPublishing?: boolean;
  onPublishNow?: (post: ScheduledPost) => void;
}

function QueueRow({ post, compact = false, isPublishing = false, onPublishNow }: QueueRowProps) {
  const canPublish = onPublishNow && (post.status === 'scheduled' || post.status === 'failed' || post.status === 'draft');
  return (
    <div className={compact ? 'queue-row compact' : 'queue-row'} role="row">
      <div>
        <strong>{post.title}</strong>
        <span>{post.caption}</span>
      </div>
      <div className="platform-pills">
        {post.platforms.map((platform) => (
          <span key={platform}>{platformMeta[platform]?.short || platform}</span>
        ))}
      </div>
      {!compact && <time>{new Intl.DateTimeFormat([], { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(post.scheduled_at))}</time>}
      <div className="queue-row-status">
        <StatusPill status={post.status} />
        {canPublish && (
          <button
            className="text-button"
            type="button"
            disabled={isPublishing}
            onClick={() => onPublishNow?.(post)}
          >
            {isPublishing ? <Loader2 className="spin" size={16} /> : <Send size={16} />}
            <span>{isPublishing ? 'Publishing' : 'Publish now'}</span>
          </button>
        )}
      </div>
    </div>
  );
}

interface AccountsPanelProps {
  accounts: PlatformAccount[];
  accountDraft: { platform: Platform; label: string };
  connectingPlatform: Platform | null;
  onDraftChange: (draft: { platform: Platform; label: string }) => void;
  onConnectAccount: () => void;
  onDisconnectAccount: (account: PlatformAccount) => void;
  onRefresh: () => void;
}

function AccountsPanel({
  accounts,
  accountDraft,
  connectingPlatform,
  onDraftChange,
  onConnectAccount,
  onDisconnectAccount,
  onRefresh
}: AccountsPanelProps) {
  const connectedCount = accounts.filter((account) => account.status === 'connected').length;

  return (
    <section className="accounts-layout">
      <div className="command-panel">
        <div className="section-heading">
          <div>
            <span className="eyebrow">Social API integration</span>
            <h2>Platform accounts</h2>
          </div>
          <button className="icon-button" type="button" onClick={onRefresh} aria-label="Refresh accounts">
            <RefreshCw size={18} />
          </button>
        </div>
        <div className="account-summary">
          <div>
            <strong>{connectedCount}</strong>
            <span>connected</span>
          </div>
          <div>
            <strong>{accounts.length - connectedCount}</strong>
            <span>need review</span>
          </div>
        </div>
        <div className="account-list">
          {accounts.map((account) => (
            <div className="account-row" key={account.id}>
              <span className="account-badge" style={{ borderColor: platformMeta[account.platform].accent }}>
                {platformMeta[account.platform].short}
              </span>
              <div>
                <strong>{account.account_label}</strong>
                <span>{account.provider_username || account.external_account_id || platformMeta[account.platform].label}</span>
                {account.scopes?.length ? <small>{account.scopes.slice(0, 3).join(', ')}</small> : null}
                {account.last_error ? <small className="account-error">{account.last_error}</small> : null}
              </div>
              <div className="queue-row-status">
                <StatusPill status={account.status} />
                {account.status !== 'disconnected' && (
                  <button
                    className="text-button"
                    type="button"
                    disabled={connectingPlatform === account.platform}
                    onClick={() => onDisconnectAccount(account)}
                  >
                    <span>Disconnect</span>
                  </button>
                )}
              </div>
            </div>
          ))}
          {!accounts.length && (
            <div className="empty-state compact-empty">
              <Radio size={24} />
              <p>No social accounts connected yet.</p>
            </div>
          )}
        </div>
      </div>

      <div className="command-panel">
        <div className="section-heading">
          <div>
            <span className="eyebrow">OAuth connection</span>
            <h2>Connect a publishing account</h2>
          </div>
          <KeyRound size={22} />
        </div>
        <div className="form-grid tight">
          <label>
            <span>Platform</span>
            <select
              value={accountDraft.platform}
              onChange={(event) => onDraftChange({ ...accountDraft, platform: event.target.value as Platform })}
            >
              {(Object.keys(platformMeta) as Platform[]).map((platform) => (
                <option key={platform} value={platform}>
                  {platformMeta[platform].label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Account nickname optional</span>
            <input
              placeholder="Brand Instagram, Client TikTok..."
              value={accountDraft.label}
              onChange={(event) => onDraftChange({ ...accountDraft, label: event.target.value })}
            />
            <small className="field-help">Leave this empty to use the name returned by the platform.</small>
          </label>
          <button className="primary-button" type="button" disabled={Boolean(connectingPlatform)} onClick={onConnectAccount}>
            {connectingPlatform ? <Loader2 className="spin" size={18} /> : <Link2 size={18} />}
            <span>{connectingPlatform ? 'Opening provider' : `Connect ${platformMeta[accountDraft.platform].label}`}</span>
          </button>
        </div>

        <div className="oauth-readiness">
          <ControlItem label="Connect once" value="Sign in with the platform and approve access" />
          <ControlItem label="Secure access" value="Tokens stay encrypted on Pilot Post servers" />
          <ControlItem label="Ready to schedule" value="Connected accounts appear in the composer" />
        </div>
      </div>
    </section>
  );
}

function ControlsPanel({ workspace, session, demoMode }: { workspace: Workspace | null; session: Session | null; demoMode: boolean }) {
  return (
    <section className="panel-grid controls-grid">
      <div className="command-panel">
        <div className="section-heading">
          <div>
            <span className="eyebrow">Production controls</span>
            <h2>Safety checklist</h2>
          </div>
          <ShieldCheck size={22} />
        </div>
        <div className="control-list">
          <ControlItem label="Row Level Security" value="Enabled in migration" />
          <ControlItem label="Private video bucket" value="User-folder policies" />
          <ControlItem label="Service-role exposure" value="Server only" />
          <ControlItem label="Social OAuth state" value="Short-lived CSRF rows" />
          <ControlItem label="Provider tokens" value="Encrypted Edge Function writes" />
          <ControlItem label="Scheduling state" value="Draft, scheduled, publishing, published, failed" />
          <ControlItem label="Audit trail" value="Publish events table" />
        </div>
      </div>

      <div className="command-panel">
        <div className="section-heading">
          <div>
            <span className="eyebrow">Workspace</span>
            <h2>Runtime context</h2>
          </div>
          <Settings size={22} />
        </div>
        <div className="context-list">
          <div>
            <span>Mode</span>
            <strong>{demoMode ? 'Demo' : 'Authenticated'}</strong>
          </div>
          <div>
            <span>Workspace ID</span>
            <strong>{workspace?.id || 'Not loaded'}</strong>
          </div>
          <div>
            <span>User</span>
            <strong>{session?.user.email || 'Demo viewer'}</strong>
          </div>
          <div>
            <span>Timezone</span>
            <strong>{workspace?.timezone || 'UTC'}</strong>
          </div>
        </div>
      </div>
    </section>
  );
}

function ControlItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="control-item">
      <CheckCircle2 size={18} />
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function PostPreview({ post }: { post: ScheduledPost }) {
  return (
    <article className="post-preview">
      <div className="preview-media">
        <img src="/pilot-shapes.png" alt="" aria-hidden="true" />
        <button className="play-button" type="button" aria-label="Preview video">
          <Film size={24} />
        </button>
      </div>
      <div className="preview-body">
        <div className="platform-pills">
          {post.platforms.map((platform) => (
            <span key={platform}>{platformMeta[platform]?.short || platform}</span>
          ))}
        </div>
        <h3>{post.title}</h3>
        <p>{post.caption}</p>
        <div className="hashtag-row">
          {post.hashtags.slice(0, 5).map((tag) => (
            <span key={tag}>{tag}</span>
          ))}
        </div>
        <footer>
          <time>{new Intl.DateTimeFormat([], { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(post.scheduled_at))}</time>
          <StatusPill status={post.status} />
        </footer>
      </div>
    </article>
  );
}

function StatusPill({ status }: { status: ScheduledPost['status'] | PlatformAccount['status'] | VideoAsset['status'] }) {
  return <span className={`status-pill ${statusTone(status)}`}>{status.replace('_', ' ')}</span>;
}

export default App;
