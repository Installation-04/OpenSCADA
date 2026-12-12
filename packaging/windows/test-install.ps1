# CI test of a Windows installer (server or station): silent install, service, login, update
# keeps the configuration, uninstall keeps the data. Needs an elevated PowerShell.
param(
  [Parameter(Mandatory)][string]$Installer,
  [int]$Port = 18080,
  [string]$Dir = 'C:\OpenSCADA-ci',
  [switch]$ExpectClient
)
$ErrorActionPreference = 'Stop'
$pd = Join-Path $env:ProgramData 'OpenSCADA'
$base = "http://127.0.0.1:$Port"
$log = Join-Path $env:RUNNER_TEMP 'openscada-install.log'

function Step($m) { Write-Host "`n=== $m" }
function Fail($m) { throw "FAILED: $m" }
function Wait-Health {
  for ($i = 0; $i -lt 45; $i++) {
    try {
      $r = Invoke-WebRequest -UseBasicParsing "$base/healthz" -TimeoutSec 3
      if ($r.StatusCode -eq 200) { return }
    } catch {}
    Start-Sleep -Seconds 2
  }
  Fail "no healthy server on $base"
}
function Install {
  $p = Start-Process $Installer -Wait -PassThru -ArgumentList @(
    '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/DIR=$Dir", "/PORT=$Port", "/LOG=$log")
  if ($p.ExitCode -ne 0) { Fail "installer exit code $($p.ExitCode)" }
}
function Service { Get-CimInstance Win32_Service -Filter "Name='OpenSCADA'" }
function Wait-Running {
  # The service manager may still report START_PENDING right after the installer returns.
  for ($i = 0; $i -lt 30; $i++) {
    $s = Service
    if ($s -and $s.State -eq 'Running') { return $s }
    Start-Sleep -Seconds 1
  }
  Fail "service state $((Service).State) (expected Running)"
}
function Login($user, $pw) {
  $body = @{ username = $user; password = $pw } | ConvertTo-Json
  Invoke-WebRequest -UseBasicParsing "$base/api/v1/auth/login" -Method Post -Body $body `
    -ContentType 'application/json' -Headers @{ Origin = $base }
}

try {
  Step 'clean state (CI only: a previous test run leaves ProgramData behind on purpose)'
  if (Test-Path $pd) { Remove-Item $pd -Recurse -Force }
  Step 'install'
  Install
  if (-not (Service)) { Fail 'service OpenSCADA not registered' }
  $svc = Wait-Running
  if ($svc.StartMode -ne 'Auto') { Fail "start mode $($svc.StartMode)" }
  if ($svc.StartName -notmatch 'LocalService') { Fail "service account $($svc.StartName)" }
  Wait-Health
  Write-Host 'service running as' $svc.StartName

  Step 'web UI and login enforcement'
  $ui = Invoke-WebRequest -UseBasicParsing "$base/"
  if ($ui.Content -notmatch 'id="root"') { Fail 'web UI not served' }
  try { Invoke-WebRequest -UseBasicParsing "$base/api/v1/tags" | Out-Null; Fail 'tags readable without login' }
  catch { if ($_.Exception.Message -like 'FAILED*') { throw } ; if ($_.Exception.Response.StatusCode.value__ -ne 401) { Fail "expected 401, got $($_.Exception.Response.StatusCode)" } }

  Step 'administrator created from the command line (service account must read the file)'
  $pw = 'ci install test password 1'
  $pw | & "$Dir\openscada.cmd" user add "$pd\project" ci-admin --role admin --password-stdin
  if ($LASTEXITCODE -ne 0) { Fail "user add exit code $LASTEXITCODE" }
  Start-Sleep -Seconds 2
  $r = Login 'ci-admin' $pw
  if ($r.StatusCode -ne 200) { Fail "login status $($r.StatusCode)" }

  Step 'local edits that an update must keep'
  Set-Content (Join-Path $pd 'project\marker.txt') 'keep me'
  Add-Content (Join-Path $pd 'project\openscada.yaml') "`n# local edit"
  $yamlBefore = Get-FileHash (Join-Path $pd 'project\openscada.yaml')

  Step 'update (same installer over the existing installation)'
  Install
  Wait-Running | Out-Null
  Wait-Health
  if ((Get-FileHash (Join-Path $pd 'project\openscada.yaml')).Hash -ne $yamlBefore.Hash) { Fail 'project file overwritten by the update' }
  if (-not (Test-Path (Join-Path $pd 'project\marker.txt'))) { Fail 'marker lost by the update' }
  $r = Login 'ci-admin' $pw
  if ($r.StatusCode -ne 200) { Fail 'user lost by the update' }

  Step 'logs'
  if (-not (Get-ChildItem (Join-Path $pd 'logs') -ErrorAction SilentlyContinue)) { Fail 'no log files in ProgramData\OpenSCADA\logs' }

  if ($ExpectClient) {
    Step 'client component (station installer)'
    $exe = Get-ChildItem 'C:\Program Files', 'C:\Program Files (x86)', "$env:LOCALAPPDATA" -Recurse -Filter 'openscada-client.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $exe) { Fail 'openscada-client.exe not installed' }
    Write-Host 'client at' $exe.FullName
  }

  Step 'uninstall'
  $u = Start-Process "$Dir\unins000.exe" -Wait -PassThru -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'
  if ($u.ExitCode -ne 0) { Fail "uninstaller exit code $($u.ExitCode)" }
  Start-Sleep -Seconds 3
  if (Service) { Fail 'service still registered after uninstall' }
  if (Test-Path "$Dir\node\node.exe") { Fail 'program files left behind' }
  if (-not (Test-Path (Join-Path $pd 'project\marker.txt'))) { Fail 'uninstall removed the project' }
  Write-Host "`nALL CHECKS PASSED"
}
catch {
  Write-Host "`n$_"
  Write-Host '--- installer log (tail)'
  if (Test-Path $log) { Get-Content $log -Tail 60 }
  Write-Host '--- service logs'
  Get-ChildItem (Join-Path $pd 'logs') -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "## $($_.Name)"; Get-Content $_.FullName -Tail 40 }
  exit 1
}
