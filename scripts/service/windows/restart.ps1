<#
.SYNOPSIS
  Restarts gemini-bridge by killing only the node child (launch.js); the
  run.ps1 supervisor notices and starts it again. Waits for /v1/models.
#>
param(
  [string]$TaskName = 'GeminiBridge'
)

$ErrorActionPreference = 'Continue'

$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\..')).Path
$launchJs = Join-Path $repo 'scripts\service\launch.js'

$dataDir = Join-Path $env:LOCALAPPDATA 'gemini-bridge'
$logDir = Join-Path $dataDir 'logs'
$logFile = Join-Path $logDir 'bridge.log'

if ($env:GEMINI_BRIDGE_ENV_FILE) {
  $envFile = $env:GEMINI_BRIDGE_ENV_FILE
}
else {
  $envFile = Join-Path $env:APPDATA 'gemini-bridge\service.env'
}

$port = 8765
if (Test-Path -LiteralPath $envFile) {
  foreach ($line in (Get-Content -LiteralPath $envFile)) {
    if ($line -match '^\s*(export\s+)?PORT\s*=\s*(.+?)\s*$') {
      $raw = $Matches[2].Trim()
      if ($raw.Length -ge 2 -and (($raw.StartsWith('"') -and $raw.EndsWith('"')) -or ($raw.StartsWith("'") -and $raw.EndsWith("'")))) {
        $raw = $raw.Substring(1, $raw.Length - 2)
      }
      $parsed = 0
      if ([int]::TryParse($raw, [ref]$parsed)) {
        $port = $parsed
      }
    }
  }
}

$nodes = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($launchJs) })
if ($nodes.Count -eq 0) {
  Write-Host "error: no gemini-bridge node (launch.js) process found for task '$TaskName'; is the service installed and running?"
  exit 1
}
foreach ($procInfo in $nodes) {
  Stop-Process -Id $procInfo.ProcessId -Force -ErrorAction SilentlyContinue
}

$deadline = (Get-Date).AddSeconds(20)
$healthy = $false
while ((Get-Date) -lt $deadline) {
  try {
    $null = Invoke-RestMethod -Uri "http://127.0.0.1:$port/v1/models" -TimeoutSec 2 -ErrorAction Stop
    $healthy = $true
    break
  }
  catch {
    Start-Sleep -Seconds 1
  }
}

if ($healthy) {
  Write-Host "OK gemini-bridge service restarted (task=$TaskName port=$port url=http://127.0.0.1:$port/v1/models)"
}
else {
  Write-Host "error: gemini-bridge did not answer http://127.0.0.1:$port/v1/models within 20s"
  Write-Host "--- $logFile (last 30 lines) ---"
  if (Test-Path -LiteralPath $logFile) {
    Get-Content -LiteralPath $logFile -Tail 30
  }
  else {
    Write-Host '(log file missing)'
  }
  exit 1
}
