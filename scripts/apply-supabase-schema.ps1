param(
  [Parameter(Mandatory = $true)]
  [string]$AccessToken,

  [string]$ProjectRef = "acgrcotimbivjjtyalux",

  # Folder of .sql migrations applied in filename order. Override to run one file.
  [string]$MigrationsDir = "supabase/migrations",

  [string]$SingleFile = ""
)

$ErrorActionPreference = "Stop"

function Invoke-SupabaseSql {
  param([string]$Path)

  if (-not (Test-Path -LiteralPath $Path)) {
    throw "SQL file not found: $Path"
  }

  Write-Host "Applying $Path ..." -ForegroundColor Cyan
  $query = (Get-Content -Raw -LiteralPath $Path).ToString()
  $body = @{ query = $query } | ConvertTo-Json -Depth 6
  $headers = @{
    Authorization  = "Bearer $AccessToken"
    "Content-Type" = "application/json"
  }

  Invoke-RestMethod `
    -Method Post `
    -Uri "https://api.supabase.com/v1/projects/$ProjectRef/database/query" `
    -Headers $headers `
    -Body $body | Out-Null

  Write-Host "  done." -ForegroundColor Green
}

if ($SingleFile) {
  Invoke-SupabaseSql -Path $SingleFile
}
else {
  $files = Get-ChildItem -LiteralPath $MigrationsDir -Filter *.sql | Sort-Object Name
  if (-not $files) {
    throw "No .sql migrations found in $MigrationsDir"
  }
  foreach ($file in $files) {
    Invoke-SupabaseSql -Path $file.FullName
  }
}

Write-Host "Schema applied successfully." -ForegroundColor Green
Write-Host "Next: run scripts/deploy-edge-functions.ps1 to deploy the Edge Functions and secrets." -ForegroundColor Yellow
