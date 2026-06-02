import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';

type Platform = 'youtube' | 'tiktok' | 'instagram' | 'facebook' | 'linkedin';

interface CaptionRequest {
  workspace_id: string;
  video_id?: string | null;
  title: string;
  tone: 'confident' | 'direct' | 'warm' | 'urgent' | string;
  platforms: Platform[];
  current_caption?: string;
}

interface CaptionOption {
  caption: string;
  hashtags: string[];
  platform_notes?: Record<string, string>;
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const platformLabels: Record<Platform, string> = {
  youtube: 'YouTube Shorts',
  tiktok: 'TikTok',
  instagram: 'Instagram Reels',
  facebook: 'Facebook Reels',
  linkedin: 'LinkedIn Video'
};

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const aiApiKey = Deno.env.get('AI_API_KEY');
  const aiApiBaseUrl = Deno.env.get('AI_API_BASE_URL') || 'https://api.openai.com/v1';
  const aiModel = Deno.env.get('AI_MODEL') || 'gpt-4o-mini';
  const authorization = request.headers.get('Authorization') || '';

  if (!supabaseUrl || !supabaseAnonKey) {
    return jsonResponse({ error: 'Supabase Edge Function environment is missing SUPABASE_URL or SUPABASE_ANON_KEY.' }, 500);
  }

  if (!aiApiKey) {
    return jsonResponse({ error: 'AI_API_KEY is not configured in Supabase function secrets.' }, 500);
  }

  if (!authorization.startsWith('Bearer ')) {
    return jsonResponse({ error: 'Authentication is required.' }, 401);
  }

  let body: CaptionRequest;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON body.' }, 400);
  }

  const validationError = validateBody(body);
  if (validationError) {
    return jsonResponse({ error: validationError }, 400);
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false }
  });

  const { data: userResult, error: userError } = await supabase.auth.getUser();
  if (userError || !userResult.user) {
    return jsonResponse({ error: 'Invalid or expired user session.' }, 401);
  }

  const { data: workspaceRows, error: workspaceError } = await supabase
    .from('workspaces')
    .select('id')
    .eq('id', body.workspace_id)
    .limit(1);

  if (workspaceError) {
    return jsonResponse({ error: workspaceError.message }, 400);
  }

  if (!workspaceRows?.length) {
    return jsonResponse({ error: 'Workspace not found or not accessible.' }, 403);
  }

  const prompt = buildPrompt(body);
  const aiPayload = {
    model: aiModel,
    temperature: 0.72,
    max_tokens: 700,
    messages: [
      {
        role: 'system',
        content:
          'You write concise, platform-aware captions for a multi-platform video scheduling product. Return only valid JSON. Do not include markdown.'
      },
      {
        role: 'user',
        content: prompt
      }
    ]
  };

  let options: CaptionOption[];
  try {
    const aiResponse = await fetch(`${aiApiBaseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${aiApiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(aiPayload)
    });

    if (!aiResponse.ok) {
      const details = await safeReadText(aiResponse);
      return jsonResponse({ error: 'AI provider request failed.', details }, 502);
    }

    const aiJson = await aiResponse.json();
    const content = aiJson?.choices?.[0]?.message?.content;
    options = normalizeOptions(parseAiContent(content), body);
  } catch (error) {
    return jsonResponse({ error: error instanceof Error ? error.message : 'AI generation failed.' }, 502);
  }

  const selected = options[0];
  const { error: insertError } = await supabase.from('caption_generations').insert({
    workspace_id: body.workspace_id,
    video_id: body.video_id || null,
    tone: body.tone || 'confident',
    prompt: body.title,
    caption_options: options,
    hashtags: selected.hashtags,
    selected_caption: selected.caption
  });

  return jsonResponse({
    caption: selected.caption,
    hashtags: selected.hashtags,
    options,
    model: aiModel,
    saved: !insertError,
    save_error: insertError?.message || null
  });
});

function validateBody(body: CaptionRequest) {
  if (!body || typeof body !== 'object') return 'Request body is required.';
  if (!body.workspace_id || typeof body.workspace_id !== 'string') return 'workspace_id is required.';
  if (!body.title || typeof body.title !== 'string') return 'title is required.';
  if (!Array.isArray(body.platforms) || body.platforms.length === 0) return 'At least one platform is required.';
  return null;
}

function buildPrompt(body: CaptionRequest) {
  const labels = body.platforms.map((platform) => platformLabels[platform] || platform).join(', ');
  const currentCaption = body.current_caption?.trim()
    ? `Current draft caption to improve: ${body.current_caption.trim()}`
    : 'No draft caption has been approved yet.';

  return `
Create 3 caption options for a short-form social video.

Video title: ${body.title.trim()}
Tone: ${body.tone || 'confident'}
Target platforms: ${labels}
${currentCaption}

Requirements:
- Keep each caption under 420 characters.
- Make it safe for multi-platform posting.
- Avoid unverifiable claims.
- Include 4 to 7 relevant hashtags.
- Do not use emoji.
- Make the first option the most generally usable.

Return this JSON shape exactly:
{
  "options": [
    {
      "caption": "caption text",
      "hashtags": ["#TagOne", "#TagTwo"],
      "platform_notes": {
        "instagram": "short note",
        "tiktok": "short note"
      }
    }
  ]
}
`.trim();
}

function parseAiContent(content: unknown): CaptionOption[] {
  if (typeof content !== 'string' || !content.trim()) return [];

  const cleaned = content
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '');

  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed.options)) return parsed.options;
  } catch {
    return [];
  }

  return [];
}

function normalizeOptions(options: CaptionOption[], body: CaptionRequest): CaptionOption[] {
  const normalized = options
    .map((option) => ({
      caption: String(option.caption || '').trim(),
      hashtags: Array.isArray(option.hashtags) ? option.hashtags.map(normalizeHashtag).filter(Boolean).slice(0, 8) : [],
      platform_notes: typeof option.platform_notes === 'object' && option.platform_notes ? option.platform_notes : {}
    }))
    .filter((option) => option.caption.length > 0);

  if (normalized.length) return normalized.slice(0, 3);

  const platforms = body.platforms.map((platform) => platformLabels[platform] || platform).join(', ');
  return [
    {
      caption: `${body.title.trim()} is ready for ${platforms}. Upload once, review the copy, and keep every scheduled release visible before it goes live.`,
      hashtags: ['#PilotPost', '#VideoMarketing', '#ContentOps', '#SocialMedia'],
      platform_notes: {}
    }
  ];
}

function normalizeHashtag(value: unknown) {
  const text = String(value || '')
    .trim()
    .replace(/[^a-zA-Z0-9_#]/g, '');
  if (!text) return '';
  return text.startsWith('#') ? text : `#${text}`;
}

async function safeReadText(response: Response) {
  try {
    return await response.text();
  } catch {
    return `${response.status} ${response.statusText}`;
  }
}

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json'
    }
  });
}
