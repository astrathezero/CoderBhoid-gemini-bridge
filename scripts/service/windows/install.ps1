<#
.SYNOPSIS
  Installs the gemini-bridge per-user scheduled task (no admin, no NSSM).
  Runs at logon as the current user via conhost --headless + run.ps1 (supervisor).
#>
param(
  [string]$TaskName = 'GeminiBridge',
  [switch]$Force
)

$ErrorActionPreference = 'Stop'

function Get-EnvFilePort {
  param(
    [string]$Path,
    [int]$DefaultPort = 8765
  )
  $result = $DefaultPort
  if (-not (Test-Path -LiteralPath $Path)) {
    return $result
  }
  foreach ($line in (Get-Content -LiteralPath $Path)) {
    if ($line -match '^\s*(export\s+)?PORT\s*=\s*(.+?)\s*$') {
      $raw = $Matches[2].Trim()
      if ($raw.Length -ge 2 -and (($raw.StartsWith('"') -and $raw.EndsWith('"')) -or ($raw.StartsWith("'") -and $raw.EndsWith("'")))) {
        $raw = $raw.Substring(1, $raw.Length - 2)
      }
      $parsed = 0
      if ([int]::TryParse($raw, [ref]$parsed)) {
        $result = $parsed
      }
    }
  }
  return $result
}

function Stop-LeftoverProcesses {
  param(
    [string]$LaunchJs,
    [string]$RunPs1
  )
  # Supervisor (run.ps1) first, so it cannot restart node while we stop it.
  $supervisors = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($RunPs1) })
  foreach ($procInfo in $supervisors) {
    Stop-Process -Id $procInfo.ProcessId -Force -ErrorAction SilentlyContinue
  }
  $nodes = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($LaunchJs) })
  foreach ($procInfo in $nodes) {
    Stop-Process -Id $procInfo.ProcessId -Force -ErrorAction SilentlyContinue
  }
}

$node = (Get-Command node.exe -ErrorAction Stop).Source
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
$port = Get-EnvFilePort -Path $envFile -DefaultPort 8765

# Port check: like macOS, never steal/kill a foreign listener unless -Force.
$ownedPids = @()
$taskProcesses = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and ($_.CommandLine.Contains($launchJs) -or $_.CommandLine.Contains($runPs1)) })
foreach ($procInfo in $taskProcesses) {
  $ownedPids += [int]$procInfo.ProcessId
}

$listeners = @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
foreach ($listener in $listeners) {
  $listeningPid = [int]$listener.OwningProcess
  if ($ownedPids -contains $listeningPid) {
    continue
  }
  $listeningProcess = Get-Process -Id $listeningPid -ErrorAction SilentlyContinue
  $listeningName = 'unknown'
  if ($listeningProcess) {
    $listeningName = $listeningProcess.ProcessName
  }
  if ($Force) {
    Write-Host "warning: port $port already listening pid=$listeningPid process=$listeningName; continuing because -Force was given"
    continue
  }
  Write-Host "error: port $port already listening pid=$listeningPid process=$listeningName"
  Write-Host 'error: stop it first, or re-run install with -Force'
  exit 1
}

New-Item -ItemType Directory -Force -Path $logDir | Out-Null
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $envFile) | Out-Null
if (-not (Test-Path -LiteralPath $envFile)) {
  Copy-Item -LiteralPath (Join-Path $repo 'scripts\service\service.env.example') -Destination $envFile
  Write-Host "created example env file at $envFile"
}

$argumentString = '--headless powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $runPs1 + '" -Node "' + $node + '" -Repo "' + $repo + '" -LogDir "' + $logDir + '"'
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument $argumentString -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -Hidden

$existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existingTask) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Stop-LeftoverProcesses -LaunchJs $launchJs -RunPs1 $runPs1
  Start-Sleep -Seconds 1
}

Register-ScheduledTask -TaskName $TaskName -TaskPath '\' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'gemini-bridge background service (per-user)' -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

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
  Write-Host "OK gemini-bridge service running (task=$TaskName port=$port url=http://127.0.0.1:$port/v1/models)"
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
