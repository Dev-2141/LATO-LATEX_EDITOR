# LATO's one command for Windows (PowerShell 5.1 or 7, with Docker Desktop).
# Run from the folder that holds docker-compose.yml:
#
#   .\lato.ps1 setup      ask a few questions, make every secret, write .env and
#                         the database SQL to paste into Supabase (once)
#   .\lato.ps1 up         build and start everything
#   .\lato.ps1 status     what's running and whether it's healthy
#   .\lato.ps1 logs [s]   follow the logs (of one service if named)
#   .\lato.ps1 down       stop everything (your data is in Supabase, untouched)
#   .\lato.ps1 upgrade    back up, fetch the new version, rebuild and restart
#   .\lato.ps1 backup     take an encrypted Vault backup now (needs vault.env)
#   .\lato.ps1 sql        write the database SQL again (lato-database.sql);
#                         .\lato.ps1 sql --from phase3  starts at that migration
#
# If Windows refuses to run scripts:  powershell -ExecutionPolicy Bypass -File .\lato.ps1 setup
param([Parameter(Position = 0)][string]$Command = "help", [Parameter(Position = 1, ValueFromRemainingArguments = $true)][string[]]$Rest)
$ErrorActionPreference = "Stop"
Set-Location -Path $PSScriptRoot

function Say($m) { Write-Host "> $m" -ForegroundColor Magenta }
function Die($m) { Write-Host "x $m" -ForegroundColor Red; exit 1 }
function RandomBytes([int]$n) { $b = New-Object byte[] $n; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); return $b }
function Hex32 { -join ((RandomBytes 32) | ForEach-Object { $_.ToString("x2") }) }
function B64_32 { [Convert]::ToBase64String((RandomBytes 32)) }
function Sha256([string]$s) {
  $h = [System.Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($s))
  -join ($h | ForEach-Object { $_.ToString("x2") })
}
function EnvGet([string]$k) {
  if (-not (Test-Path .env)) { return "" }
  $line = Get-Content .env | Where-Object { $_ -match "^$k=" } | Select-Object -First 1
  if ($line) { return $line.Substring($k.Length + 1) } else { return "" }
}
# Files are written without a byte-order mark and with LF endings, so Docker
# and Postgres read them exactly as the Linux script writes them.
function WriteText([string]$path, [string]$text) {
  [IO.File]::WriteAllText((Join-Path $PSScriptRoot $path), ($text -replace "`r`n", "`n"), (New-Object Text.UTF8Encoding $false))
}
function Need-Docker {
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { Die "Docker isn't installed. Install Docker Desktop: https://www.docker.com/products/docker-desktop/" }
  docker info *> $null
  if ($LASTEXITCODE -ne 0) { Die "Docker Desktop isn't running. Start it and try again." }
}
function Compose {
  $a = @("compose", "-f", "docker-compose.yml")
  if ((EnvGet "LATO_DOMAIN") -ne "") { $a += @("--profile", "https") }
  if (Test-Path vault.env) { $a += @("--profile", "vault") }
  & docker @a @args
  if ($LASTEXITCODE -ne 0) { Die "docker compose failed." }
}

function Write-Sql([string[]]$opts) {
  # --from NAME: start at the first migration whose file name contains NAME
  # (for a Supabase project that already has the earlier ones).
  $from = ""; $started = $true
  if ($opts -and $opts[0] -eq "--from") { $from = $opts[1]; $started = $false }
  $rl = EnvGet "RATE_LIMIT_SECRET"; $col = EnvGet "COLLAB_DB_SECRET"
  if (-not $rl -or -not $col) { Die "Run .\lato.ps1 setup first." }
  $sb = New-Object Text.StringBuilder
  [void]$sb.AppendLine("-- LATO database: every table, rule and function, plus this install's secret")
  [void]$sb.AppendLine("-- hashes (the secrets themselves stay in .env). For a NEW Supabase project:")
  [void]$sb.AppendLine("-- paste all of this into Supabase > SQL Editor and press Run, once.")
  [void]$sb.AppendLine("-- Upgrading? Paste only the migrations newer than your last one instead.")
  [void]$sb.AppendLine("begin;")
  Get-ChildItem supabase/migrations/*.sql | Sort-Object Name | ForEach-Object {
    if (-not $started) { if ($_.Name -like "*$from*") { $started = $true } else { return } }
    [void]$sb.AppendLine("")
    [void]$sb.AppendLine("-- ==== $($_.Name) ====")
    [void]$sb.AppendLine([IO.File]::ReadAllText($_.FullName))
  }
  [void]$sb.AppendLine("insert into private.app_secrets (name, sha256) values")
  [void]$sb.AppendLine("  ('rate_limit', '$(Sha256 $rl)'),")
  [void]$sb.AppendLine("  ('collab', '$(Sha256 $col)')")
  [void]$sb.AppendLine("on conflict (name) do update set sha256 = excluded.sha256;")
  [void]$sb.AppendLine("commit;")
  [void]$sb.AppendLine("notify pgrst, 'reload schema';")
  if (-not $started) { Die "No migration file name contains '$from'." }
  WriteText "lato-database.sql" $sb.ToString()
  Say "Wrote lato-database.sql"
}

function Setup([string[]]$opts) {
  Need-Docker
  $yes = $opts -contains "--yes"
  if ((Test-Path .env) -and -not $yes) {
    $a = Read-Host "A .env already exists. Keep its secrets and only update the answers? [Y/n]"
    if ($a -eq "n") { Die "Stopped. Move .env away first if you want fresh secrets." }
  }
  $url = if ($env:LATO_SUPABASE_URL) { $env:LATO_SUPABASE_URL } else { EnvGet "SUPABASE_URL" }
  $key = if ($env:LATO_SUPABASE_KEY) { $env:LATO_SUPABASE_KEY } else { EnvGet "SUPABASE_PUBLISHABLE_KEY" }
  $site = if ($env:LATO_SITE) { $env:LATO_SITE } else { EnvGet "SITE_URL" }
  if (-not $yes) {
    $a = Read-Host "Supabase project URL [$(if ($url) { $url } else { 'https://xxxx.supabase.co' })]"; if ($a) { $url = $a }
    $a = Read-Host "Supabase publishable key (sb_publishable_...)$(if ($key) { ' [keep current]' })"; if ($a) { $key = $a }
    $a = Read-Host "Address people will open [$(if ($site) { $site } else { 'http://localhost:3000' })]"; if ($a) { $site = $a }
  }
  if (-not $site) { $site = "http://localhost:3000" }
  $site = $site.TrimEnd("/"); $url = $url.TrimEnd("/")
  if ($url -notmatch '^https?://[A-Za-z0-9.-]+(:[0-9]+)?$') { Die "That Supabase URL doesn't look right." }
  if (-not $key) { Die "The publishable key is needed." }
  if ($key -like "sb_secret_*") { Die "That's the SECRET key. Use the publishable key (sb_publishable_...)." }
  if ($site -notmatch '^https?://[A-Za-z0-9.-]+(:[0-9]+)?$') { Die "The address should look like https://lato.example.edu or http://localhost:3000." }

  $domain = ""; $collab = "ws://localhost:1234"
  if ($site -like "https://*") { $domain = ($site.Substring(8) -split ":")[0]; $collab = "wss://$domain/collab" }
  function Keep($k, $fresh) { $v = EnvGet $k; if ($v) { $v } else { $fresh } }
  $text = @"
# LATO settings, written by lato.ps1 setup. Keep this file private and backed up:
# without LATO_SECRET_KEY, saved Git tokens can't be read (people re-enter them).
SUPABASE_URL=$url
SUPABASE_PUBLISHABLE_KEY=$key
SITE_URL=$site
LATO_DOMAIN=$domain
COLLAB_PUBLIC_URL=$collab
RATE_LIMIT_SECRET=$(Keep "RATE_LIMIT_SECRET" (Hex32))
FORGE_SECRET=$(Keep "FORGE_SECRET" (Hex32))
COLLAB_TICKET_SECRET=$(Keep "COLLAB_TICKET_SECRET" (Hex32))
COLLAB_DB_SECRET=$(Keep "COLLAB_DB_SECRET" (Hex32))
LATO_SECRET_KEY=$(Keep "LATO_SECRET_KEY" (B64_32))
LATO_GIT_HOSTS=$(Keep "LATO_GIT_HOSTS" "")

"@
  WriteText ".env" $text
  # Only the current Windows user may read .env.
  if ($IsWindows -or $env:OS -eq "Windows_NT") {
    icacls .env /inheritance:r /grant:r "$($env:USERNAME):(R,W)" *> $null
  } else { chmod 600 .env }
  Say "Saved .env (only you can read it)."
  Write-Sql
  Write-Host @"

Next:
  1. Supabase > SQL Editor: paste lato-database.sql, press Run (new project).
     Already have the older LATO tables? Make a smaller file that starts at
     your first missing migration instead, e.g.  .\lato.ps1 sql --from phase3
  2. Supabase > Authentication > URL Configuration: Site URL = $site
  3. .\lato.ps1 up
"@
}

function Up {
  if (-not (Test-Path .env)) { Die "Run .\lato.ps1 setup first." }
  Need-Docker
  Say "Building and starting LATO (the first time takes a while: TeX Live is big)..."
  Compose up -d --build
  Say "Waiting for everything to be healthy..."
  for ($i = 0; $i -lt 90; $i++) {
    $states = & docker compose -f docker-compose.yml ps --format "{{.Health}}"
    if (-not ($states -match "starting|unhealthy")) { break }
    Start-Sleep -Seconds 2
  }
  Compose ps
  Say "LATO is up: $(EnvGet 'SITE_URL')"
}

function Backup {
  if (-not (Test-Path vault.env)) { Die "Set up vault.env first (README, Vault backups)." }
  Compose run --rm --entrypoint /opt/lato-vault/backup.sh vault
}

function Upgrade {
  if (-not (Test-Path .env)) { Die "Run .\lato.ps1 setup first." }
  if (Test-Path vault.env) { Say "Backing up first..."; Backup } else { Say "No vault.env: skipping the backup (see README, Vault backups)." }
  if (Test-Path .git) {
    $before = git rev-parse HEAD
    git pull --ff-only
    if ($LASTEXITCODE -ne 0) { Die "git pull failed." }
    $new = git diff --name-only $before HEAD -- supabase/migrations/
    if ($new) { Say "New database changes. Paste these into Supabase > SQL Editor, in order, BEFORE using the new version:"; $new }
  }
  Compose up -d --build
  Say "Upgraded."
}

switch ($Command) {
  "setup" { Setup $Rest }
  "up" { Up }
  "down" { Compose down }
  "status" { Compose ps }
  "logs" { Compose logs -f --tail=200 @Rest }
  "upgrade" { Upgrade }
  "backup" { Backup }
  "sql" { Write-Sql $Rest }
  default { Get-Content $PSCommandPath | Select-Object -Skip 1 -First 15 | ForEach-Object { $_ -replace '^# ?', '' } }
}
