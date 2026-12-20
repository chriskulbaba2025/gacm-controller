# Canonical PowerShell 5.1 owner-sign-and-run entrypoint for one frozen local batch.
# All JavaScript is passed by file path; never use node -e or inline JavaScript here.
param(
  [Parameter(Mandatory=$true)][string]$Plan,
  [string]$ApprovalExpiresAtUtc,
  [switch]$RehearseOnly
)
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
if($p.project -notmatch '^[a-z][a-z0-9-]{2,63}$' -or
   $p.batchId -notmatch '^[A-Za-z0-9._-]{3,120}$' -or
   $p.projectAttachmentDigest -notmatch '^[a-f0-9]{64}$' -or
   $p.maxProviderSpendUsd -ne 0 -or $p.businessDispatch -or $p.standingAuthority){
  throw 'SIGNED_LOCAL_ATTACHED_BATCH_REQUIRED'
}
if($p.approval.authorityRecord -notmatch '^[A-Za-z0-9._-]{1,120}$'){throw 'INVALID_APPROVAL_IDENTITY'}
$approval=Join-Path $Authority ('approvals\'+$p.approval.authorityRecord+'.json')
$proof=Join-Path $Authority ('proof\BATCH-'+$p.batchId)
if(Test-Path -LiteralPath $approval -PathType Leaf){throw 'EXISTING_OWNER_APPROVAL_DO_NOT_RESIGN'}
if(Test-Path -LiteralPath $proof){throw 'EXISTING_BATCH_PROOF_DO_NOT_REPLAY'}
$beforePlan=(Get-FileHash -LiteralPath $Plan -Algorithm SHA256).Hash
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
 $signArgs=@('--import','tsx','scripts/owner-sign-batch.mjs',
   '--plan',$Plan,'--approval',$approval,
   '--private-key',(Join-Path $Authority 'keys\owner-private.pem'),
   '--public-key',(Join-Path $Authority 'keys\owner-public.pem'))
 if([string]$p.maxDurationSeconds -ceq 'UNTIL_OUTCOME_V1'){
  # By default the signer reuses the expiry of the validated readiness receipt.
  if($PSBoundParameters.ContainsKey('ApprovalExpiresAtUtc')){
   if([string]::IsNullOrWhiteSpace($ApprovalExpiresAtUtc)){throw 'EXPLICIT_OWNER_APPROVAL_EXPIRY_UTC_REQUIRED'}
   $signArgs+=@('--expires-at',$ApprovalExpiresAtUtc)
  }
 }else{
  if($PSBoundParameters.ContainsKey('ApprovalExpiresAtUtc')){throw 'UNEXPECTED_APPROVAL_EXPIRY_FOR_TIMED_PLAN'}
  $signArgs+=@('--expiry-buffer-seconds','1800')
 }
 if($RehearseOnly){
  $signArgs+=@('--rehearse-only')
  & node @signArgs
  $code=$LASTEXITCODE
  if($code -ne 0){throw "OWNER_LAUNCH_REHEARSAL_FAILED_$code"}
  $afterPlan=(Get-FileHash -LiteralPath $Plan -Algorithm SHA256).Hash
  if($afterPlan -ne $beforePlan){throw 'OWNER_LAUNCH_REHEARSAL_CHANGED_FROZEN_PLAN'}
  if(Test-Path -LiteralPath $approval){throw 'OWNER_LAUNCH_REHEARSAL_CREATED_SIGNATURE'}
  if(Test-Path -LiteralPath $proof){throw 'OWNER_LAUNCH_REHEARSAL_CONSUMED_ATTEMPT'}
  Write-Output 'OWNER_LAUNCH_REHEARSAL_PASS_NO_SIGNATURE_NO_ATTEMPT_PLAN_UNCHANGED'
  return
 }
 & node @signArgs
 $code=$LASTEXITCODE
 if($code -ne 0){throw "OWNER_SIGNING_HOLD_OR_FAIL_$code"}
 & (Join-Path $PSScriptRoot 'run-signed-project.ps1') -Plan $Plan
 $code=$LASTEXITCODE
 if($code -ne 0){throw "SIGNED_PROJECT_BATCH_HOLD_OR_FAIL_$code"}
}finally{
 Pop-Location
 foreach($name in $old.Keys){[Environment]::SetEnvironmentVariable($name,$old[$name],'Process')}
}
