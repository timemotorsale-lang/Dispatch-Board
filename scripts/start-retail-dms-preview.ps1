param([switch]$VerifyOnly, [switch]$Build)
$ErrorActionPreference = "Stop"
$preview = Join-Path $PSScriptRoot "start-retail-dms-preview.mjs"
$options = @()
if ($VerifyOnly) { $options += "--verify-only" }
if ($Build) { $options += "--build" }
& node $preview @options
exit $LASTEXITCODE