# Automatic update for Windows Task Scheduler. Needs only PowerShell and Node.js
# (no bash, no bun, no app folder from any other program).
#   powershell -NoProfile -ExecutionPolicy Bypass -File auto_update.ps1
#   ... -Full        also run the slow full source crawl (weekly)
#   ... -NoDeploy    build only, do not publish (test run)
# Every step writes to update.log. A failed step is logged and the run continues,
# except the site build: if it fails the deploy is skipped. Exit code 1 on any failure.

param(
  [switch]$Full,
  [switch]$NoDeploy
)

$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root
$log = Join-Path $root "update.log"
$lock = Join-Path $root ".update.lock"
$failures = 0
$locked = $false

function Write-Log([string]$msg) {
  $stamp = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  try {
    Add-Content -Path $log -Value ($stamp + " " + $msg) -Encoding utf8 -ErrorAction Stop
  } catch {
    # Last resort: Windows event log, so a broken update.log is still visible.
    try {
      Write-EventLog -LogName Application -Source "Application" -EventId 9001 `
        -EntryType Warning -Message ("MyLibrary update: " + $msg)
    } catch { }
  }
}

function Test-Node {
  $candidates = @(
    (Join-Path $env:ProgramFiles "nodejs\node.exe"),
    (Join-Path ${env:ProgramFiles(x86)} "nodejs\node.exe"),
    (Join-Path $env:LOCALAPPDATA "Programs\nodejs\node.exe"),
    (Join-Path $env:ProgramFiles "node\node.exe")
  )
  foreach ($c in $candidates) {
    if ($c -and (Test-Path $c)) { return $c }
  }
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}

function Find-Wrangler {
  $dirs = @(
    (Join-Path $env:APPDATA "npm\node_modules\wrangler\bin\wrangler.js"),
    (Join-Path $env:ProgramFiles "nodejs\node_modules\wrangler\bin\wrangler.js")
  )
  foreach ($d in $dirs) { if ($d -and (Test-Path $d)) { return $d } }
  return $null
}

# Runs one command and copies its output into update.log. Returns the exit code.
function Invoke-Step([string]$label, [string]$exe, [string[]]$argv) {
  Write-Log ("== " + $label + " ==")
  $out = & $exe @argv 2>&1
  $code = $LASTEXITCODE
  if ($null -ne $out) {
    $out | ForEach-Object { [string]$_ } |
      Where-Object { $_ -ne "System.Management.Automation.RemoteException" } |
      Add-Content -Path $log -Encoding utf8 -ErrorAction SilentlyContinue
  }
  if ($code -ne 0) {
    Write-Log ("!! FAILED: " + $label + " (exit " + $code + ")")
  }
  return $code
}

try {
  # ---------- single run at a time ----------
  if (Test-Path $lock) {
    $oldPid = 0
    try { $oldPid = [int](Get-Content $lock -ErrorAction Stop | Select-Object -First 1) } catch { }
    $alive = $false
    if ($oldPid -gt 0) {
      $alive = [bool](Get-Process -Id $oldPid -ErrorAction SilentlyContinue)
    }
    if ($alive) {
      Write-Log ("already running (pid " + $oldPid + "), skipped")
      exit 0
    }
    Remove-Item $lock -Force -ErrorAction SilentlyContinue
  }
  Set-Content -Path $lock -Value $PID -Encoding ascii
  $locked = $true

  Write-Log ("===== start (FULL=" + [int]$Full.IsPresent + ", deploy=" + [int](-not $NoDeploy.IsPresent) + ") =====")

  $node = Test-Node
  if (-not $node) {
    Write-Log "!! FAILED: Node.js not found. Install it from https://nodejs.org and run again."
    exit 2
  }
  Write-Log ("node: " + $node)

  # ---------- TMDB key ----------
  if (-not $env:TMDB_KEY) {
    $keyFile = Join-Path $root ".tmdb_key"
    if (Test-Path $keyFile) {
      $env:TMDB_KEY = ((Get-Content $keyFile -Raw) -replace "\s", "")
    }
  }
  $env:TMDB_PROXY = if ($env:TMDB_PROXY) { $env:TMDB_PROXY } else { "" }
  # Node.js honours HTTP(S)_PROXY for fetch when this is set (needed with a local VPN).
  if ($env:TMDB_PROXY) {
    $env:HTTPS_PROXY = $env:TMDB_PROXY
    $env:HTTP_PROXY = $env:TMDB_PROXY
    $env:NODE_USE_ENV_PROXY = "1"
  }
  $env:TMDB_LANG = if ($env:TMDB_LANG) { $env:TMDB_LANG } else { "fa-IR" }

  # ---------- sources ----------
  if ($Full) {
    foreach ($s in @("scrape_zardfilm.js", "scrape_f2mland.js")) {
      if (Test-Path $s) {
        if ((Invoke-Step $s $node @($s)) -ne 0) { $failures++ }
      } else {
        Write-Log ("!! missing script: " + $s)
        $failures++
      }
    }
  } else {
    Write-Log "== full scrape skipped (quick run) =="
  }

  # New posts on zardfilm, found from its sitemaps (fast, runs every time).
  if (Test-Path "refresh_zardfilm.js") {
    if ((Invoke-Step "refresh_zardfilm.js (new zardfilm posts)" $node @("refresh_zardfilm.js")) -ne 0) { $failures++ }
  }

  if ((Invoke-Step "refresh_f2mland.js (new titles, dub/hsub/imdb)" $node @("refresh_f2mland.js")) -ne 0) { $failures++ }

  # A full run also opens posts one by one for covers that the listing does not have.
  $env:POSTER_FETCH_MAX = if ($Full) { "2000" } else { "200" }
  if (Test-Path "enrich_posters.js") {
    if ((Invoke-Step "enrich_posters.js (covers from the source)" $node @("enrich_posters.js")) -ne 0) { $failures++ }
  }

  # ---------- metadata ----------
  # TMDB is blocked on some networks. Probe first, so a blocked network cannot
  # make the enriched scripts hang for hours. Skipped metadata is not a failure.
  $tmdbOk = $false
  if (-not $env:TMDB_KEY) {
    Write-Log "!! no TMDB key in .tmdb_key, metadata skipped"
  } elseif (-not (Test-Path "tmdb_check.js")) {
    Write-Log "!! tmdb_check.js missing, metadata skipped"
  } else {
    $probe = & $node "tmdb_check.js" 2>&1
    Write-Log ("tmdb probe: " + ([string]($probe | Select-Object -Last 1)))
    if ($LASTEXITCODE -eq 0) { $tmdbOk = $true }
  }
  if ($tmdbOk) {
    foreach ($s in @("enrich_tmdb.js", "backfill_region.js", "enrich_trending.js")) {
      if (Test-Path $s) {
        if ((Invoke-Step $s $node @($s)) -ne 0) { $failures++ }
      }
    }
  } else {
    Write-Log "== tmdb enrichment skipped (api not reachable) =="
  }

  # ---------- build (must pass before deploy) ----------
  $buildCode = Invoke-Step "build_site.js" $node @("build_site.js")
  if ($buildCode -ne 0) {
    $failures++
    Write-Log "!! build failed, deploy skipped"
  } elseif ($NoDeploy) {
    Write-Log "== deploy skipped (-NoDeploy) =="
  } else {
    $wrangler = Find-Wrangler
    if (-not $wrangler) {
      Write-Log "!! FAILED: wrangler not found. Run: npm install -g wrangler"
      $failures++
    } else {
      if ((Invoke-Step "deploy" $node @($wrangler, "pages", "deploy", "site", "--project-name", "mylib-site")) -ne 0) {
        $failures++
      }
    }
  }

} catch {
  Write-Log ("!! FAILED: unexpected error: " + $_.Exception.Message)
  if ($_.InvocationInfo -and $_.InvocationInfo.ScriptLineNumber) {
    Write-Log ("!! at line " + $_.InvocationInfo.ScriptLineNumber)
  }
  $failures++
} finally {
  Write-Log ("===== end (full=" + [int]$Full.IsPresent + ", failures=" + $failures + ") =====")
  # keep the log small
  try {
    $lines = Get-Content $log -ErrorAction Stop
    if ($lines.Count -gt 8000) {
      $lines | Select-Object -Last 6000 | Set-Content $log -Encoding utf8
    }
  } catch { }
  if ($locked) { Remove-Item $lock -Force -ErrorAction SilentlyContinue }
}

if ($failures -gt 0) { exit 1 }
exit 0
