// Shared HTTP helpers for all Pilot Post Edge Functions.

export const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
};

export function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}

export function preflight(): Response {
  return new Response('ok', { headers: corsHeaders });
}

/** Read a fetch Response body as JSON without throwing on malformed payloads. */
export async function safeJson(response: Response): Promise<Record<string, unknown>> {
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return `${response.status} ${response.statusText}`;
  }
}

/**
 * fetch() with a hard timeout so a single slow provider call cannot hang the
 * whole worker invocation.
 */
export async function fetchWithTimeout(
  input: string | URL,
  init: RequestInit = {},
  timeoutMs = 30_000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Pull a human-readable error string out of a provider error payload. */
export function extractProviderError(value: Record<string, unknown>, fallback: string): string {
  const error = value.error;
  if (typeof error === 'object' && error) {
    const nested = error as Record<string, unknown>;
    const message = nested.message || nested.error_user_msg || nested.code;
    if (message) return String(message);
  }
  return String(
    value.error_description ||
      value.error_message ||
      value.message ||
      value.error ||
      fallback
  );
}
