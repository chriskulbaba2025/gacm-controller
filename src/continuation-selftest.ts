/** Charter G regression tests: status-first continuation. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {resolveContinuation,type ContinuationInput} from './continuation.js';
import {batchLeaseStatus} from './execution-lock.js';
import {batchProofLocation} from './batch-proof.js';
import {frozenDigest,JsonBatchStateStore,type BatchPlan,type BatchState} from './batch-coordinator.js';

const DIGEST='d'.repeat(64);
const state=(o:Partial<BatchState>={}):BatchState=>({schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:'b-test',frozenDigest:DIGEST,
 phase:'PENDING',trancheIndex:0,attempts:{},familyAttempts:{},executionCount:0,startedAt:new Date().toISOString(),
 reservedSpendUsd:0,actualSpendUsd:0,inFlight:null,accepted:[],lastCandidate:null,...o});
const input=(o:Partial<ContinuationInput>={}):ContinuationInput=>({planDigest:DIGEST,proofExists:true,state:null,lease:{state:'NONE'},...o});
const inflight={trancheId:'T1',operationId:'op',verificationRetries:0};
const accepted=[{trancheId:'A',runId:'r',changeDigest:'c'.repeat(64),evidenceRefs:['e']}] as unknown as BatchState['accepted'];

test('unstarted plan may launch only through native admission',()=>{
 const r=resolveContinuation(input({proofExists:false}));
 assert.equal(r.disposition,'UNSTARTED');assert.equal(r.launcherAllowed,true);assert.equal(r.nextAction,'QUALIFY_ADMISSION_THEN_LAUNCH');
});

test('COMPLETE batch: consumed launcher is never returned; continue from accepted checkpoint',()=>{
 const r=resolveContinuation(input({state:state({phase:'COMPLETE',accepted,executionCount:2})}));
 assert.equal(r.disposition,'COMPLETE');assert.equal(r.launcherAllowed,false);
 assert.equal(r.nextAction,'CONTINUE_FROM_ACCEPTED_CHECKPOINT');assert.deepEqual(r.acceptedCheckpoints,['A']);
 // A confirmation token cannot reopen a completed batch.
 assert.equal(resolveContinuation(input({state:state({phase:'COMPLETE'}),confirmRecovery:'UNKNOWN'})).launcherAllowed,false);
});

test('ACTIVE batch is monitored, never relaunched',()=>{
 const r=resolveContinuation(input({state:state({phase:'EXECUTING',inFlight:inflight}),lease:{state:'LIVE',owner:'batch-b-test',pid:42}}));
 assert.equal(r.disposition,'ACTIVE');assert.equal(r.launcherAllowed,false);assert.equal(r.nextAction,'MONITOR_EXISTING_EXECUTION');
});

test('missing, corrupt, inconsistent or stale-lease state fails closed',()=>{
 assert.equal(resolveContinuation(input({proofExists:true,state:null})).disposition,'FAIL_CLOSED');
 assert.equal(resolveContinuation(input({stateError:'BATCH_STATUS_SCOPE_OR_IDENTITY_DENIED'})).disposition,'FAIL_CLOSED');
 assert.equal(resolveContinuation(input({state:state({frozenDigest:'e'.repeat(64)})})).reason,'BATCH_IDENTITY_OR_CONTRACT_DRIFT');
 assert.equal(resolveContinuation(input({state:state(),lease:{state:'STALE',owner:'batch-b-test',pid:9}})).disposition,'FAIL_CLOSED');
 assert.equal(resolveContinuation(input({state:state(),lease:{state:'UNREADABLE'}})).disposition,'FAIL_CLOSED');
 for(const x of [input({proofExists:true,state:null}),input({stateError:'x'}),input({lease:{state:'STALE'}})])
  assert.equal(resolveContinuation({...x,confirmRecovery:'UNKNOWN'}).launcherAllowed,false);
});

test('PRYSM B-Terra replay: usage-exhausted HOLD requires explicit matching confirmation',()=>{
 const s=state({phase:'HOLD',inFlight:inflight,executionCount:1,reason:'EXECUTOR_BLOCKED:USAGE_EXHAUSTED:ACCOUNT_USAGE_LIMIT'});
 const blind=resolveContinuation(input({state:s}));
 assert.equal(blind.disposition,'EXECUTOR_HOLD');assert.equal(blind.launcherAllowed,false);
 assert.equal(blind.requiredConfirmation,'USAGE_EXHAUSTED');assert.match(blind.precondition??'',/capacity/);
 assert.equal(resolveContinuation(input({state:s,confirmRecovery:'UNKNOWN'})).launcherAllowed,false);
 const ok=resolveContinuation(input({state:s,confirmRecovery:'USAGE_EXHAUSTED'}));
 assert.equal(ok.launcherAllowed,true);assert.equal(ok.nextAction,'NATIVE_EXECUTOR_RECOVERY');
});

test('legacy unclassified executor holds need an explicit inspected-evidence confirmation',()=>{
 const s=state({phase:'HOLD',inFlight:inflight,reason:'EXECUTOR_BLOCKED:EXECUTOR_EXIT_OR_HOLD_0'});
 assert.equal(resolveContinuation(input({state:s})).requiredConfirmation,'LEGACY_UNCLASSIFIED');
 assert.equal(resolveContinuation(input({state:s,confirmRecovery:'LEGACY_UNCLASSIFIED'})).launcherAllowed,true);
});

test('scope and authority executor holds are never redispatched, even when confirmed',()=>{
 for(const [cls,action] of [['INVALID_EXECUTION_INSTRUCTIONS','AMEND_SIGNED_PLAN'],['SECURITY_OR_AUTHORITY','OWNER_AUTHORIZATION_REQUIRED']]){
  const s=state({phase:'HOLD',inFlight:inflight,reason:`EXECUTOR_BLOCKED:${cls}:X`});
  const r=resolveContinuation(input({state:s,confirmRecovery:cls}));
  assert.equal(r.launcherAllowed,false,cls);assert.equal(r.nextAction,action);
 }
});

test('non-executor HOLD and FAIL inspect preserved evidence; no launcher',()=>{
 for(const reason of ['TRANCHE_REPAIR_BOUND_EXHAUSTED','THREE_FAILED_REPAIRS_RESET_DIAGNOSIS_REQUIRED','CANONICAL_PRE_REVIEW_HOLD']){
  const r=resolveContinuation(input({state:state({phase:'HOLD',reason}),confirmRecovery:'UNKNOWN'}));
  assert.equal(r.launcherAllowed,false);assert.equal(r.nextAction,'INSPECT_PRESERVED_EVIDENCE');
 }
 // EXECUTOR_BLOCKED without the preserved in-flight record is not natively recoverable (mirrors coordinator).
 assert.equal(resolveContinuation(input({state:state({phase:'HOLD',reason:'EXECUTOR_BLOCKED:UNKNOWN:X'}),confirmRecovery:'UNKNOWN'})).launcherAllowed,false);
 assert.equal(resolveContinuation(input({state:state({phase:'FAIL',reason:'X'})})).launcherAllowed,false);
});

test('interrupted in-flight work (no live lease) goes to native effect reconciliation; idle PENDING resumes',()=>{
 // Charter E: a process interruption is transient; native reconciliation proves NO_EFFECT before any
 // redispatch, so the launcher matches the native coordinator (automatic, no launcher-only rule).
 const s=state({phase:'EXECUTING',inFlight:inflight,accepted});
 const ok=resolveContinuation(input({state:s}));
 assert.equal(ok.disposition,'INTERRUPTED');assert.equal(ok.launcherAllowed,true);assert.equal(ok.nextAction,'NATIVE_EFFECT_RECONCILIATION');
 // a LIVE lease still means monitor, never relaunch
 assert.equal(resolveContinuation(input({state:s,lease:{state:'LIVE',owner:'batch-b-test',pid:1}})).launcherAllowed,false);
 const p=resolveContinuation(input({state:state({phase:'PENDING',reason:'RECOVERY_RECONCILIATION_PENDING',accepted})}));
 assert.equal(p.disposition,'RESUMABLE');assert.equal(p.launcherAllowed,true);assert.deepEqual(p.acceptedCheckpoints,['A']);
});

test('lease probe is read-only and distinguishes none, live, stale, foreign and malformed',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'gacm-lease-'));
 try{
  assert.equal((await batchLeaseStatus(root,'b-test')).state,'NONE');
  const lock=path.join(root,'.gacm-execution.lock');
  const rec=(owner:string,pid:number)=>JSON.stringify({schema:'GACM_EXECUTION_LEASE_V1',owner,pid,since:new Date().toISOString(),nonce:'n'});
  await writeFile(lock,rec('batch-b-test',4242));
  assert.equal((await batchLeaseStatus(root,'b-test',()=>true)).state,'LIVE');
  assert.equal((await batchLeaseStatus(root,'b-test',()=>false)).state,'STALE');
  assert.equal((await batchLeaseStatus(root,'other-batch',()=>true)).state,'NONE');
  const before=await readFile(lock,'utf8');
  await batchLeaseStatus(root,'b-test',()=>false);
  assert.equal(await readFile(lock,'utf8'),before,'stale lease must not be removed or rewritten');
  await writeFile(lock,'{not json');
  assert.equal((await batchLeaseStatus(root,'b-test')).state,'UNREADABLE');
 }finally{await rm(root,{recursive:true,force:true});}
});

const controller=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
function cli(args:string[],env:NodeJS.ProcessEnv){
 const r=spawnSync(process.execPath,['--import','tsx','src/batch-cli.ts',...args],{cwd:controller,env:{...process.env,...env},encoding:'utf8'});
 return {code:r.status,out:r.stdout,err:r.stderr,json:(()=>{try{return JSON.parse(r.stdout);}catch{return null;}})()};
}
test('native CLI continuation verb: unstarted admits, completed refuses with exit 3',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'gacm-continuation-'));
 const env={GACM_AUTONOMOUS_PROOF_ROOT:root};
 const previous=process.env.GACM_AUTONOMOUS_PROOF_ROOT;
 try{
  const batchId='continuation-'+Date.now();
  const plan={schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId,project:'sandbox',repository:'test',
   startSha:'a'.repeat(40),approvedBranch:'test',model:'gpt-5.6-luna',reasoningEffort:'medium',
   maxExecutions:2,maxDurationSeconds:60,maxProviderSpendUsd:0,permitsProductionMutation:false,
   permitsPushMergeDeployPublish:false,permitsSubagents:false,tranches:[{id:'ONE',objective:'fixture',allowedPaths:['README.md'],forbiddenPaths:['.env'],maxAttempts:1,verificationContractDigest:'b'.repeat(64),executionRecipeDigest:'c'.repeat(64)}],
   approval:{approverId:'test-only',authorityRecord:'test-only',frozenDigest:''}} as unknown as BatchPlan;
  plan.approval.frozenDigest=frozenDigest(plan);
  const planFile=path.join(root,'plan.json');await writeFile(planFile,JSON.stringify(plan));
  const fresh=cli(['continuation',planFile],env);
  assert.equal(fresh.code,0,fresh.err);assert.equal(fresh.json?.disposition,'UNSTARTED');
  process.env.GACM_AUTONOMOUS_PROOF_ROOT=root;
  const loc=batchProofLocation('sandbox',batchId);
  await mkdir(loc.proofDirectory,{recursive:true});
  await writeFile(path.join(loc.proofDirectory,'frozen-plan.json'),JSON.stringify(plan));
  await new JsonBatchStateStore(loc.stateDirectory).save(state({batchId,frozenDigest:frozenDigest(plan),phase:'COMPLETE',trancheIndex:1,attempts:{ONE:1},executionCount:1,accepted:[{trancheId:'ONE',runId:'fixture-run',workspaceId:'fixture-workspace',changeDigest:'d'.repeat(64),evidenceRefs:['fixture-evidence']}]}));
  const done=cli(['continuation',planFile],env);
  assert.equal(done.code,3,done.err);assert.equal(done.json?.disposition,'COMPLETE');assert.equal(done.json?.launcherAllowed,false);
  const forced=cli(['continuation',planFile,'--confirm-recovery','UNKNOWN'],env);
  assert.equal(forced.code,3);
  assert.notEqual(cli(['continuation',planFile,'--confirm-recovery','bad token;rm'],env).code,0);
 }finally{
  if(previous===undefined)delete process.env.GACM_AUTONOMOUS_PROOF_ROOT;else process.env.GACM_AUTONOMOUS_PROOF_ROOT=previous;
  await rm(root,{recursive:true,force:true});
 }
});

test('native launcher obtains continuation status before run and refuses on non-zero',async()=>{
 const ps=await readFile(path.join(controller,'scripts','run-signed-project.ps1'),'utf8');
 const status=ps.indexOf("'continuation'"),run=ps.indexOf("'run',$Plan");
 assert.ok(status>0&&run>status,'continuation must precede run');
 assert.match(ps.slice(status,run),/if\(\$statusCode -ne 0\)\{[\s\S]*throw "STATUS_FIRST_LAUNCH_REFUSED/);
 assert.doesNotMatch(ps,/Remove-Item|\brm\b|attempts\s*=|frozenDigest\s*=/,'launcher must not delete proof or reset counters');
});
test('expired readiness hold can enter native preflight only when no action is in flight',()=>{
 const reason='BLOCKED:READINESS_RECEIPT_INVALID';
 const ready=resolveContinuation(input({state:state({phase:'HOLD',reason}),readinessCurrent:true}));
 assert.equal(ready.disposition,'RESUMABLE');assert.equal(ready.launcherAllowed,true);assert.match(ready.precondition!,/fresh valid readiness receipt/);
 assert.equal(resolveContinuation(input({state:state({phase:'HOLD',reason}),readinessCurrent:false})).launcherAllowed,false);
 assert.equal(resolveContinuation(input({state:state({phase:'HOLD',reason})})).launcherAllowed,false);
 assert.equal(resolveContinuation(input({state:state({phase:'HOLD',reason,inFlight:inflight})})).launcherAllowed,false);
});
