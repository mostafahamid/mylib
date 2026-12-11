# Registers the two Windows scheduled tasks that keep the library fresh.
# Runs on its own: needs only PowerShell and Node.js.
#   powershell -NoProfile -ExecutionPolicy Bypass -File register_tasks.ps1
#   MyLibraryDailyUpdate    every day 10:00  quick refresh + deploy
#   MyLibraryWeeklyCrawl    Sunday 04:00     full source crawl + deploy
# If a run is missed (computer off), it starts when the computer is back.

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$exe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
if (-not (Test-Path $exe)) { $exe = "powershell.exe" }

function Register-UpdateTask([string]$name, [string]$description, [string]$time, [string[]]$days, [string]$extra) {
  # The task only starts the worker and exits, so closing a console or a logoff
  # cannot stop the run before the deploy is finished.
  $script = '"' + (Join-Path $root "start_update.ps1") + '"' + $extra
  $action = New-ScheduledTaskAction -Execute $exe `
    -Argument ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ' + $script) `
    -WorkingDirectory $root
  $trigger = if ($days) {
    New-ScheduledTaskTrigger -Weekly -DaysOfWeek $days -At $time
  } else {
    New-ScheduledTaskTrigger -Daily -At $time
  }
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Hours 6) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings `
    -Description $description -Force | Out-Null
  $info = Get-ScheduledTask -TaskName $name | Get-ScheduledTaskInfo
  Write-Host ($name + " registered, next run: " + $info.NextRunTime)
}

Register-UpdateTask "MyLibraryDailyUpdate" "Quick source refresh: new titles, rebuild, deploy" "10:00" $null ""
Register-UpdateTask "MyLibraryWeeklyCrawl" "Full source crawl: all sitemaps, rebuild, deploy" "04:00" @("Sunday") " -Full"
