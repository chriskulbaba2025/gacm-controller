param(
  [Parameter(Mandatory = $true)][string]$CandidatePath,
  [Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-fA-F]{40}$')][string]$ExpectedSha,
  [string]$ResultsPath
)

$ErrorActionPreference = 'Stop'
$CandidatePath = (Resolve-Path -LiteralPath $CandidatePath).Path
$ExpectedSha = $ExpectedSha.ToLowerInvariant()
if (-not $ResultsPath) {
  $ResultsPath = Join-Path $env:USERPROFILE "Downloads\CHARTER-WINDOWS-QUALIFICATION-$ExpectedSha"
}
New-Item -ItemType Directory -Path $ResultsPath -Force | Out-Null
$ResultsPath = (Resolve-Path -LiteralPath $ResultsPath).Path

function Invoke-LoggedCommand([string]$Name, [string]$Executable, [string[]]$Arguments, [string]$WorkingDirectory) {
  $log = Join-Path $ResultsPath ($Name + '.log')
  Push-Location $WorkingDirectory
  $previousPreference = $ErrorActionPreference
  try {
    # Windows PowerShell 5.1 turns successful native stderr (for example
    # Node's SQLite experimental warning) into a terminating PowerShell error.
    # Capture both streams and trust the process exit code instead.
    $ErrorActionPreference = 'Continue'
    & $Executable @Arguments *>&1 | Tee-Object -FilePath $log | Out-Null
    $exitCode = $LASTEXITCODE
    [IO.File]::WriteAllText($log, [IO.File]::ReadAllText($log), [Text.UTF8Encoding]::new($false))
  } finally {
    $ErrorActionPreference = $previousPreference
    Pop-Location
  }
  Write-Host ("{0}: exit {1}" -f $Name,$exitCode)
  return [pscustomobject]@{ name = $Name; exitCode = $exitCode; log = $log }
}

$head = (& git -C $CandidatePath rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0) { throw 'PREFLIGHT_FAIL: git could not read candidate HEAD.' }
if ($head -ne $ExpectedSha) { throw "PREFLIGHT_FAIL: expected $ExpectedSha, observed $head." }
$dirty = @(& git -C $CandidatePath status --porcelain=v1)
if ($LASTEXITCODE -ne 0) { throw 'PREFLIGHT_FAIL: git status failed.' }
if ($dirty.Count -gt 0) { throw "PREFLIGHT_FAIL: candidate worktree is dirty: $($dirty -join '; ')" }
if (-not (Test-Path -LiteralPath (Join-Path $CandidatePath 'node_modules'))) {
  throw 'PREFLIGHT_FAIL: node_modules is missing; install dependencies in a separately reviewed setup step.'
}

$nodeVersion = (& node --version).Trim()
if ($LASTEXITCODE -ne 0) { throw 'PREFLIGHT_FAIL: node is unavailable.' }
$nodeExe = (Get-Command node -CommandType Application -ErrorAction Stop).Source
$npmCandidates = @((Join-Path (Split-Path $nodeExe -Parent) 'node_modules\npm\bin\npm-cli.js'), $env:npm_execpath)
$npmCli = $npmCandidates | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
if (!$npmCli) { throw 'PREFLIGHT_FAIL: canonical Windows npm CLI unavailable.' }
$env:npm_execpath = $npmCli
$npmVersion = (& $nodeExe $npmCli --version).Trim()
if ($LASTEXITCODE -ne 0) { throw 'PREFLIGHT_FAIL: npm is unavailable.' }
$gitVersion = (& git --version).Trim()
$envInfo = [ordered]@{
  platform = [System.Runtime.InteropServices.RuntimeInformation]::OSDescription
  powershell = $PSVersionTable.PSVersion.ToString()
  node = $nodeVersion
  npm = $npmVersion
  npmCli = $npmCli
  npmCliSha256 = (Get-FileHash -LiteralPath $npmCli -Algorithm SHA256).Hash
  git = $gitVersion
  candidateSha = $head
  candidatePath = $CandidatePath
  startedAt = (Get-Date).ToString('o')
}
[IO.File]::WriteAllText((Join-Path $ResultsPath 'environment.json'), ($envInfo | ConvertTo-Json -Depth 5), [Text.UTF8Encoding]::new($false))

$results = [System.Collections.Generic.List[object]]::new()
$results.Add((Invoke-LoggedCommand 'typecheck' $nodeExe @($npmCli, 'run', 'typecheck') $CandidatePath))
$testFiles = @(Get-ChildItem -LiteralPath (Join-Path $CandidatePath 'src') -Filter '*selftest.ts' -File | Sort-Object Name)
# The frozen candidate Git tree is the canonical inventory, not a stale exact count.
$trackedTests = @(& git -C $CandidatePath ls-files -- 'src/*selftest.ts' | Sort-Object)
if ($LASTEXITCODE -ne 0) { throw 'PREFLIGHT_FAIL: tracked selftest inventory unavailable.' }
$actualTests = @($testFiles | ForEach-Object { 'src/' + $_.Name } | Sort-Object)
if ($trackedTests.Count -lt 43 -or $trackedTests.Count -ne $actualTests.Count -or (Compare-Object -ReferenceObject $trackedTests -DifferenceObject $actualTests -CaseSensitive)) {
  throw 'PREFLIGHT_FAIL: frozen tracked selftest inventory and physical test files disagree.'
}
foreach ($testFile in $testFiles) {
  $name = [IO.Path]::GetFileNameWithoutExtension($testFile.Name)
  $relative = 'src/' + $testFile.Name
  # These existing fixture suites inject inert children. Match the CI guard.
  $previousCli = $env:PRYSM_GACM_CODEX_CLI_JS
  try {
    if ($name -in @('prysm-candidate-binding-selftest','integrated-launch-selftest')) {
      $env:PRYSM_GACM_CODEX_CLI_JS = $nodeExe
    }
    $results.Add((Invoke-LoggedCommand $name $nodeExe @('--import', 'tsx', $relative) $CandidatePath))
  } finally {
    $env:PRYSM_GACM_CODEX_CLI_JS = $previousCli
  }
}

$postHead = (& git -C $CandidatePath rev-parse HEAD).Trim()
$postDirty = @(& git -C $CandidatePath status --porcelain=v1)
$allPassed = (@($results | Where-Object { $_.exitCode -ne 0 }).Count -eq 0)
$cleanAfter = ($postHead -eq $ExpectedSha -and $postDirty.Count -eq 0)
$summary = [ordered]@{
  candidateSha = $ExpectedSha
  observedPostRunSha = $postHead
  testCount = $testFiles.Count
  testInventory = $trackedTests
  typecheck = $results[0]
  passed = @($results | Where-Object { $_.exitCode -eq 0 }).Count
  failed = @($results | Where-Object { $_.exitCode -ne 0 }).Count
  cleanAfterRun = $cleanAfter
  overall = if ($allPassed -and $cleanAfter) { 'PASS' } else { 'FAIL' }
  results = @($results)
  finishedAt = (Get-Date).ToString('o')
}
[IO.File]::WriteAllText((Join-Path $ResultsPath 'summary.json'), ($summary | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))
$summary | ConvertTo-Json -Depth 8
if (-not $cleanAfter) { throw 'QUALIFICATION_FAIL: candidate identity or clean status changed during tests.' }
if (-not $allPassed) { exit 1 }
