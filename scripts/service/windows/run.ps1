<#
.SYNOPSIS
  Supervisor for the gemini-bridge scheduled task. Runs launch.js, restarts it
  on exit, and keeps all output in <LogDir>\bridge.log (rotated at 10 MB).
#>
param(
  [string]$Node,
  [string]$Repo,
  [string]$LogDir
)

$ErrorActionPreference = 'Continue'
$env:BRIDGE_NO_REPL = '1'

if (-not $Repo) {
  $Repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\..')).Path
}
if (-not $Node) {
  $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($nodeCommand) {
    $Node = $nodeCommand.Source
  }
}
if (-not $LogDir) {
  $LogDir = Join-Path $env:LOCALAPPDATA 'gemini-bridge\logs'
}
if (-not $Node) {
  throw 'node executable not found; pass -Node explicitly'
}

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$log = Join-Path $LogDir 'bridge.log'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
function Write-LogLine([string]$Text) {
  [System.IO.File]::AppendAllText($log, $Text + "`r`n", $utf8NoBom)
}

$mutex = New-Object System.Threading.Mutex($false, 'Local\GeminiBridgeSupervisor')
$owned = $false
try {
  $owned = $mutex.WaitOne(0)
}
catch [System.Threading.AbandonedMutexException] {
  $owned = $true
}
if (-not $owned) {
  exit 0
}

try {
  while ($true) {
    if (Test-Path -LiteralPath $log) {
      $logLength = (Get-Item -LiteralPath $log).Length
      if ($logLength -gt 10MB) {
        Move-Item -LiteralPath $log -Destination (Join-Path $LogDir 'bridge.log.1') -Force
      }
    }

    $startedAt = Get-Date -Format o
    Write-LogLine "[$startedAt] [service] supervisor starting gemini-bridge node=$Node repo=$Repo"

    # Let cmd.exe do the redirection: PowerShell 5.1's *>> writes UTF-16 and
    # wraps node's stderr lines as error records. The argument string is
    # passed verbatim; /s strips only the outermost quotes.
    $launchJs = Join-Path $Repo 'scripts\service\launch.js'
    $cmdArgs = '/d /s /c ""' + $Node + '" "' + $launchJs + '" >> "' + $log + '" 2>&1"'
    $proc = Start-Process -FilePath $env:ComSpec -ArgumentList $cmdArgs -WorkingDirectory $Repo -NoNewWindow -Wait -PassThru
    $exitCode = $proc.ExitCode

    $exitedAt = Get-Date -Format o
    Write-LogLine "[$exitedAt] [service] gemini-bridge exited with code $exitCode, restarting in 5s"
    Start-Sleep 5
  }
}
finally {
  if ($owned) {
    $mutex.ReleaseMutex()
  }
  $mutex.Dispose()
}
