<#
.SYNOPSIS
  BY AI one-command desktop update.

.DESCRIPTION
  Builds the desktop app from the current source, stops any running BY AI
  processes (ONLY "BY AI.exe" — never anything else, never BY HOMIE),
  refreshes the installed copy in the user's Programs folder, and relaunches.

  User data (conversations, pairing, settings) lives in
  %APPDATA%\BY AI and is NEVER touched.

  Usage (from the project root):
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\update-desktop.ps1

.EXAMPLE
  npm run desktop:update
#>
$ErrorActionPreference = 'Stop'

$projectRoot = $PSScriptRoot | Split-Path -Parent
$desktopDir = Join-Path $projectRoot 'apps\desktop'
$unpacked = Join-Path $desktopDir 'release\win-unpacked'
$installDir = Join-Path $env:LOCALAPPDATA 'Programs\BY AI'

Write-Host 'BY AI desktop update'
Write-Host '--------------------'

# 1) Build (bundle + unpacked package; no NSIS, no network needed).
Write-Host '[1/4] Building desktop app...'
Push-Location $desktopDir
try {
  node scripts/build.mjs
  if ($LASTEXITCODE -ne 0) { throw 'desktop build (bundles) failed' }
  npx electron-builder --dir --publish never
  if ($LASTEXITCODE -ne 0) { throw 'electron-builder --dir failed' }
}
finally {
  Pop-Location
}
if (-not (Test-Path (Join-Path $unpacked 'BY AI.exe'))) {
  throw 'Build output missing: release\win-unpacked\BY AI.exe'
}

# 2) Stop ONLY running BY AI processes (by exact image name). BY HOMIE and
#    everything else on this machine are never touched.
Write-Host '[2/4] Stopping running BY AI copies...'
$procs = Get-Process -Name 'BY AI' -ErrorAction SilentlyContinue
if ($procs) {
  foreach ($p in $procs) {
    try { Stop-Process -Id $p.Id -Force -ErrorAction Stop; Write-Host ("  stopped PID " + $p.Id) } catch { }
  }
  Start-Sleep -Seconds 2
} else {
  Write-Host '  none running'
}

# 3) Refresh the installed copy. Robocopy /MIR exits 0-7 on success.
Write-Host '[3/4] Refreshing installed app...'
robocopy $unpacked $installDir /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
$rc = $LASTEXITCODE
if ($rc -ge 8) { throw "robocopy failed with exit code $rc" }
Write-Host ("  updated " + $installDir)

# 4) Relaunch, detached from this console.
Write-Host '[4/4] Launching BY AI...'
Start-Process -FilePath (Join-Path $installDir 'BY AI.exe')

$asar = Get-Item (Join-Path $installDir 'resources\app.asar') -ErrorAction SilentlyContinue
Write-Host ''
Write-Host ('DONE. Installed build is now dated ' + $(if ($asar) { $asar.LastWriteTime } else { 'unknown' }) + '.')
Write-Host 'Check BY AI → Settings → Advanced → Diagnostics → IDENTITY for the BUILD line.'
