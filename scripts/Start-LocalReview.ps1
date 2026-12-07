[CmdletBinding()]
param(
  [string]$Checkout = (Split-Path -Parent $PSScriptRoot),
  [ValidateRange(1,65535)][int]$Port = 3000,
  [string]$FixtureRoot = 'C:\workspace\repair-auth-preview-local',
  [string]$PostgresBin = 'C:\Program Files\PostgreSQL\18\bin'
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath $Checkout).Path
$nextCli = Join-Path $root 'node_modules\next\dist\bin\next'
if (!(Test-Path -LiteralPath $nextCli -PathType Leaf)) {
  throw 'Install the selected checkout dependencies before starting the review.'
}
$node = (Get-Command node.exe -ErrorAction Stop).Source
$git = (Get-Command git.exe -ErrorAction Stop).Source

function Read-Checkout {
  $branch = & $git -C $root rev-parse --abbrev-ref HEAD
  if ($LASTEXITCODE) { throw 'Cannot read the branch of the selected checkout.' }
  $sha = & $git -C $root rev-parse --verify HEAD
  if ($LASTEXITCODE -or $sha -notmatch '^[0-9a-f]{40}$') { throw 'Cannot read the selected checkout revision.' }
  return [pscustomobject]@{ Branch = $branch; Sha = $sha }
}

function Assert-FreeReviewPort {
  $clients = @(
    [Net.IPEndPoint]::new([Net.IPAddress]::Loopback, $Port)
    [Net.IPEndPoint]::new([Net.IPAddress]::IPv6Loopback, $Port)
  )
  foreach ($endpoint in $clients) {
    if (!$endpoint.AddressFamily.Equals([Net.Sockets.AddressFamily]::InterNetwork) -and ![Net.Sockets.Socket]::OSSupportsIPv6) { continue }
    $listener = [Net.Sockets.TcpListener]::new($endpoint)
    $listener.ExclusiveAddressUse = $true
    try { $listener.Start() }
    catch {
      throw "Port $Port is already in use or unavailable. Stop the existing server from its own terminal and retry. No existing process was stopped."
    }
    finally { $listener.Stop() }
  }
}

function Read-ReviewHealth {
  try {
    $request = [Net.HttpWebRequest]::Create("http://127.0.0.1:$Port/api/health")
    $request.Proxy = $null
    $request.Timeout = 2500
    $response = $request.GetResponse()
    try {
      $reader = [IO.StreamReader]::new($response.GetResponseStream())
      try { return ($reader.ReadToEnd() | ConvertFrom-Json) }
      finally { $reader.Dispose() }
    }
    finally { $response.Dispose() }
  }
  catch { return $null }
}

function Stop-OwnedServer([Diagnostics.Process]$Process) {
  if (!$Process -or $Process.HasExited) { return }
  if (Test-Path -LiteralPath $lease) { Remove-Item -LiteralPath $lease }
  if (!$Process.WaitForExit(8000)) { throw 'The managed server did not stop. No other process was stopped.' }
}

$revision = Read-Checkout
Assert-FreeReviewPort
$fixtureScript = Join-Path $FixtureRoot 'Start-Repair-Preview.ps1'
$line = Get-Content -LiteralPath $fixtureScript | Where-Object { $_ -match '^\$env:DATABASE_URL=' } | Select-Object -First 1
if (!$line) { throw 'Local sample database configuration not found.' }
$db = $line.Split('=',2)[1].Trim("'").Trim('"')
$uri = [uri]$db
if ($uri.Scheme -notin @('postgres', 'postgresql') -or $uri.Host -ne '127.0.0.1' -or $uri.Port -ne 55482 -or $uri.Query -notmatch '^\?schema=dispatch_board_e2e_repair_auth_preview$') {
  throw 'This review launcher only accepts the isolated loopback sample database.'
}
& (Join-Path $PostgresBin 'pg_isready.exe') -q -h 127.0.0.1 -p 55482 -t 2
if ($LASTEXITCODE) {
  & (Join-Path $PostgresBin 'pg_ctl.exe') -D (Join-Path $FixtureRoot 'pg') -l (Join-Path $FixtureRoot 'postgres.log') -o '-h 127.0.0.1 -p 55482' -w start
  if ($LASTEXITCODE) { throw 'Could not start the isolated sample database.' }
}
$env:DATABASE_URL = $db
$env:NEXT_DIST_DIR = ".next-local-review-$Port"
$env:NEXT_TELEMETRY_DISABLED = '1'
$env:CRON_SECRET = [guid]::NewGuid().ToString('N')
$logRoot = Join-Path $FixtureRoot 'stable-review-logs'
New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
$logId = [guid]::NewGuid().ToString('N').Substring(0,8)
$lease = Join-Path $logRoot "$Port-$logId.lease"
$env:DISPATCH_LOCAL_REVIEW_LEASE = $lease
$preload = (Join-Path $PSScriptRoot 'local-review-lease.cjs').Replace('\','/')
$env:NODE_OPTIONS = "$($env:NODE_OPTIONS) --require `"$preload`"".Trim()
function Refresh-ReviewLease { [IO.File]::WriteAllText($lease, '') }
$server = $null
try {
  while ($true) {
    Assert-FreeReviewPort
    Refresh-ReviewLease
    $env:APP_RELEASE_SHA = $revision.Sha
    $stdout = Join-Path $logRoot "$Port-$logId.stdout.log"
    $stderr = Join-Path $logRoot "$Port-$logId.stderr.log"
    Write-Host "Starting $($revision.Branch) at $($revision.Sha) from $root"
    $server = Start-Process -FilePath $node -WorkingDirectory $root -ArgumentList @('node_modules/next/dist/bin/next','dev','--webpack','--hostname','127.0.0.1','--port',"$Port") -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
      if ($server.HasExited) { throw "The preview exited at startup. See $stderr" }
      Refresh-ReviewLease
      $health = Read-ReviewHealth
      if ($health -and $health.status -eq 'ok' -and $health.revision -eq $revision.Sha) { break }
      Start-Sleep -Milliseconds 500
    } while ($timer.Elapsed.TotalSeconds -lt 90)
    if (!$health -or $health.status -ne 'ok' -or $health.revision -ne $revision.Sha) {
      throw "Could not verify the expected revision and database. See $stdout and $stderr"
    }
    Write-Host "Ready: http://localhost:$Port/vehicles/inventory/units?view=all&query=SYN-WORKLIST"
    Write-Host 'Keep this PowerShell window open. Ctrl+C stops the review server.'
    do {
      Start-Sleep -Seconds 2
      if ($server.HasExited) { throw "The preview stopped. Restart this launcher after checking $stderr" }
      Refresh-ReviewLease
      $nextRevision = Read-Checkout
    } while ($nextRevision.Sha -eq $revision.Sha -and $nextRevision.Branch -eq $revision.Branch)
    Write-Host 'The selected checkout changed. Restarting the preview on the same port.'
    Stop-OwnedServer $server
    $server = $null
    $revision = $nextRevision
  }
}
finally {
  if (Test-Path -LiteralPath $lease) { Remove-Item -LiteralPath $lease }
  Stop-OwnedServer $server
}
