import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {BatchCoordinator,JsonBatchStateStore,assertPlan,frozenDigest,type BatchAdapters,type BatchPlan} from './batch-coordinator.js';
import {UNTIL_OUTCOME,batchDeadlineMs,codexTimeoutMs,approvalCoversBatchWindow,approvalExpiryForSigning} from './execution-timing.js';
import {cmd,createOwnerApprovalExpiry} from './batch-live.js';
import {buildNativePreparation} from './plan-preparation.js';

function fixture():BatchPlan {
 const p:BatchPlan={schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId:'deadline-regression',project:'fixture-app',repository:'https://github.com/owner/repo.git',startSha:'a'.repeat(40),approvedBranch:'candidate',model:'gpt-5.6-luna',reasoningEffort:'medium',maxExecutions:4,maxDurationSeconds:UNTIL_OUTCOME,projectAttachmentDigest:'a'.repeat(64),governanceCommit:'b'.repeat(40),governanceDigest:'c'.repeat(64),maxProviderSpendUsd:0,permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,tranches:[1,2].map(i=>({id:'T'+i,objective:'T'+i,verificationContractDigest:String(i).repeat(64),executionRecipeDigest:'f'.repeat(64),allowedPaths:['src/**'],forbiddenPaths:['.env'],maxAttempts:3})),approval:{approverId:'owner',authorityRecord:'deadline-regression',frozenDigest:''}};
 p.approval.frozenDigest=frozenDigest(p);return p;
}

const epoch=Date.parse('2026-12-20T00:00:00.000Z'),day=86400000;
const utc=(ms:number)=>new Date(ms).toISOString();

test('explicit policy bound to digest, only local attached zero-spend Codex',()=>{
 const p=fixture();assertPlan(p);
 const timed={...p,maxDurationSeconds:90};
 assert.notEqual(frozenDigest(timed),p.approval.frozenDigest);
 assert.throws(()=>assertPlan(timed),/INVALID_FROZEN_APPROVAL_DIGEST/);
 for(const invalid of [undefined,null,0,-1,28801,'unlimited',false,Infinity]){
  const x={...p,maxDurationSeconds:invalid} as BatchPlan;
  assert.throws(()=>assertPlan(x),/INVALID_BATCH_BOUNDS/);
 }
 for(const fields of [{maxProviderSpendUsd:1},{maxSessionDurationSeconds:1},
  {projectAttachmentDigest:undefined,governanceCommit:undefined,governanceDigest:undefined}]){
  const x=structuredClone(p);Object.assign(x,fields);x.approval.frozenDigest=frozenDigest(x);
  assert.throws(()=>assertPlan(x),/OUTCOME_EXECUTION_REQUIRES/);
 }
 for(const fields of [{permitsSubagents:true},{permitsProductionMutation:true},{permitsPushMergeDeployPublish:true},{estimatedProviderSpendUsd:1}]){
  const x=structuredClone(p);Object.assign(x,fields);x.approval.frozenDigest=frozenDigest(x);
  assert.throws(()=>assertPlan(x),/UNAUTHORIZED_SIDE_EFFECT_OR_COST/);
 }
});

test('new unsigned native preparation freezes the no-deadline policy before review',()=>{
 const p=fixture();p.approval.frozenDigest='';Reflect.deleteProperty(p,'maxDurationSeconds');
 const verifier={path:path.resolve('fixture.mjs'),sha256:'f'.repeat(64)};
 const prepared=buildNativePreparation(p,verifier,30).plan;
 assert.equal(prepared.maxDurationSeconds,UNTIL_OUTCOME);
 assert.equal(prepared.approval.frozenDigest,frozenDigest(prepared));
 assert.equal(p.maxDurationSeconds,undefined);
 p.approval.frozenDigest='a'.repeat(64);
 assert.throws(()=>buildNativePreparation(p,verifier,30),/INVALID_BATCH_BOUNDS/);
});

test('explicit access expiry is separate from duration and still covers the startup buffer',()=>{
 assert.equal(batchDeadlineMs(UNTIL_OUTCOME,utc(epoch)),null);
 assert.equal(batchDeadlineMs(1,utc(epoch)),epoch+1000);
 assert.throws(()=>batchDeadlineMs(UNTIL_OUTCOME,'invalid'));
 assert.throws(()=>createOwnerApprovalExpiry(UNTIL_OUTCOME,epoch,1800),/EXPLICIT_OWNER/);
 assert.throws(()=>createOwnerApprovalExpiry(UNTIL_OUTCOME,epoch,undefined,'2099-01-01'),/EXPLICIT_OWNER/);
 assert.throws(()=>createOwnerApprovalExpiry(UNTIL_OUTCOME,epoch,undefined,utc(epoch+1800000)),/EXPIRY_MUST_COVER/);
 assert.equal(createOwnerApprovalExpiry(UNTIL_OUTCOME,epoch,undefined,utc(epoch+day)),utc(epoch+day));
 assert.equal(approvalCoversBatchWindow(UNTIL_OUTCOME,utc(epoch+day),utc(epoch)),true);
 assert.equal(approvalCoversBatchWindow(UNTIL_OUTCOME,utc(epoch),utc(epoch)),false);
});

test('real local child emits output and exits normally without scheduling a kill timer',async t=>{
 const timeout=codexTimeoutMs(UNTIL_OUTCOME,undefined,0);
 assert.equal(timeout,null);
 assert.equal(codexTimeoutMs(3600,undefined,3600000),900000);
 assert.equal(codexTimeoutMs(3600,60,4000),4000);
 assert.throws(()=>codexTimeoutMs(3600,60,0),/BATCH_DURATION_LIMIT/);
 const spy=t.mock.method(globalThis,'setTimeout');
 const result=await cmd(process.execPath,['--version'],process.cwd(),timeout);
 assert.equal(result.code,0);assert.equal(result.termination,undefined);
 assert.equal(result.stdout.trim(),process.version);assert.equal(spy.mock.callCount(),0);
 const bounded=await cmd(process.execPath,['--version'],process.cwd(),30000);
 assert.equal(bounded.code,0);assert.equal(spy.mock.callCount(),1);
 assert.equal(spy.mock.calls[0].arguments[1],30000);
});

test('controller legacy telemetry cannot kill a child or set the result',async()=>{
 const source=await readFile(new URL('./core.ts',import.meta.url),'utf8');
 const watchdog=source.slice(source.indexOf('const watchdog ='),source.indexOf('}, 5_000) : null;'));
 assert.match(watchdog,/progress-warning\.json/);
 assert.doesNotMatch(watchdog,/taskkill|\.kill\(|BLOCKED/);
 assert.match(source,/status\.state = classifyGovernedResult\(/);
 assert.match(source,/NATIVE_SIGNED_LAUNCH_CHECKLIST_REQUIRED/);
});

async function harness(t:import('node:test').TestContext,scenario='success'){
 const dir=await mkdtemp(path.join(os.tmpdir(),'charter-outcome-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const plan=fixture(),store=new JsonBatchStateStore(dir);
 let now=epoch+day,current=true;
 const dispatches:string[]=[],checks:string[]=[];
 const candidate={workspaceId:'same',sourceSha:plan.startSha,changeDigest:'a'.repeat(64),changedPaths:[]};
 const adapters:BatchAdapters={
  verifyApproval:async(p,digest)=>({status:current?'PASS':'HOLD',authorityId:p.approval.authorityRecord,digest}),
  preflight:async()=>{now+=day;},
  prepareDispatch:async()=>{if(scenario==='revoked-before')current=false;},
  execute:async(p,tranche,attempt,op,prior,mode)=>{
   now+=day;
   dispatches.push(tranche.id+'/'+attempt+'/'+mode);
   if(scenario==='revoked-after')current=false;
   const blocked=scenario==='login'&&dispatches.length===1;
   return {runId:op,candidate,model:p.model,effort:p.reasoningEffort,status:blocked?'BLOCKED':'EXECUTED',
    failureReason:blocked?'AUTHENTICATION_FAILURE:EXECUTOR_CLI_AUTHENTICATION':undefined,
    actualSpendUsd:scenario==='overspend'?0.01:0};
  },
  verifyCandidateScope:async()=>{},
  reconcileExecutionEffect:async()=>'NO_EFFECT',
  verify:async(p,tranche,receipt)=>{
   now+=day;checks.push(tranche.id);
   if(scenario==='revoked-at-verification')current=false;
   return {status:scenario==='failure'?'FAIL':'PASS',issuerRole:'INDEPENDENT_VERIFIER',runId:receipt.runId,
    changeDigest:receipt.candidate.changeDigest,contractDigest:tranche.verificationContractDigest,
    evidenceRefs:['proof'],defectFamily:'same-family'};
  },
  revalidateAccepted:async(p,state,c)=>({status:'PASS',issuerRole:'INDEPENDENT_VERIFIER',candidateChangeDigest:c.changeDigest,
   acceptedTrancheIds:state.accepted.map(x=>x.trancheId),evidenceRefs:['recheck']})
 };
 const run=(options:{initialStartedAt?:string;confirmRecovery?:string}={})=>
  new BatchCoordinator(adapters,store,()=>new Date(now)).run(plan,options);
 return {run,dispatches,checks,plan,store,adapters};
}

test('clock jumps across admission, work, verification and restart do not stop or replay work',async t=>{
 const {run,dispatches,checks}=await harness(t);
 await assert.rejects(run({initialStartedAt:utc(epoch+2*day)}),/NATIVE_INITIAL_ADMISSION_CLOCK_INVALID/);
 const s=await run({initialStartedAt:utc(epoch)});
 assert.equal(s.phase,'COMPLETE',s.reason??'missing reason');assert.equal(s.startedAt,utc(epoch));
 assert.equal(s.executionCount,2);assert.deepEqual(checks,['T1','T2']);
 assert.equal((await run()).phase,'COMPLETE');assert.equal(dispatches.length,2);
});

test('failure family resets diagnosis at three even across long-running repairs',async t=>{
 const {run,dispatches}=await harness(t,'failure');
 const s=await run();assert.equal(s.reason,'THREE_FAILED_REPAIRS_RESET_DIAGNOSIS_REQUIRED');
 assert.equal(s.familyAttempts['same-family'],3);assert.equal(s.executionCount,3);
 assert.equal((await run()).phase,'HOLD');assert.equal(dispatches.length,3);
});

test('attempt limit and total execution ceiling still stop independently',async t=>{
 for(const trancheOnly of [true,false]){
  const {run,plan}=await harness(t,'failure');
  if(trancheOnly)plan.tranches[0].maxAttempts=1;
  else plan.maxExecutions=2;
  plan.approval.frozenDigest=frozenDigest(plan);
  const s=await run();
  assert.equal(s.reason,trancheOnly?'TRANCHE_REPAIR_BOUND_EXHAUSTED':'BATCH_EXECUTION_BUDGET_EXHAUSTED');
  assert.equal(s.executionCount,trancheOnly?1:2);
 }
});

test('simulated authentication block retains confirmation and exact-effect recovery',async t=>{
 const {run,dispatches}=await harness(t,'login');
 const held=await run();assert.match(held.reason??'',/^EXECUTOR_BLOCKED:AUTHENTICATION_FAILURE/);
 await assert.rejects(run(),/EXECUTOR_RECOVERY_CONFIRMATION_REQUIRED/);
 await assert.rejects(run({confirmRecovery:'USAGE_EXHAUSTED'}),/EXECUTOR_RECOVERY_CONFIRMATION_REQUIRED/);
 assert.equal(dispatches.length,1);
 const s=await run({confirmRecovery:'AUTHENTICATION_FAILURE'});
 assert.equal(s.phase,'COMPLETE',s.reason??'missing reason');assert.equal(s.executionCount,3);
 assert.equal(dispatches[1],'T1/2/EXECUTOR_RECOVERY');
});

test('unresolved effect blocks recovery even after sign-in confirmation',async t=>{
 const {run,adapters,dispatches}=await harness(t,'login');
 await run();adapters.reconcileExecutionEffect=async()=>'UNKNOWN';
 const s=await run({confirmRecovery:'AUTHENTICATION_FAILURE'});
 assert.equal(s.reason,'EXECUTOR_EFFECT_RECONCILIATION_UNRESOLVED');assert.equal(dispatches.length,1);
});

test('authority loss before dispatch, verification or acceptance holds the exact checkpoint',async t=>{
 for(const [scenario,stage,count] of [['revoked-before','ACTION',0],['revoked-after','VERIFICATION',1],
   ['revoked-at-verification','ACCEPTANCE',1]] as const){
  const {run,dispatches}=await harness(t,scenario);const s=await run();
  assert.equal(s.reason,'ATTACHED_AUTHORITY_REVOKED_BEFORE_'+stage);
  assert.equal(s.accepted.length,0);assert.equal(dispatches.length,count);assert.equal(s.executionCount,count);
 }
});

test('one reported cent exceeds zero-spend authority and cannot reach verification',async t=>{
 const {run,checks}=await harness(t,'overspend');const s=await run();
 assert.equal(s.reason,'ACTUAL_EXPENDITURE_CEILING');assert.equal(s.accepted.length,0);assert.equal(checks.length,0);
});

test('reuses reviewed expiry and refuses missing, malformed or longer authority',()=>{
 const reviewed=utc(epoch+day);
 assert.equal(approvalExpiryForSigning(reviewed),reviewed);
 assert.equal(approvalExpiryForSigning(reviewed,utc(epoch+7200000)),utc(epoch+7200000));
 assert.throws(()=>approvalExpiryForSigning(undefined),/REGISTERED_APPROVAL/);
 assert.throws(()=>approvalExpiryForSigning(reviewed,'2026-02-31T00:00:00Z'),/EXPIRY_UTC/);
 assert.throws(()=>approvalExpiryForSigning(reviewed,utc(epoch+day+1)),/EXCEEDS_REGISTERED/);
});
