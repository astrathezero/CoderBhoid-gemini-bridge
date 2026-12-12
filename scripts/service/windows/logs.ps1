<#
.SYNOPSIS
  Follows the gemini-bridge supervisor log.
#>

$ErrorActionPreference = 'Continue'

$dataDir = Join-Path $env:LOCALAPPDATA 'gemini-bridge'
$logDir = Join-Path $dataDir 'logs'
$logFile = Join-Path $logDir 'bridge.log'

New-Item -ItemType Directory -Force -Path $logDir | Out-Null
if (-not (Test-Path -LiteralPath $logFile)) {
  New-Item -ItemType File -Force -Path $logFile | Out-Null
}

Get-Content -LiteralPath $logFile -Wait -Tail 100
