/** Charter E regression tests: governed executor recovery at the native boundary (closes RC-G3). No model calls. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {BatchCoordinator,JsonBatchStateStore,frozenDigest,type BatchPlan,type BatchAdapters,type BatchState,type Candidate} from './batch-coordinator.js';
import {executorRecoveryRequirement,executorRecoveryDecision,EXECUTOR_FAILURE_CLASSES} from './executor-failure.js';
import {resolveContinuation} from './continuation.js';

function plan():BatchPlan{
 const p:BatchPlan={schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId:'recovery-batch',project:'gacm',repository:'https://github.com/owner/repo.git',
  startSha:'a'.repeat(40),approvedBranch:'candidate',model:'gpt-5.6-luna',reasoningEffort:'medium',maxExecutions:8,maxDurationSeconds:600,
  maxProviderSpendUsd:0,permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,
  tranches:['T1','T2'].map(id=>({id,objective:id,verificationContractDigest:'1'.repeat(64),executionRecipeDigest:'f'.repeat(64),allowedPaths:['src/**'],forbiddenPaths:['.env'],maxAttempts:3})),
  approval:{approverId:'owner',authorityRecord:'human-approval-1',frozenDigest:''}};
 p.approval.frozenDigest=frozenDigest(p);return p;
}
const cand=(n:number):Candidate=>({workspaceId:'ws',sourceSha:'a'.repeat(40),changeDigest:String(n).padStart(64,'0'),changedPaths:['src/x.ts']});
/** Executor blocks with the given reasons in order, then succeeds. */
function adapters(blocks:string[],calls:string[]):BatchAdapters{
 let n=0;
 return {verifyApproval:async(p,d)=>({status:'PASS',authorityId:p.approval.authorityRecord,digest:d}),preflight:async()=>{},
  execute:async(p,t,a,op,prev,mode)=>{n++;calls.push(t.id+':'+a+':'+mode);const b=blocks.shift();
   return b?{runId:'r'+n,candidate:cand(n),model:p.model,effort:p.reasoningEffort,status:'BLOCKED',failureReason:b}
     :{runId:'r'+n,candidate:cand(n),model:p.model,effort:p.reasoningEffort,status:'EXECUTED'};},
  verifyCandidateScope:async()=>{},
  verify:async(p,t,r)=>({status:'PASS',issuerRole:'INDEPENDENT_VERIFIER',runId:r.runId,changeDigest:r.candidate.changeDigest,contractDigest:t.verificationContractDigest,evidenceRefs:['e']}),
  revalidateAccepted:async(p,s,c)=>({status:'PASS',issuerRole:'INDEPENDENT_VERIFIER',candidateChangeDigest:c.changeDigest,acceptedTrancheIds:s.accepted.map(x=>x.trancheId),evidenceRefs:['r']}),
  reconcileExecutionEffect:async()=>'NO_EFFECT' as const};
}
async function blockedOnce(reason:string){
 const dir=await mkdtemp(path.join(os.tmpdir(),'gacm-recovery-')),store=new JsonBatchStateStore(dir),calls:string[]=[];
 const c=new BatchCoordinator(adapters([reason],calls),store);
 const h=await c.run(plan());assert.equal(h.reason,'EXECUTOR_BLOCKED:'+reason);
 const file=path.join(dir,'recovery-batch.json');
 return {c,calls,snapshot:()=>readFile(file,'utf8')};
}

test('recovery requirement table',()=>{
 const exp:Record<string,string>={INVALID_EXECUTION_INSTRUCTIONS:'REFUSED',SECURITY_OR_AUTHORITY:'REFUSED',PROCESS_INTERRUPTED:'AUTOMATIC',
  EXECUTION_TIMEOUT:'AUTOMATIC',PROVIDER_UNAVAILABLE:'AUTOMATIC',USAGE_EXHAUSTED:'CONFIRMATION',AUTHENTICATION_FAILURE:'CONFIRMATION',
  MCP_AUTHORIZATION_FAILURE:'CONFIRMATION',ENVIRONMENT_OR_DEPENDENCY:'CONFIRMATION',APPLICATION_DEFECT:'CONFIRMATION',
  VERIFICATION_INFRASTRUCTURE:'CONFIRMATION',UNKNOWN:'CONFIRMATION'};
 const detail:Record<string,string>={PROCESS_INTERRUPTED:'TERMINATED_BY_SIGNAL',EXECUTION_TIMEOUT:'SESSION_TIMEOUT',PROVIDER_UNAVAILABLE:'PROVIDER_TRANSPORT'};
 for(const c of EXECUTOR_FAILURE_CLASSES)assert.equal(executorRecoveryRequirement(c,detail[c]??''),exp[c],c);
 assert.equal(executorRecoveryRequirement('PROVIDER_UNAVAILABLE','PROVIDER_RATE_LIMITED'),'CONFIRMATION');
 // Audit Obs 1 reproduction: unrecognised or forged details of transient classes are NOT automatic.
 assert.equal(executorRecoveryDecision('EXECUTOR_BLOCKED:PROVIDER_UNAVAILABLE:UNRECOGNIZED',undefined)?.requirement,'CONFIRMATION');
 for(const c of ['PROCESS_INTERRUPTED','EXECUTION_TIMEOUT','PROVIDER_UNAVAILABLE']){
  assert.equal(executorRecoveryRequirement(c as never,'X'),'CONFIRMATION',c);
  assert.equal(executorRecoveryRequirement(c as never,''),'CONFIRMATION',c);
 }
 assert.equal(executorRecoveryRequirement('LEGACY_UNCLASSIFIED'),'CONFIRMATION');
});

test('RC-G3 closed: a direct native run cannot recover a confirmation-class hold without the exact token; nothing changes',async()=>{
 const b=await blockedOnce('USAGE_EXHAUSTED:ACCOUNT_USAGE_LIMIT');const before=await b.snapshot();
 await assert.rejects(b.c.run(plan()),/EXECUTOR_RECOVERY_CONFIRMATION_REQUIRED:USAGE_EXHAUSTED/);
 await assert.rejects(b.c.run(plan(),{confirmRecovery:'UNKNOWN'}),/CONFIRMATION_REQUIRED:USAGE_EXHAUSTED/);
 assert.equal(await b.snapshot(),before,'refused recovery must not touch state, counters or proof');
 assert.equal(b.calls.length,1,'no executor dispatch');
 const ok=await b.c.run(plan(),{confirmRecovery:'USAGE_EXHAUSTED'});
 assert.equal(ok.phase,'COMPLETE');assert.equal(b.calls[1],'T1:2:EXECUTOR_RECOVERY');
});

test('refused classes can never be recovered by rerun, even with a token',async()=>{
 for(const r of ['INVALID_EXECUTION_INSTRUCTIONS:SIGNED_SCOPE_EXCLUDES_REQUIRED_CHANGE','SECURITY_OR_AUTHORITY:CONTEXT_IDENTITY_MISMATCH']){
  const b=await blockedOnce(r);const before=await b.snapshot(),cls=r.split(':')[0];
  await assert.rejects(b.c.run(plan(),{confirmRecovery:cls}),new RegExp('EXECUTOR_RECOVERY_REFUSED:'+cls));
  assert.equal(await b.snapshot(),before);assert.equal(b.calls.length,1);
 }
});

test('transient causes recover automatically (bounded), without owner intervention',async()=>{
 for(const r of ['PROCESS_INTERRUPTED:TERMINATED_BY_SIGNAL','EXECUTION_TIMEOUT:SESSION_TIMEOUT','PROVIDER_UNAVAILABLE:PROVIDER_TRANSPORT']){
  const b=await blockedOnce(r);const ok=await b.c.run(plan());
  assert.equal(ok.phase,'COMPLETE',r);assert.equal(b.calls[1],'T1:2:EXECUTOR_RECOVERY');
 }
});

test('a repeated transient block in the same tranche needs confirmation (no identical blind retry)',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'gacm-recovery-')),calls:string[]=[];
 const c=new BatchCoordinator(adapters(['PROVIDER_UNAVAILABLE:PROVIDER_TRANSPORT','PROVIDER_UNAVAILABLE:PROVIDER_TRANSPORT'],calls),new JsonBatchStateStore(dir));
 await c.run(plan());
 const second=await c.run(plan());assert.equal(second.reason,'EXECUTOR_BLOCKED:PROVIDER_UNAVAILABLE:PROVIDER_TRANSPORT');
 await assert.rejects(c.run(plan()),/CONFIRMATION_REQUIRED:PROVIDER_UNAVAILABLE/);
 const ok=await c.run(plan(),{confirmRecovery:'PROVIDER_UNAVAILABLE'});
 assert.equal(ok.phase,'COMPLETE');
 assert.deepEqual(calls.filter(c=>c.startsWith('T1:')),['T1:1:INITIAL_BUILD','T1:2:EXECUTOR_RECOVERY','T1:3:EXECUTOR_RECOVERY'],'T1 used exactly 3 attempts');
});

test('recovery stays inside the 3-attempt bound',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'gacm-recovery-')),calls:string[]=[];
 const c=new BatchCoordinator(adapters(['PROCESS_INTERRUPTED:TERMINATED_BY_SIGNAL','EXECUTION_TIMEOUT:SESSION_TIMEOUT','PROVIDER_UNAVAILABLE:PROVIDER_TRANSPORT'],calls),new JsonBatchStateStore(dir));
 await c.run(plan());await c.run(plan());await c.run(plan());
 const last=await c.run(plan());
 assert.equal(last.phase,'HOLD');assert.equal(last.reason,'TRANCHE_REPAIR_BOUND_EXHAUSTED');assert.equal(calls.length,3);
});

test('audit Obs 2: native recovery fails closed unless reconciliation proves NO_EFFECT',async()=>{
 for(const [effect,reason] of [['RECONCILED','EXECUTOR_EFFECT_ALREADY_RECONCILED'],['UNKNOWN','EXECUTOR_EFFECT_RECONCILIATION_UNRESOLVED']] as const){
  const dir=await mkdtemp(path.join(os.tmpdir(),'gacm-recovery-')),calls:string[]=[];
  const a={...adapters(['PROCESS_INTERRUPTED:TERMINATED_BY_SIGNAL'],calls),reconcileExecutionEffect:async()=>effect};
  const c=new BatchCoordinator(a,new JsonBatchStateStore(dir));
  await c.run(plan());
  const s=await c.run(plan());
  assert.equal(s.phase,'HOLD');assert.equal(s.reason,reason);
  assert.ok(s.inFlight,'in-flight record must be preserved');assert.equal(calls.length,1,'no redispatch');
 }
});

test('native coordinator and status-first launcher make the same decision for every class',()=>{
 const base:BatchState={schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:'x',frozenDigest:'d'.repeat(64),phase:'HOLD',trancheIndex:0,attempts:{T1:1},
  familyAttempts:{},executionCount:1,startedAt:new Date().toISOString(),reservedSpendUsd:0,actualSpendUsd:0,
  inFlight:{trancheId:'T1',operationId:'op'},accepted:[],lastCandidate:null};
 for(const cls of [...EXECUTOR_FAILURE_CLASSES,'EXECUTOR_EXIT_OR_HOLD_1'])for(const confirm of [undefined,cls,'UNKNOWN'])for(const prior of [[],[cls],[cls,cls]]){
  const reason=cls.startsWith('EXECUTOR_EXIT')?'EXECUTOR_BLOCKED:'+cls:'EXECUTOR_BLOCKED:'+cls+':D';
  const s={...base,reason,executorBlocks:{T1:prior}};
  const native=executorRecoveryDecision(reason,prior,confirm)!;
  const launcher=resolveContinuation({planDigest:'d'.repeat(64),proofExists:true,state:s,lease:{state:'NONE'},confirmRecovery:confirm});
  assert.equal(launcher.launcherAllowed,native.allowed,cls+' confirm='+confirm+' prior='+prior.length);
 }
});

const controller=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
test('CLI run rejects malformed recovery tokens before doing anything',()=>{
 for(const bad of [['--confirm-recovery','bad;rm'],['--confirm-recovery'],['--other','X']]){
  const r=spawnSync(process.execPath,['--import','tsx','src/batch-cli.ts','run',path.join(os.tmpdir(),'nope.json'),...bad],{cwd:controller,encoding:'utf8'});
  assert.notEqual(r.status,0);assert.match(r.stderr,/Usage: npm run batch:run/);
 }
});
