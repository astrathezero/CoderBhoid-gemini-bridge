<#
.SYNOPSIS
  Removes the gemini-bridge scheduled task and any leftover bridge processes.
  Logs and the env file are kept. Idempotent.
#>
param(
  [string]$TaskName = 'GeminiBridge'
)

$ErrorActionPreference = 'Continue'

$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\..')).Path
$runPs1 = Join-Path $repo 'scripts\service\windows\run.ps1'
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

$existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existingTask) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
}
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue

# Kill leftover processes: supervisor (run.ps1) first, then the node child
# (launch.js), so the supervisor cannot restart node while we stop it.
$supervisors = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($runPs1) })
foreach ($procInfo in $supervisors) {
  Stop-Process -Id $procInfo.ProcessId -Force -ErrorAction SilentlyContinue
}
$nodes = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($launchJs) })
foreach ($procInfo in $nodes) {
  Stop-Process -Id $procInfo.ProcessId -Force -ErrorAction SilentlyContinue
}

Write-Host "removed scheduled task '$TaskName' (if it existed)"
Write-Host "kept logs in: $logDir (log file: $logFile)"
Write-Host "kept env file at: $envFile"
