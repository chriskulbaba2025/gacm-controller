/** Local native CLI: one signed approval runs the whole bounded sequence. */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {runApprovedBatch,inspectSharedMaintenance,inspectAttachedBatchProject,runNextScheduledProduct,continuationReadinessCurrent} from './batch-live.js';
import {type BatchPlan} from './batch-coordinator.js';
import {batchProjectConfig} from './config.js';
import {batchProofLocation,buildReliabilityStatus,loadBoundBatchState} from './batch-proof.js';
import type {SchedulePolicy} from './product-scheduling.js';
import {lstat} from 'node:fs/promises';
import {frozenDigest} from './batch-coordinator.js';
import {projectConfig} from './config.js';
import {batchLeaseStatus} from './execution-lock.js';
import {resolveContinuation,type ContinuationDecision} from './continuation.js';
import {parseExecutorBlockedReason} from './executor-failure.js';
import {batchDeadlineMs} from './execution-timing.js';

/** Status-first continuation from CURRENT native state. Read-only. */
export async function inspectContinuation(plan:BatchPlan,confirmRecovery?:string):Promise<ContinuationDecision>{
 batchProjectConfig(plan.project,plan);
 const {proofDirectory}=batchProofLocation(plan.project,plan.batchId);
 const proofExists=await lstat(proofDirectory).then(()=>true,(e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return false;throw e;});
 let state=null,stateError:string|undefined;
 try{state=await loadBoundBatchState(plan.project,plan.batchId);}catch(e){stateError=e instanceof Error?e.message:String(e);}
 const lease=await batchLeaseStatus(projectConfig('gacm').proofRoot,plan.batchId);
 const readinessCurrent=state?.phase==='HOLD'&&state.reason==='BLOCKED:READINESS_RECEIPT_INVALID'&&!state.inFlight
  ?await continuationReadinessCurrent(plan):undefined;
 return resolveContinuation({planDigest:frozenDigest(plan),proofExists,state,stateError,lease,confirmRecovery,readinessCurrent});
}

async function main(){
 const [verb,arg1,arg2]=process.argv.slice(2);
 if(verb==='prepare'){
  const root=process.env.GACM_TRUSTED_AUTHORITY_ROOT;
  if(!arg1||!arg2||process.argv.length!==5||!root)throw Error('Usage: batch:prepare -- <absolute-input-directory> <new-absolute-output-directory> with trusted authority root configured');
  const {stageNativePreparation}=await import('./plan-preparation.js');
  process.stdout.write(JSON.stringify(await stageNativePreparation(arg1,arg2,root),null,2)+'\n');
  return;
 }
 if(verb==='run'){
  // Usage: run <absolute-plan.json> [--confirm-recovery <CLASS>]  (Charter E: governed recovery)
  const args=process.argv.slice(4),progress=args.includes("--progress");
  const rest=args.filter(x=>x!=="--progress");
  if(args.filter(x=>x==="--progress").length>1)throw Error("DUPLICATE_PROGRESS_FLAG");
  const preserved=rest[0]==='--verify-preserved';
  if(!arg1||(rest.length&&(rest.length!==2||(preserved?!/^[a-f0-9]{64}$/.test(rest[1]):rest[0]!=='--confirm-recovery'||!/^[A-Z_]{3,60}$/.test(rest[1])))))
   throw Error('Usage: npm run batch:run -- <absolute-batch-plan.json> [--confirm-recovery <CLASS> | --verify-preserved <state-sha256>]');
  if(!path.isAbsolute(arg1))throw Error('BATCH_PLAN_PATH_MUST_BE_ABSOLUTE');
  const p=JSON.parse(await readFile(arg1,'utf8')) as BatchPlan;
  if(!p||typeof p.batchId!=='string'||typeof p.project!=='string')
   throw Error('INVALID_BATCH_PLAN');
  const s=await runApprovedBatch(p,undefined,{verifyPreserved:preserved?rest[1]:undefined,confirmRecovery:preserved?undefined:rest[1],onProgress:progress?e=>{const label="["+e.phase+"] "+p.project+" | "+e.batchId+" | "+e.trancheId+" | "+e.accepted+"/"+e.total+" accepted";const detail=e.phase==="PASS"?(e.nextTrancheId?" | next: "+e.nextTrancheId+" (pending admission)":" | all tranches accepted"):e.phase==="RUNNING"?" | attempt "+e.attempt:" | "+JSON.stringify(e.reason);process.stdout.write(label+detail+"\n");}:undefined});
  process.stdout.write(JSON.stringify({batchId:s.batchId,phase:s.phase,
   accepted:s.accepted.map(x=>x.trancheId),trancheIndex:s.trancheIndex,
   executions:s.executionCount,executionsRemaining:Math.max(0,p.maxExecutions-s.executionCount),providerSpendUsd:s.actualSpendUsd,reason:s.reason??null,nextAction:s.phase==="COMPLETE"?"NONE":"INSPECT_NATIVE_STATUS",proofDirectory:batchProofLocation(p.project,p.batchId).proofDirectory},null,2)+'\n');
  if(s.phase!=='COMPLETE')process.exitCode=2;
  return;
 }
 if(verb==='reconcile-preserved'){
  // One exact historical reconciliation; records UNKNOWN and never launches.
  if(!arg1||arg2||process.argv.length!==4)throw Error('Usage: batch:reconcile-preserved -- SITE-FACTORY-ARCHITECTURE-COMPLETION-002');
  const root=process.env.GACM_TRUSTED_AUTHORITY_ROOT;
  if(!root)throw Error('GACM_TRUSTED_AUTHORITY_ROOT_REQUIRED');
  const {reconcileUnknownEffectPreserved}=await import('./historical-effect-reconciliation.js');
  process.stdout.write(JSON.stringify(await reconcileUnknownEffectPreserved(root,arg1),null,2)+'\n');
  return;
 }
 if(verb==='continuation'){
  // Usage: continuation <absolute-registered-plan.json> [--confirm-recovery <CLASS>]
  const rest=process.argv.slice(4);
  if(!arg1||!path.isAbsolute(arg1))throw Error('Usage: tsx src/batch-cli.ts continuation <absolute-plan.json> [--confirm-recovery <CLASS>]');
  let confirm:string|undefined;
  if(rest.length){if(rest.length!==2||rest[0]!=='--confirm-recovery'||!/^[A-Z_]{3,60}$/.test(rest[1]))throw Error('INVALID_CONTINUATION_ARGUMENTS');confirm=rest[1];}
  const p=JSON.parse(await readFile(arg1,'utf8')) as BatchPlan;
  if(!p||typeof p.batchId!=='string'||typeof p.project!=='string')throw Error('INVALID_BATCH_PLAN');
  const decision=await inspectContinuation(p,confirm);
  process.stdout.write(JSON.stringify({batchId:p.batchId,project:p.project,...decision},null,2)+'\n');
  if(!decision.launcherAllowed)process.exitCode=3;
  return;
 }
 if(verb==='schedule-next'){
  if(!arg1||arg2||!path.isAbsolute(arg1))throw Error('Usage: tsx src/batch-cli.ts schedule-next <absolute-schedule.json>');
  const input=JSON.parse(await readFile(arg1,'utf8')) as {plans:string[];policy?:SchedulePolicy};
  if(!Array.isArray(input.plans)||input.plans.length!==3||input.plans.some(x=>typeof x!=='string'||!path.isAbsolute(x)))throw Error('EXACT_ABSOLUTE_PRODUCT_PLANS_REQUIRED');
  const plans=await Promise.all(input.plans.map(async f=>JSON.parse(await readFile(f,'utf8')) as BatchPlan));
  const result=await runNextScheduledProduct(plans,input.policy);
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
  if(result.decision.action!=='DISPATCH'||result.state?.phase!=='COMPLETE')process.exitCode=2;
  return;
 }
 if(verb==='status'){
  if(!arg1||!arg2|| !/^[A-Za-z0-9._-]{3,120}$/.test(arg2))
   throw Error('Usage: npm run batch:status -- <prysm|gacm|sandbox> <batch-id>');
  batchProjectConfig(arg1);
  const s=await loadBoundBatchState(arg1,arg2);
  if(!s){process.stdout.write(JSON.stringify({batchId:arg2,state:'NOT_FOUND'},null,2)+'\n');return;}
  const {proofDirectory}=batchProofLocation(arg1,arg2);
  const plan=JSON.parse(await readFile(path.join(proofDirectory,'frozen-plan.json'),'utf8')) as BatchPlan;
  const current=plan.tranches[s.trancheIndex]?.id??null;
  const reason=s.reason??'';
  // Executor holds are classified by their own evidence-based class first, so
  // substrings such as AUTHORITY/VERIFICATION inside a class name cannot misroute them.
  const executor=parseExecutorBlockedReason(reason);
  const reasonClass=executor?'EXECUTOR_'+executor.failureClass:reason.includes('AUTHORITY')?'AUTHORITY':reason.includes('BUDGET')?'BUDGET':
   reason.includes('UNKNOWN')||reason.includes('UNRESOLVED')?'UNKNOWN':
   reason.includes('VERIFICATION')||reason.includes('INFRASTRUCTURE')?'INFRASTRUCTURE':
   s.phase==='FAIL'?'PRODUCT_DEFECT':s.phase==='HOLD'?'HOLD':'NONE';
  const continuation=await inspectContinuation(plan);
  const nextAllowedAction=s.phase==='COMPLETE'||s.phase==='FAIL'?'NONE':
   executor?continuation.nextAction:
   reasonClass==='AUTHORITY'?'OWNER_AUTHORIZATION_REQUIRED':
   reasonClass==='INFRASTRUCTURE'?'RETRY_VERIFICATION':
   reasonClass==='UNKNOWN'?'HOLD':'REVIEW_STATUS';
  const deadline=batchDeadlineMs(plan.maxDurationSeconds,s.startedAt);
  const projection=buildReliabilityStatus({batchId:s.batchId,
   originalObjective:plan.originalObjective??plan.tranches[0]?.objective??'',phase:s.phase,
   totalCheckpoints:plan.tranches.length,acceptedCheckpointIds:s.accepted.map(x=>x.trancheId),
   currentCheckpointId:current,candidateDigest:s.lastCandidate?.changeDigest??'',executionCount:s.executionCount,
   maxExecutions:plan.maxExecutions,currentAttempts:current?(s.attempts[current]??0):0,
   maxAttempts:current?(plan.tranches[s.trancheIndex]?.maxAttempts??0):0,
   reasonClass,reason,nextAllowedAction,
   deadline:deadline===null?null:new Date(deadline).toISOString(),
   evidenceRefs:s.accepted.flatMap(x=>x.evidenceRefs)});
  process.stdout.write(JSON.stringify({...s,...projection,continuation},null,2)+'\n');
  return;
 }
 if(verb==='release-qualify-hosting'){
  if(!arg1||arg2)throw Error('Usage: release-qualify-hosting <unsigned-publish-request.json>');
  const {qualifyHosting}=await import('./release-native.js');
  const result=await qualifyHosting(JSON.parse(await readFile(arg1,'utf8')));
  console.log(JSON.stringify(result,null,2));
  return;
 }
 if(verb==='release-review'||verb==='release-sign'||verb==='release-run'){
  const {reviewRelease,signReviewedRelease,executeRelease}=await import('./release-native.js');
  if(!arg1)throw Error('Usage: release-review or release-run <request.json>; release-sign <request.json> <decision digest> <expiry UTC>');
  const request=JSON.parse(await readFile(arg1,'utf8'));
  const result=verb==='release-review'?await reviewRelease(request):verb==='release-run'?await executeRelease(request):
   await signReviewedRelease(request,arg2??'',process.argv[5]??'');
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
  return;
 }
 if(verb==='release-reconcile'){
  const {reconcileRelease}=await import('./release-native.js');
  if(!arg1||!arg2)throw Error('Usage: release-reconcile <project> <release-id>');
  const result=await reconcileRelease(arg1,arg2);
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
  if(result.status==='HOLD')process.exitCode=2;
  return;
 }
 if(verb==='governance-sync'){
  const {syncGovernance}=await import('./governance-sync.js');
  const [repo,approved,staged,mode]=process.argv.slice(3);
  if(!repo||!approved||!staged||mode!==undefined&&mode!=='--apply')throw Error('Usage: governance-sync <clean governance checkout> <approved commit> <prepared snapshot> [--apply]');
  const result=await syncGovernance(repo,approved,staged,mode==='--apply');
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
  return;
 }
 if(verb==='vercel-link-status'||verb==='vercel-link-record'||verb==='vercel-hosted-settle'){
  const {inspectVercelLinkedProject,recordVercelLinkedProject,settleVercelLinkedProject}=await import('./vercel-linked-native.js');
  if(!arg1||!arg2)throw Error('Usage: vercel-link-status|vercel-link-record <project> <production-branch>; vercel-hosted-settle <project> <production-branch> <expected-commit> <expected-domain> <prior-observation-digest>');
  const result=verb==='vercel-link-status'?await inspectVercelLinkedProject(arg1,arg2):verb==='vercel-link-record'?await recordVercelLinkedProject(arg1,arg2):
   await settleVercelLinkedProject(arg1,arg2,process.argv[5]??'',process.argv[6]??'',process.argv[7]??'');
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
  if(result.status!=='PASS')process.exitCode=2;
  return;
 }
 if(verb==='maintenance-status'){
  const status=await inspectSharedMaintenance();
  process.stdout.write(JSON.stringify(status,null,2)+'\n');
  if(!status.current)process.exitCode=2;
  return;
 }
 if(verb==='attach-info'){
  if(!arg1)throw Error('Usage: npm run project:attachment:info -- <project-id> [branch]');
  process.stdout.write(JSON.stringify(await inspectAttachedBatchProject(arg1,arg2),null,2)+'\n');
  return;
 }
 throw Error('Usage: batch:run -- <absolute-plan.json>, batch:status -- <project> <batch-id>, or project:attachment:info -- <project-id> [branch]');
}
main().catch(error=>{process.stderr.write('GACM_BATCH_HOLD: '+(error instanceof Error?error.message:String(error))+'\n');
 process.exitCode=2;});
