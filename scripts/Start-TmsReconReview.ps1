param([switch]$VerifyNhtsa, [switch]$RestartIsolatedDatabase, [string]$CatalogDirectory = 'C:\workspace\nhtsa-local-review-20261223\catalog')

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pg = 'C:\Program Files\PostgreSQL\18\bin'
$data = 'C:\workspace\dispatch-tms-recon-pg'
$port = 55619
$schema = 'dispatch_board_e2e_tms_recon_m2visual'
$node = (Get-Command node.exe -ErrorAction Stop).Source
Set-Location -LiteralPath $root
if ((git branch --show-current) -ne 'feature/tms-recon-board') { throw 'Wrong checkout; not starting preview.' }
if (!(Test-Path -LiteralPath "$root\node_modules\next\dist\bin\next")) { throw 'Preview dependencies missing.' }
$started = $false
$environmentKeys = @('DATABASE_URL', 'NEXT_DIST_DIR', 'NEXT_TELEMETRY_DISABLED', 'NODE_OPTIONS', 'NHTSA_PUBLIC_CATALOG_READ_ONLY', 'NHTSA_PUBLIC_CATALOG_DIR', 'DISPATCH_TMS_RECON_PREVIEW_NETWORK', 'APP_RELEASE_SHA', 'AUTH_PUBLIC_BASE_URL', 'NEXT_PUBLIC_APP_URL', 'AUTH_EMAIL_PROVIDER', 'CRON_SECRET', 'TMS_RECON_BOARD', 'TMS_RECON_INTERNAL_ALERTS', 'TMS_RECON_SMS_SENDING', 'TMS_RECON_EMAIL_SENDING', 'TMS_RECON_SMS_CALLBACKS', 'TMS_RECON_EMAIL_CALLBACKS', 'TMS_RECON_STAFF_SUMMARY_EMAIL_MODE', 'TMS_RECON_SMS_ROUTING_VERIFIED', 'TMS_RECON_EMAIL_ROUTING_VERIFIED', 'TMS_RECON_STAFF_SUMMARY_EMAIL_ROUTING_VERIFIED', 'COLLECTIONS_SMS_SENDING', 'COLLECTIONS_EMAIL_SENDING')
$previousEnvironment = @{}
foreach ($key in $environmentKeys) {
  $previousEnvironment[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
}
try {
  # Check the app port before touching the database, even on a restart.
  $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$port)
  $listener.ExclusiveAddressUse = $true
  try { $listener.Start() } catch { throw "Port $port already in use. Stop the existing TMS Recon Node terminal (Ctrl+C in that terminal, not a new PowerShell tab), then rerun. No server was stopped." } finally { $listener.Stop() }
  New-Item -ItemType Directory -Force -Path (Join-Path $root "tmp") | Out-Null
  & "$pg\pg_isready.exe" -q -h 127.0.0.1 -p 55617 -U tms_recon_test -d tms_recon_test -t 2
  if ($LASTEXITCODE -eq 0) {
    $actual = & "$pg\psql.exe" -h 127.0.0.1 -p 55617 -U tms_recon_test -d tms_recon_test -Atc "show data_directory"
    if ($LASTEXITCODE -ne 0 -or ($actual -replace '/','\') -ne $data) { throw 'Unexpected database data directory; refusing to proceed.' }
    if ($RestartIsolatedDatabase) {
      $clients = & "$pg\psql.exe" -h 127.0.0.1 -p 55617 -U tms_recon_test -d tms_recon_test -Atc "select count(*) from pg_stat_activity where backend_type='client backend' and pid <> pg_backend_pid()"
      if ($LASTEXITCODE -ne 0 -or $clients -ne '0') { throw 'Other database clients are connected. Close their local previews before restarting the isolated database.' }
      & "$pg\pg_ctl.exe" -D $data -m fast -w -t 120 stop
      if ($LASTEXITCODE -ne 0) { throw 'The verified isolated database did not stop; no new server was started.' }
    } else {
      Write-Warning 'Reusing a database started outside this terminal. If it stops, Recon will become unavailable. For an independent review, stop the old preview and rerun with -RestartIsolatedDatabase.'
    }
  }
  & "$pg\pg_isready.exe" -q -h 127.0.0.1 -p 55617 -U tms_recon_test -d tms_recon_test -t 2
  if ($LASTEXITCODE -ne 0) {
    & "$pg\pg_ctl.exe" -D $data status | Out-Null
    if ($LASTEXITCODE -eq 0) {
      throw 'Isolated database is already running or recovering. Wait until it accepts connections, then rerun with -RestartIsolatedDatabase.'
    }
    $log = Join-Path $root 'tmp\tms-recon-review-postgres.log'
    & "$pg\pg_ctl.exe" -D $data -l $log -o '-h 127.0.0.1 -p 55617' -w -t 120 start
    if ($LASTEXITCODE -ne 0) { throw "Isolated database startup failed. See $log." }
    $started = $true
  }
  $actual = & "$pg\psql.exe" -h 127.0.0.1 -p 55617 -U tms_recon_test -d tms_recon_test -Atc "show data_directory"
  if ($LASTEXITCODE -ne 0 -or ($actual -replace '/','\') -ne $data) { throw 'Unexpected database data directory; refusing to proceed.' }
  $check = & "$pg\psql.exe" -h 127.0.0.1 -p 55617 -U tms_recon_test -d tms_recon_test -Atc "select nspname from pg_namespace where nspname='$schema'"
  if ($LASTEXITCODE -ne 0 -or $check -ne $schema) { throw 'Expected existing synthetic schema not found; no changes made.' }
  $env:DATABASE_URL = "postgresql://tms_recon_test@127.0.0.1:55617/tms_recon_test?schema=$schema&connection_limit=2"
  $env:NEXT_DIST_DIR = '.next-recon-review'
  $env:NEXT_TELEMETRY_DISABLED = '1'
  $preload = (Join-Path $root 'scripts/tms-recon-preview-network.cjs').Replace('\','/')
  $env:NODE_OPTIONS = '--max-old-space-size=8192 --require "' + $preload + '"'
  $env:NHTSA_PUBLIC_CATALOG_READ_ONLY = '1'
  $env:NHTSA_PUBLIC_CATALOG_DIR = ' ' # Explicitly unset for the app without falling back to .env.
  if ($CatalogDirectory -and (Test-Path -LiteralPath $CatalogDirectory -PathType Container)) {
    $env:NHTSA_PUBLIC_CATALOG_DIR = (Resolve-Path -LiteralPath $CatalogDirectory).Path
    foreach ($manifest in @('communications.json','investigations.json')) {
      if (!(Test-Path -LiteralPath (Join-Path $env:NHTSA_PUBLIC_CATALOG_DIR $manifest) -PathType Leaf)) {
        Write-Warning "Catalog manifest $manifest is missing; its coverage will be unavailable."
      }
    }
    Write-Host 'Public NHTSA catalog: read-only snapshot (no worker or downloads).'
  } else { Write-Warning 'Public NHTSA catalog not found; live vehicle lookups remain available.' }
  $env:DISPATCH_TMS_RECON_PREVIEW_NETWORK = '1'
  $env:APP_RELEASE_SHA = (git rev-parse HEAD)
  $env:AUTH_PUBLIC_BASE_URL = "http://127.0.0.1:$port"
  $env:NEXT_PUBLIC_APP_URL = $env:AUTH_PUBLIC_BASE_URL
  $env:AUTH_EMAIL_PROVIDER = 'console'
  $env:CRON_SECRET = [Guid]::NewGuid().ToString('N')
  $env:TMS_RECON_BOARD = 'LIVE'
  $env:TMS_RECON_INTERNAL_ALERTS = 'LIVE'
  $env:TMS_RECON_SMS_SENDING = 'OFF'
  $env:TMS_RECON_EMAIL_SENDING = 'OFF'
  $env:TMS_RECON_SMS_CALLBACKS = 'OFF'
  $env:TMS_RECON_EMAIL_CALLBACKS = 'OFF'
  $env:TMS_RECON_STAFF_SUMMARY_EMAIL_MODE = 'OFF'
  $env:TMS_RECON_SMS_ROUTING_VERIFIED = 'NO'
  $env:TMS_RECON_EMAIL_ROUTING_VERIFIED = 'NO'
  $env:TMS_RECON_STAFF_SUMMARY_EMAIL_ROUTING_VERIFIED = 'NO'
  $env:COLLECTIONS_SMS_SENDING = 'OFF'
  $env:COLLECTIONS_EMAIL_SENDING = 'OFF'
  if ($VerifyNhtsa) {
    Write-Host "Checking read-only NHTSA access with a standard sample vehicle (15 second limit per source)..."
    & $node "scripts/tms-recon-preview-probe.mjs" | Tee-Object -FilePath (Join-Path $root "tmp\tms-recon-vpic-probe.log")
    if ($LASTEXITCODE -ne 0) { Write-Warning "Live NHTSA response still unverified; local intake remains available." }
  }
  Write-Host "Synthetic Recon review: http://127.0.0.1:$port/recon-board"
  Write-Host 'Keep this terminal running. Ctrl+C stops the review.'
  & $node 'node_modules/next/dist/bin/next' dev --webpack --hostname 127.0.0.1 --port $port
  if ($LASTEXITCODE -ne 0) { throw 'Review server exited with an error.' }
} finally {
  try {
    if ($started) { & "$pg\pg_ctl.exe" -D $data -m fast -w stop }
  } finally {
    foreach ($key in $environmentKeys) {
      [Environment]::SetEnvironmentVariable($key, $previousEnvironment[$key], 'Process')
    }
  }
}
