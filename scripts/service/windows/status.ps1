<#
.SYNOPSIS
  Reports gemini-bridge scheduled-task status. Exit 0 if healthy, 3 otherwise.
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

$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
$taskState = 'NotFound'
$lastRunTime = ''
$lastTaskResult = ''
if ($task) {
  $taskState = $task.State.ToString()
  $taskInfo = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($taskInfo) {
    $lastRunTime = $taskInfo.LastRunTime
    $lastTaskResult = $taskInfo.LastTaskResult
  }
}

$supervisorPids = @()
$supervisors = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($runPs1) })
foreach ($procInfo in $supervisors) {
  $supervisorPids += [int]$procInfo.ProcessId
}

$nodePids = @()
$nodes = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($launchJs) })
foreach ($procInfo in $nodes) {
  $nodePids += [int]$procInfo.ProcessId
}

$answering = $false
try {
  $null = Invoke-RestMethod -Uri "http://127.0.0.1:$port/v1/models" -TimeoutSec 2 -ErrorAction Stop
  $answering = $true
}
catch {
  $answering = $false
}

Write-Host "TaskName: $TaskName"
Write-Host "State: $taskState"
Write-Host "LastRunTime: $lastRunTime"
Write-Host "LastTaskResult: $lastTaskResult"
Write-Host "SupervisorPids: $($supervisorPids -join ', ')"
Write-Host "NodePids: $($nodePids -join ', ')"
Write-Host "Env file: $envFile"
Write-Host "/v1/models answering: $answering (http://127.0.0.1:$port/v1/models)"
Write-Host "--- $logFile (last 10 lines) ---"
if (Test-Path -LiteralPath $logFile) {
  Get-Content -LiteralPath $logFile -Tail 10
}
else {
  Write-Host '(log file missing)'
}

if ($task -and $taskState -eq 'Running' -and $nodePids.Count -gt 0 -and $answering) {
  exit 0
}
exit 3
