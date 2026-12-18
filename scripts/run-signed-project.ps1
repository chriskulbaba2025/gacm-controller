# Native operator entrypoint for already signed, isolated local project batches.
# This script neither grants authority nor creates a new orchestrator.
# Status-first (Charter G): current native continuation status is obtained before
# every launch; a consumed, active, complete or unsafe batch is refused here.
param([Parameter(Mandatory=$true)][string]$Plan,[ValidatePattern('^[A-Z_]{3,60}$')][string]$ConfirmRecovery)
$ErrorActionPreference='Stop'
$Authority=Join-Path 'C:\ProgramData' 'OmnipresenceCharter\Authority'
$Controller=Join-Path $Authority 'runtime\controller'
if(!(Test-Path -LiteralPath $Authority -PathType Container) -or !(Test-Path -LiteralPath $Controller -PathType Container)){throw 'PROTECTED_AUTHORITY_UNAVAILABLE_NO_EXECUTION'}
if((Resolve-Path (Split-Path $PSScriptRoot -Parent)).Path -ne (Resolve-Path $Controller).Path){
 throw 'RUN_ONLY_FROM_INSTALLED_PROTECTED_CONTROLLER'
}
if(![IO.Path]::IsPathRooted($Plan)){throw 'ABSOLUTE_REGISTERED_PLAN_REQUIRED'}
$Plan=(Resolve-Path -LiteralPath $Plan).Path
$planDir=(Resolve-Path -LiteralPath (Join-Path $Authority 'plans')).Path
if((Split-Path $Plan -Parent) -ne $planDir){throw 'REGISTERED_PLAN_REQUIRED'}
$p=Get-Content -LiteralPath $Plan -Raw|ConvertFrom-Json
if((Split-Path $Plan -Leaf) -cne ($p.batchId+'.json')){throw 'REGISTERED_PLAN_FILENAME_IDENTITY_MISMATCH'}
if($p.project -notmatch '^[a-z][a-z0-9-]{2,63}$' -or $p.batchId -notmatch '^[A-Za-z0-9._-]{3,120}$' -or $p.projectAttachmentDigest -notmatch '^[a-f0-9]{64}$' -or $p.maxProviderSpendUsd -ne 0 -or $p.businessDispatch -or $p.standingAuthority){throw 'SIGNED_LOCAL_ATTACHED_BATCH_REQUIRED'}
if($p.approval.authorityRecord -notmatch '^[A-Za-z0-9._-]{1,120}$'){throw 'INVALID_APPROVAL_IDENTITY'}
$approval=Join-Path $Authority ('approvals\'+$p.approval.authorityRecord+'.json')
if(!(Test-Path -LiteralPath $approval -PathType Leaf)){throw 'EXISTING_NATIVE_OWNER_SIGNATURE_REQUIRED'}
$vars=@{
 GACM_TRUSTED_AUTHORITY_ROOT=$Authority
 GACM_AUTONOMOUS_PROOF_ROOT=(Join-Path $Authority 'proof')
 GACM_BATCH_APPROVAL_DIR=(Join-Path $Authority 'approvals')
 GACM_BATCH_APPROVER_PUBLIC_KEY_FILE=(Join-Path $Authority 'keys\owner-public.pem')
 GACM_BATCH_APPROVER_PUBLIC_KEY=''
 GACM_BATCH_CONTRACT_DIR=(Join-Path $Authority 'contracts')
 GACM_BATCH_RECIPE_DIR=(Join-Path $Authority 'recipes')
 GACM_CANONICAL_AUTHORITY_FILE=(Join-Path $Authority 'authority\CANONICAL-AUTHORITY.md')
 GIT_TERMINAL_PROMPT='0'
 npm_config_offline='true'
}
$old=@{}
foreach($name in $vars.Keys){$old[$name]=[Environment]::GetEnvironmentVariable($name,'Process')}
Push-Location $Controller
try{
 foreach($name in $vars.Keys){[Environment]::SetEnvironmentVariable($name,$vars[$name],'Process')}
 $statusArgs=@('--import','tsx','src/batch-cli.ts','continuation',$Plan)
 if($ConfirmRecovery){$statusArgs+=@('--confirm-recovery',$ConfirmRecovery)}
 $statusJson=(& node @statusArgs) -join "`n"
 $statusCode=$LASTEXITCODE
 Write-Output $statusJson
 if($statusCode -ne 0){
  $d=$null;try{$d=$statusJson|ConvertFrom-Json}catch{}
  if($d){throw "STATUS_FIRST_LAUNCH_REFUSED:$($d.disposition):$($d.nextAction)"}
  throw "STATUS_FIRST_STATUS_UNAVAILABLE_$statusCode"
 }
 # Admission, signature, currentness, proof/replay, budget and scope are checked
 # by the existing native runner, not by process-list heuristics.
 $runArgs=@('--import','tsx','src/batch-cli.ts','run',$Plan,'--progress')
 if($ConfirmRecovery){$runArgs+=@('--confirm-recovery',$ConfirmRecovery)}
 & node @runArgs
 $code=$LASTEXITCODE
 if($code -ne 0){throw "SIGNED_PROJECT_BATCH_HOLD_OR_FAIL_$code"}
}finally{
 Pop-Location
 foreach($name in $old.Keys){[Environment]::SetEnvironmentVariable($name,$old[$name],'Process')}
}
