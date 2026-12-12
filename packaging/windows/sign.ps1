# Signs files with a code-signing certificate given as a base64 PFX in the environment
# (repository secrets WINDOWS_SIGN_PFX_BASE64 / WINDOWS_SIGN_PFX_PASSWORD). Never store a
# certificate in the repository. Not exercised by CI unless the secrets exist.
param([Parameter(Mandatory)][string[]]$Files)
$ErrorActionPreference = 'Stop'
$signtool = Get-ChildItem 'C:\Program Files (x86)\Windows Kits\10\bin\*\x64\signtool.exe' | Sort-Object FullName -Descending | Select-Object -First 1
if (-not $signtool) { throw 'signtool.exe not found' }
$pfx = Join-Path $env:RUNNER_TEMP 'codesign.pfx'
[IO.File]::WriteAllBytes($pfx, [Convert]::FromBase64String($env:SIGN_PFX_BASE64))
try {
  foreach ($f in $Files) {
    & $signtool.FullName sign /f $pfx /p $env:SIGN_PFX_PASSWORD /fd sha256 /tr http://timestamp.digicert.com /td sha256 $f
    if ($LASTEXITCODE -ne 0) { throw "signing failed: $f" }
  }
} finally { Remove-Item $pfx -Force -ErrorAction SilentlyContinue }
