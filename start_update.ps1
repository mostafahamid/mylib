# Starts the library update in a separate process, then exits at once.
# A process created by Win32_Process has no console and is not in the task's job
# object, so closing the task window does not stop the update.
#   powershell -NoProfile -ExecutionPolicy Bypass -File start_update.ps1
#   ... -Full       also run the slow full source crawl
#   ... -NoDeploy   build only, do not publish

param(
  [switch]$Full,
  [switch]$NoDeploy
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$log = Join-Path $root "update.log"
$worker = Join-Path $root "auto_update.ps1"

function Write-Log([string]$msg) {
  $stamp = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  Add-Content -Path $log -Value ($stamp + " " + $msg) -Encoding utf8
}

if (-not (Test-Path $worker)) {
  Write-Log "!! FAILED: auto_update.ps1 not found"
  exit 2
}

$ps = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
if (-not (Test-Path $ps)) { $ps = "powershell.exe" }

$argList = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$worker`""
if ($Full) { $argList += " -Full" }
if ($NoDeploy) { $argList += " -NoDeploy" }
$cmd = "`"$ps`" " + $argList

# Win32_Process.Create detaches the worker from this console and from the
# scheduled task, so the update keeps going until the deploy is finished.
try {
  $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
    CommandLine      = $cmd
    CurrentDirectory = $root
  }
  if ($res.ReturnValue -ne 0) {
    Write-Log ("!! FAILED: could not start the update (code " + $res.ReturnValue + ")")
    exit 1
  }
  Write-Log ("update started in the background (pid " + $res.ProcessId + ", full=" + [int]$Full.IsPresent + ")")
  exit 0
} catch {
  Write-Log ("!! FAILED: could not start the update: " + $_.Exception.Message)
  exit 1
}
