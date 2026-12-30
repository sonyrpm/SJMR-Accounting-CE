# Real script checks with temporary fake process/service functions. No Windows service is touched.
$ErrorActionPreference = 'Stop'
$tokens=$null;$errors=$null
$scriptPath=Join-Path $PSScriptRoot 'stop-all.ps1'
$text=Get-Content -LiteralPath $scriptPath -Raw
[void][Management.Automation.Language.Parser]::ParseFile($scriptPath,[ref]$tokens,[ref]$errors)
if($errors.Count){throw($errors|Out-String)}
$function=$text.Substring($text.IndexOf('function Our-Processes'),$text.IndexOf('function Stop-Service-Safely')-$text.IndexOf('function Our-Processes'))
$Roots=@('C:\SJMR');$SkipProcessId=4321
function Inside([string]$path){return $path.StartsWith('C:\SJMR\',[StringComparison]::OrdinalIgnoreCase)}
function Get-CimInstance {
  @(
    [pscustomobject]@{ProcessId=4321;Name='SJMR-Accounting-Updater.exe';ExecutablePath='C:\SJMR\updates\SJMR-Accounting-Updater.exe'},
    [pscustomobject]@{ProcessId=4322;Name='SJMR-Accounting-Updater.exe';ExecutablePath='C:\SJMR\updates\other.exe'},
    [pscustomobject]@{ProcessId=4323;Name='node.exe';ExecutablePath='C:\outside\node.exe'}
  )
}
function Get-Process { throw 'No module inspection expected for outside process' }
. ([scriptblock]::Create($function))
$actual=@(Our-Processes)
if($actual.Count -ne 1 -or $actual[0].ProcessId -ne 4322){throw 'The exact setup PID was not protected'}
$SkipProcessId=0
if(@(Our-Processes).Count -ne 2){throw 'A broad exe-name exclusion was added'}
Write-Output 'PASS: exact setup PID, not an exe-name exclusion'

# A pre-isolation updater launches NSIS inside the install tree. Killing its
# bootstrap parent with taskkill /T would also kill the protected child setup.
function Get-CimInstance {
  @(
    [pscustomobject]@{ProcessId=4321;ParentProcessId=4319;ExecutablePath='C:\Temp\ns123\Au_.exe'},
    [pscustomobject]@{ProcessId=4319;ParentProcessId=4318;ExecutablePath='C:\SJMR\updates\SJMR-Accounting-Setup-old.exe'},
    [pscustomobject]@{ProcessId=4318;ParentProcessId=4000;ExecutablePath='C:\SJMR\node.exe'},
    [pscustomobject]@{ProcessId=4322;ParentProcessId=4000;ExecutablePath='C:\SJMR\updates\SJMR-Accounting-Setup-other.exe'}
  )
}
$SkipProcessId=4321
$actual=@(Our-Processes)
if (($actual.ProcessId | Sort-Object) -join ',' -ne '4318,4322') { throw 'Legacy setup bootstrap must survive while the old app and unrelated setups are stopped' }
Write-Output 'PASS: legacy setup bootstrap ancestor survives; app and unrelated setup do not'
$SkipProcessId=0
if (@(Our-Processes).Count -ne 3) { throw 'Without a setup PID no ancestor protection may apply' }

# Exercise the real fallback too: never kill an old app ancestor's entire tree.
$SkipProcessId=4321
$script:rows=@(Get-CimInstance)
$script:kills=@()
function Get-CimInstance { return $script:rows }
function Stop-Process { param($Id,$ErrorAction,[switch]$Force) }
function Start-Sleep { param($Seconds,$Milliseconds) }
function Say { param($Text) }
function taskkill.exe {
  $script:kills += ,@($args)
  $index=[array]::IndexOf($args,'/PID')
  $targetId=[int]$args[$index+1]
  $script:rows=@($script:rows | Where-Object { $_.ProcessId -ne $targetId })
}
$Never=@();$KillTimeoutSec=0
$killFunction=$text.Substring($text.IndexOf('function Kill-All'),$text.IndexOf('function Locked-Files')-$text.IndexOf('function Kill-All'))
. ([scriptblock]::Create($killFunction))
$left=@(Kill-All)
if($left.Count){throw 'Old application did not stop'}
$ancestorKill=@($script:kills | Where-Object { $_ -contains 4318 })
$otherKill=@($script:kills | Where-Object { $_ -contains 4322 })
if($ancestorKill.Count -ne 1 -or $ancestorKill[0] -contains '/T'){throw 'Old app ancestor was tree-killed'}
if($otherKill.Count -ne 1 -or $otherKill[0] -notcontains '/T'){throw 'Unrelated process tree cleanup was lost'}
Write-Output 'PASS: installer ancestor fallback stops only the old app, not its installer children'

# Check a real replacement, retain its original file, and leave unlisted programs alone.
$lockFunction=$text.Substring($text.IndexOf('function Read-LockTargets'),$text.IndexOf('function Write-Blocked')-$text.IndexOf('function Read-LockTargets'))
. ([scriptblock]::Create($lockFunction))
$InstallDir = Join-Path ([IO.Path]::GetTempPath()) ('sjmr-lock-audit-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($InstallDir)
try {
  $SetupPath = Join-Path $InstallDir 'current-setup.exe'
  $replace = Join-Path $InstallDir 'replace.dll'
  $lockedProgram = Join-Path $InstallDir 'locked.exe'
  $unlisted = Join-Path $InstallDir 'old-setup.exe'
  $LockList = Join-Path $InstallDir 'planned.txt'
  foreach ($file in @($SetupPath, $replace, $lockedProgram, $unlisted)) { [IO.File]::WriteAllText($file, $file) }
  # A blocked destination reproduces a failed rename on both Windows and Linux.
  [IO.File]::WriteAllText($lockedProgram + '.sjmr-lockcheck', 'blocked')
  [IO.File]::WriteAllText($unlisted + '.sjmr-lockcheck', 'unlisted')
  [IO.File]::WriteAllLines($LockList, @('current-setup.exe', 'replace.dll', 'locked.exe', 'new.node'))
  $targets = @(Read-LockTargets)
  if ($targets.Count -ne 3 -or $targets -contains $SetupPath) { throw 'The exact running setup must be excluded.' }
  $locked = @(Locked-Files $targets)
  if ($locked.Count -ne 1 -or $locked[0] -ne $lockedProgram) { throw 'Only a blocked, planned file should be reported.' }
  if ([IO.File]::ReadAllText($replace) -ne $replace) { throw 'The probe must leave the original file in place.' }
  if ([IO.File]::ReadAllText($unlisted + '.sjmr-lockcheck') -ne 'unlisted') { throw 'An unlisted file was probed.' }
  [IO.File]::Delete($lockedProgram + '.sjmr-lockcheck')
  if (@(Locked-Files $locked).Count) { throw 'Retry did not clear the lock.' }
  foreach ($unsafe in @('..\outside.exe', 'books\protected.exe', 'C:\outside.exe')) {
    [IO.File]::WriteAllLines($LockList, @($unsafe))
    $refused = $false
    try { [void](Read-LockTargets) } catch { $refused = $true }
    if (-not $refused) { throw 'Unsafe path was accepted.' }
  }
  Write-Output 'PASS: only planned files are probed; running setup, books, and outside paths are excluded'
} finally {
  [IO.Directory]::Delete($InstallDir, $true)
}

$work = Join-Path ([IO.Path]::GetTempPath()) ('sjmr-stop-all-test-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
function Get-Service {
  param($Name, $ErrorAction)
  $svc = [pscustomobject]@{ Status = $script:pgStatus }
  $svc | Add-Member -MemberType ScriptMethod -Name WaitForStatus -Value { param($Status, $Timeout) if ($script:startFails) { throw 'mock start timeout' } }
  $svc | Add-Member -MemberType ScriptMethod -Name Refresh -Value { $this.Status = $script:pgStatus }
  return $svc
}
function Start-Service { param($Name, $ErrorAction) if ($script:startFails) { throw 'mock start denied' }; $script:pgStatus = 'Running' }
$script:scScript = @'
param([string[]]$scArgs)
'mock sc ' + ($scArgs -join ' ')
'@
$product = $text.Replace('& sc.exe @a 2>&1', '& ([scriptblock]::Create($script:scScript)) @a 2>&1')
# Invoke a child PowerShell with this fake service wrapper loaded before the real script.
# This isolates the nested scope and keeps the script's actual exit code.
$child = (Microsoft.PowerShell.Management\Get-Process -Id $PID).Path
$init = @'
function Get-Service {
  param($Name, $ErrorAction)
  $svc = [pscustomobject]@{ Status = $env:SJMR_TEST_STATUS }
  $svc | Add-Member -MemberType ScriptMethod -Name WaitForStatus -Value { param($Status, $Timeout) if ($env:SJMR_TEST_FAIL -eq 'yes') { throw 'mock start timeout' } }
  $svc | Add-Member -MemberType ScriptMethod -Name Refresh -Value { $this.Status = $env:SJMR_TEST_STATUS }
  return $svc
}
function Get-CimInstance { param($ClassName, $Filter, $ErrorAction) if ($env:SJMR_TEST_OWNER -ne 'missing') { [pscustomobject]@{PathName=($env:SJMR_TEST_OWNER+'\pgsql\bin\pg_ctl.exe runservice')} } }
function Start-Service { param($Name, $ErrorAction) if ($env:SJMR_TEST_FAIL -eq 'yes') { throw 'mock start denied' }; $env:SJMR_TEST_STATUS = 'Running' }
$body = Get-Content -LiteralPath $env:SJMR_TEST_SCRIPT -Raw
$body = $body.Replace('& sc.exe @a 2>&1', '& ([scriptblock]::Create($env:SJMR_TEST_SC)) @a 2>&1')
& ([scriptblock]::Create($body))
'@
try {
  $state = Join-Path $work 'state.json'
  [IO.File]::WriteAllText($state, '{"serviceSeen":false,"wasRunning":false,"startMode":"","finished":false,"pgWasRunning":true}')
  $env:SJMR_TEST_SCRIPT = $scriptPath
  $env:SJMR_TEST_SC = $script:scScript
  $env:SJMR_TEST_STATUS = 'Stopped'; $env:SJMR_TEST_FAIL = 'yes'
  & $child -NoProfile -Command $init Finish 'C:\SJMR' $state | Out-Null
  if ($LASTEXITCODE -ne 6) { throw 'A failed database restore returned success' }
  $saved = Get-Content -LiteralPath $state -Raw | ConvertFrom-Json
  if ($saved.pgFinished) { throw 'A failed database restore was marked finished' }
  Write-Output 'PASS: database restore failure is nonzero and remains retryable'
  $env:SJMR_TEST_FAIL = 'no'
  $output = & $child -NoProfile -Command $init Finish 'C:\SJMR' $state 2>&1
  if ($LASTEXITCODE -ne 0) { throw ('A good database restore failed: ' + ($output | Out-String)) }
  $saved = Get-Content -LiteralPath $state -Raw | ConvertFrom-Json
  if (-not $saved.pgFinished) { throw 'The running database was not marked restored' }
  Write-Output 'PASS: database success is marked only after Running'
  # Successful manual reinstall must repair a service already stopped before setup.
  foreach ($owner in @('C:\SJMR', 'C:\Other', 'missing')) {
    [IO.File]::WriteAllText($state, '{"serviceSeen":false,"finished":false,"pgWasRunning":false}')
    $env:SJMR_TEST_STATUS = 'Stopped'; $env:SJMR_TEST_OWNER = $owner
    $output = & $child -NoProfile -Command $init Finish 'C:\SJMR' $state -EnsurePostgresRunning 2>&1
    if ($LASTEXITCODE -ne 0) { throw ('Successful setup recovery failed: ' + ($output | Out-String)) }
    $saved = Get-Content -LiteralPath $state -Raw | ConvertFrom-Json
    if (($owner -eq 'C:\SJMR') -ne [bool]$saved.pgFinished) { throw 'Successful setup must start only its own installed PostgreSQL service' }
  }
  [IO.File]::WriteAllText($state, '{"serviceSeen":false,"finished":false,"pgWasRunning":false}')
  $env:SJMR_TEST_OWNER = 'C:\SJMR'; $env:SJMR_TEST_FAIL = 'yes'
  & $child -NoProfile -Command $init Finish 'C:\SJMR' $state -EnsurePostgresRunning | Out-Null
  if ($LASTEXITCODE -ne 6) { throw 'Manual recovery must report a startup failure' }
  $saved = Get-Content -LiteralPath $state -Raw | ConvertFrom-Json
  if ($saved.pgFinished) { throw 'Failed manual recovery marked finished' }
  $env:SJMR_TEST_FAIL = 'no'
  & $child -NoProfile -Command $init Finish 'C:\SJMR' $state | Out-Null
  if ((Get-Content -LiteralPath $state -Raw | ConvertFrom-Json).pgFinished) { throw 'Cancellation must preserve an originally stopped service' }
  Write-Output 'PASS: manual setup repairs stopped owned service; other installs, absent services and cancellation stay unchanged'

} finally {
  Remove-Item Env:\SJMR_TEST_SCRIPT,Env:\SJMR_TEST_SC,Env:\SJMR_TEST_STATUS,Env:\SJMR_TEST_FAIL,Env:\SJMR_TEST_OWNER -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $work -Recurse -Force
}
