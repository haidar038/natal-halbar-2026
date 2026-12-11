# Local helper: snapshot a project (or one row variant) at given times.
#   powershell -File tools/snap.ps1 -Project bumper-acara [-Row 04_penyerahan-diakona-ibu-janda] -At 4,11 -Out <dir>
param(
  [Parameter(Mandatory = $true)][string]$Project,
  [string]$Row = '',
  [string]$At = '4',
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$cli = Join-Path $repo '.kiro\skills\hyperframes\scripts\plugin-cli.mjs'
Push-Location (Join-Path $repo $Project)
try {
  $target = '.'
  if ($Row) {
    node (Join-Path $repo 'tools\ci-rows.mjs') variant $Project $Row | Out-Null
    $target = "_variant-$Row.html"
  }
  foreach ($t in $At.Split(',')) {
    node $cli --cli-version 0.10.33 snapshot $target --at $t --no-end --keep -o $Out 2>&1 | Out-Null
  }
  Get-ChildItem $Out | Select-Object Name, Length | Out-String
} finally {
  # A second root composition in the project makes lint fail: never leave the variant behind.
  if ($Row) { Remove-Item "_variant-$Row.html" -ErrorAction SilentlyContinue }
  Pop-Location
}
