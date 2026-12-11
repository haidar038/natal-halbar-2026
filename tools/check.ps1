# Local helper: run `hyperframes check` on one project and print a short summary.
#   powershell -File tools/check.ps1 -Project bumper-acara
param([Parameter(Mandatory = $true)][string]$Project)
$repo = Split-Path -Parent $PSScriptRoot
$cli = Join-Path $repo '.kiro\skills\hyperframes\scripts\plugin-cli.mjs'
$tmp = Join-Path $env:TEMP "hf-check-$Project.json"
Push-Location (Join-Path $repo $Project)
try {
  $p = Start-Process -FilePath node -ArgumentList @("`"$cli`"", '--cli-version', '0.10.33', 'check', '--json') -NoNewWindow -PassThru -RedirectStandardOutput $tmp -RedirectStandardError "$tmp.err"
  # Not -Wait: that also waits for the warm-check daemon `check` leaves behind.
  $p.WaitForExit()
} finally {
  Pop-Location
}
$j = Get-Content $tmp -Raw -Encoding UTF8 | ConvertFrom-Json
"== $Project ok=$($j.ok) (exit $($p.ExitCode))"
foreach ($s in 'lint', 'runtime', 'layout', 'contrast', 'motion') {
  $x = $j.$s
  if (-not $x) { continue }
  "$s errors=$($x.errorCount) warnings=$($x.warningCount)"
  foreach ($f in $x.findings) {
    $line = "  $($f.severity) $($f.code) $($f.selector) $($f.message)"
    if ($line.Length -gt 240) { $line = $line.Substring(0, 240) }
    $line
  }
}
