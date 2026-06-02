# Deploys every Pilot Post Edge Function and sets the function secrets.
#
# You only need to pass the credentials for the platforms you actually want to
# enable. Anything left blank is simply skipped — a platform with no credentials
# stays disabled and its Connect button reports "not enabled yet".
#
# Example (Meta + AI only):
#   .\scripts\deploy-edge-functions.ps1 `
#     -AccessToken "sbp_xxx" `
#     -SocialTokenEncryptionKey "a-32+char-random-secret" `
#     -CronSecret "another-random-secret" `
#     -MetaClientId "123" -MetaClientSecret "abc" `
#     -AiApiKey "sk-..."

param(
  [string]$ProjectRef = "acgrcotimbivjjtyalux",

  # Supabase Management API personal access token (sbp_...). Needed to deploy.
  [string]$AccessToken = "",

  # Random 32+ char secret used to encrypt provider tokens at rest. Required.
  [string]$SocialTokenEncryptionKey = "",

  # Random secret shared with pg_cron so only the scheduler can trigger publishing.
  [string]$CronSecret = "",

  # Where the browser app runs (used for the OAuth return redirect fallback).
  [string]$AppBaseUrl = "http://127.0.0.1:5173",

  [string]$MetaGraphVersion = "v21.0",

  # ---- Provider credentials (fill in only what you use) --------------------
  [string]$MetaClientId = "",
  [string]$MetaClientSecret = "",
  [string]$InstagramClientId = "",
  [string]$InstagramClientSecret = "",
  [string]$GoogleClientId = "",
  [string]$GoogleClientSecret = "",
  [string]$TiktokClientKey = "",
  [string]$TiktokClientSecret = "",
  [string]$LinkedinClientId = "",
  [string]$LinkedinClientSecret = "",

  # ---- AI caption provider --------------------------------------------------
  [string]$AiApiKey = "",
  [string]$AiModel = "gpt-4o-mini",
  [string]$AiApiBaseUrl = "https://api.openai.com/v1",

  # ---- Optional publishing knobs -------------------------------------------
  [string]$TiktokPrivacyLevel = "SELF_ONLY",
  [string]$YoutubePrivacyStatus = "private"
)

$ErrorActionPreference = "Stop"

if ($AccessToken) { $env:SUPABASE_ACCESS_TOKEN = $AccessToken }
if (-not $env:SUPABASE_ACCESS_TOKEN) {
  throw "Missing Supabase Management access token. Run 'npx.cmd supabase login' first, or pass -AccessToken 'sbp_...'."
}
if (-not $SocialTokenEncryptionKey) {
  throw "Missing -SocialTokenEncryptionKey. Use a random 32+ character secret."
}
if (-not $CronSecret) {
  throw "Missing -CronSecret. Use a random secret; the same value goes into pilot_post_cron_setup.sql."
}

$callbackUrl = "https://$ProjectRef.supabase.co/functions/v1/social-oauth-callback"

# Build the secrets list, including only non-empty provider credentials.
$secrets = New-Object System.Collections.Generic.List[string]
$secrets.Add("SOCIAL_TOKEN_ENCRYPTION_KEY=$SocialTokenEncryptionKey")
$secrets.Add("CRON_SECRET=$CronSecret")
$secrets.Add("APP_BASE_URL=$AppBaseUrl")
$secrets.Add("SOCIAL_OAUTH_REDIRECT_URI=$callbackUrl")
$secrets.Add("META_GRAPH_VERSION=$MetaGraphVersion")
$secrets.Add("TIKTOK_PRIVACY_LEVEL=$TiktokPrivacyLevel")
$secrets.Add("YOUTUBE_PRIVACY_STATUS=$YoutubePrivacyStatus")

if ($MetaClientId)        { $secrets.Add("META_CLIENT_ID=$MetaClientId") }
if ($MetaClientSecret)    { $secrets.Add("META_CLIENT_SECRET=$MetaClientSecret") }
if ($InstagramClientId)     { $secrets.Add("INSTAGRAM_CLIENT_ID=$InstagramClientId") }
if ($InstagramClientSecret) { $secrets.Add("INSTAGRAM_CLIENT_SECRET=$InstagramClientSecret") }
if ($GoogleClientId)      { $secrets.Add("GOOGLE_CLIENT_ID=$GoogleClientId") }
if ($GoogleClientSecret)  { $secrets.Add("GOOGLE_CLIENT_SECRET=$GoogleClientSecret") }
if ($TiktokClientKey)     { $secrets.Add("TIKTOK_CLIENT_KEY=$TiktokClientKey") }
if ($TiktokClientSecret)  { $secrets.Add("TIKTOK_CLIENT_SECRET=$TiktokClientSecret") }
if ($LinkedinClientId)    { $secrets.Add("LINKEDIN_CLIENT_ID=$LinkedinClientId") }
if ($LinkedinClientSecret){ $secrets.Add("LINKEDIN_CLIENT_SECRET=$LinkedinClientSecret") }
if ($AiApiKey)            { $secrets.Add("AI_API_KEY=$AiApiKey") }
if ($AiModel)             { $secrets.Add("AI_MODEL=$AiModel") }
if ($AiApiBaseUrl)        { $secrets.Add("AI_API_BASE_URL=$AiApiBaseUrl") }

Write-Host "Setting $($secrets.Count) function secrets..." -ForegroundColor Cyan
npx.cmd supabase secrets set @secrets --project-ref $ProjectRef

# Deploy all functions. The callback and worker must not verify the platform JWT.
$jwtFunctions   = @("generate-caption", "social-oauth-start", "social-disconnect")
$openFunctions  = @("social-oauth-callback", "publish-scheduled-posts")

foreach ($fn in $jwtFunctions) {
  Write-Host "Deploying $fn..." -ForegroundColor Cyan
  npx.cmd supabase functions deploy $fn --project-ref $ProjectRef --use-api
}
foreach ($fn in $openFunctions) {
  Write-Host "Deploying $fn (no JWT verification)..." -ForegroundColor Cyan
  npx.cmd supabase functions deploy $fn --project-ref $ProjectRef --no-verify-jwt --use-api
}

Write-Host ""
Write-Host "All Edge Functions deployed." -ForegroundColor Green
Write-Host "OAuth callback to register in every provider:" -ForegroundColor Yellow
Write-Host "  $callbackUrl"
Write-Host ""
Write-Host "Final step - enable the scheduler:" -ForegroundColor Yellow
Write-Host "  Edit supabase/pilot_post_cron_setup.sql, fill in the project ref and cron secret,"
Write-Host "  then run it in the Supabase SQL editor."
