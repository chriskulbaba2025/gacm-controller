/** Charter F regression tests: signed model choice, governed escalation, 3-attempt stop. No model calls. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,access} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {BatchCoordinator,JsonBatchStateStore,frozenDigest,assertPlan,type BatchPlan,type BatchAdapters,type Candidate} from './batch-coordinator.js';
import {assertExecutorPolicy,executorForAttempt,possibleExecutorsForAttempt,isPolicyExecutor,preparedExecutorPolicy,describeExecutors,verificationFailIsModelFixable,
 parseCodexModelCatalog,evaluateModelAvailability,type ExecutorPolicy} from './executor-policy.js';

const START={model:'gpt-5.6-luna',reasoningEffort:'medium'},UP={model:'gpt-6.1-terra',reasoningEffort:'high'};
function plan(policy?:ExecutorPolicy,over:Partial<BatchPlan>={}):BatchPlan{
 const p:BatchPlan={schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId:'policy-batch',project:'prysm',
  repository:'https://github.com/owner/product.git',startSha:'a'.repeat(40),approvedBranch:'candidate',
  projectAttachmentDigest:'b'.repeat(64),governanceCommit:'c'.repeat(40),governanceDigest:'d'.repeat(64),
  existingWorkspace:{workspacePath:path.resolve(os.tmpdir(),'ws'),executionBranch:'exec',bindingSha256:'e'.repeat(64),initialCandidateDigest:'f'.repeat(64)},
  originalObjective:'Objective',requiredCriteria:['T1','T2'],
  readinessProtocol:{schema:'GACM_DESIGN_READINESS_PROTOCOL_V1',policyDigest:'1'.repeat(64),receiptPath:'plans/policy-batch.readiness.json',policyPath:'p.json',minimumIndependentScore:97},
  model:START.model,reasoningEffort:START.reasoningEffort,...(policy?{executorPolicy:policy}:{}),
  maxExecutions:8,maxDurationSeconds:600,maxProviderSpendUsd:0,permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,
  tranches:['T1','T2'].map(id=>({id,objective:id,verificationContractDigest:'2'.repeat(64),executionRecipeDigest:'3'.repeat(64),allowedPaths:['src/**'],forbiddenPaths:['.env'],maxAttempts:3})),
  approval:{approverId:'owner',authorityRecord:'human-approval-1',frozenDigest:''},...over};
 p.approval.frozenDigest=frozenDigest(p);return p;
}
const POLICY:ExecutorPolicy={schema:'GACM_EXECUTOR_POLICY_V1',start:START,escalateTo:UP};
const cand=(n:number):Candidate=>({workspaceId:'ws',sourceSha:'a'.repeat(40),changeDigest:String(n).padStart(64,'0'),changedPaths:['src/x.ts']});

type Verdict={status:'PASS'|'FAIL'|'HOLD';failureClass?:string;family?:string};
function adapters(verdicts:Verdict[],used:string[],over:Partial<BatchAdapters>={}):BatchAdapters{
 let n=0,v=0;
 return {verifyApproval:async(p,d)=>({status:'PASS',authorityId:p.approval.authorityRecord,digest:d}),preflight:async()=>{},
  execute:async(p,t,a,op,prev,mode,ex)=>{const e=ex??{model:p.model,reasoningEffort:p.reasoningEffort};used.push(t.id+':'+a+':'+e.model+'/'+e.reasoningEffort);
   return {runId:'run-'+(++n),candidate:cand(n),model:e.model,effort:e.reasoningEffort,status:'EXECUTED'};},
  verifyCandidateScope:async()=>{},
  verify:async(p,t,r)=>{const x=verdicts[v++]??{status:'PASS'};return {status:x.status,issuerRole:'INDEPENDENT_VERIFIER',runId:r.runId,changeDigest:r.candidate.changeDigest,
   contractDigest:t.verificationContractDigest,evidenceRefs:['proof'],defectFamily:x.family??('F'+v),...(x.failureClass?{failureClass:x.failureClass as never}:{}),
   objectiveId:p.originalObjective,receiptObjectiveId:p.originalObjective,receiptCandidateDigest:r.candidate.changeDigest,criteria:{[t.id]:'PASS'},authorityCurrent:true,receiptValid:true};},
  revalidateAccepted:async(p,s,c)=>({status:'PASS',issuerRole:'INDEPENDENT_VERIFIER',candidateChangeDigest:c.changeDigest,acceptedTrancheIds:s.accepted.map(x=>x.trancheId),evidenceRefs:['r'],criteria:{T1:'PASS',T2:'PASS'}}),
  reconcileExecutionEffect:async()=>'NO_EFFECT' as const,...over};
}
const store=async()=>new JsonBatchStateStore(await mkdtemp(path.join(os.tmpdir(),'gacm-policy-')));

test('start model first; escalate after an independent FAIL; accept on escalated model',async()=>{
 const used:string[]=[];
 const s=await new BatchCoordinator(adapters([{status:'FAIL'},{status:'FAIL'},{status:'PASS'},{status:'PASS'}],used),await store()).run(plan(POLICY));
 assert.equal(s.phase,'COMPLETE',s.reason??'');
 assert.deepEqual(used,['T1:1:gpt-5.6-luna/medium','T1:2:gpt-6.1-terra/high','T1:3:gpt-6.1-terra/high','T2:1:gpt-5.6-luna/medium']);
 assert.deepEqual(s.intents?.filter(i=>i.kind==='BUILDER').map(i=>i.escalated),[false,true,true,false]);
});

test('after 3 attempts the tranche stops and holds for owner intervention (no 4th attempt)',async()=>{
 const used:string[]=[];
 const s=await new BatchCoordinator(adapters([{status:'FAIL'},{status:'FAIL'},{status:'FAIL'}],used),await store()).run(plan(POLICY));
 assert.equal(s.phase,'HOLD');assert.equal(s.reason,'TRANCHE_REPAIR_BOUND_EXHAUSTED');
 assert.equal(used.length,3);assert.equal(s.executionCount,3);
});

test('non-model-fixable independent FAIL stops immediately and never escalates',async()=>{
 for(const failureClass of ['VERIFIER_DEFECT','INFRASTRUCTURE','AUTHORITY','BUDGET','SECURITY_SCOPE','UNKNOWN']){
  const used:string[]=[];
  const s=await new BatchCoordinator(adapters([{status:'FAIL',failureClass}],used),await store()).run(plan(POLICY));
  assert.equal(s.phase,'HOLD');assert.equal(s.reason,'NON_MODEL_FIXABLE_VERIFICATION_FAILURE:'+failureClass);
  assert.deepEqual(used,['T1:1:gpt-5.6-luna/medium']);
 }
});

test('independent HOLD and executor-blocked outcomes never escalate',async()=>{
 const used:string[]=[];
 const s=await new BatchCoordinator(adapters([{status:'HOLD'}],used),await store()).run(plan(POLICY));
 assert.equal(s.phase,'HOLD');assert.equal(used.length,1);
 const used2:string[]=[];let first=true;
 const st=await store(),blocked=adapters([{status:'PASS'},{status:'PASS'}],used2,{execute:async(p,t,a,op,prev,mode,ex)=>{
  const e=ex!;used2.push(t.id+':'+a+':'+e.model+':'+mode);
  if(first){first=false;return {runId:'b1',candidate:cand(1),model:e.model,effort:e.reasoningEffort,status:'BLOCKED',failureReason:'USAGE_EXHAUSTED:ACCOUNT_USAGE_LIMIT'};}
  return {runId:'b2',candidate:cand(2),model:e.model,effort:e.reasoningEffort,status:'EXECUTED'};}});
 const c=new BatchCoordinator(blocked,st);
 const h=await c.run(plan(POLICY));assert.equal(h.reason,'EXECUTOR_BLOCKED:USAGE_EXHAUSTED:ACCOUNT_USAGE_LIMIT');
 await c.run(plan(POLICY),{confirmRecovery:'USAGE_EXHAUSTED'}); // Charter E: usage block needs confirmation; recovery must not escalate
 assert.equal(used2[1],'T1:2:gpt-5.6-luna:EXECUTOR_RECOVERY');
});

test('recovery contract: a block never starts or reverses escalation; recovery keeps the executor already earned',async()=>{
 // Verifier caveat (CHARTER-F-VERIFICATION): attempt 1 FAIL (product) -> attempt 2 escalated -> executor blocked ->
 // native recovery (attempt 3) stays on the escalation model; it does not de-escalate and does not escalate further.
 const used:string[]=[];let n=0;
 const st=await store();
 const a=adapters([{status:'FAIL'},{status:'PASS'},{status:'PASS'}],used,{execute:async(p,t,at,op,prev,mode,ex)=>{
  const e=ex!;used.push(t.id+':'+at+':'+e.model+':'+mode);n++;
  if(n===2)return {runId:'r'+n,candidate:cand(n),model:e.model,effort:e.reasoningEffort,status:'BLOCKED',failureReason:'PROVIDER_UNAVAILABLE:PROVIDER_TRANSPORT'};
  return {runId:'r'+n,candidate:cand(n),model:e.model,effort:e.reasoningEffort,status:'EXECUTED'};}});
 const c=new BatchCoordinator(a,st);
 const h=await c.run(plan(POLICY));assert.equal(h.reason,'EXECUTOR_BLOCKED:PROVIDER_UNAVAILABLE:PROVIDER_TRANSPORT');
 await c.run(plan(POLICY));
 assert.deepEqual(used.slice(0,3),['T1:1:gpt-5.6-luna:INITIAL_BUILD','T1:2:gpt-6.1-terra:INDEPENDENT_CHECK_REPAIR','T1:3:gpt-6.1-terra:EXECUTOR_RECOVERY']);
});

test('executor drift: adapter running a different model than selected is stopped',async()=>{
 const used:string[]=[];
 const wrong=adapters([{status:'PASS'}],used,{execute:async()=>({runId:'w',candidate:cand(1),model:UP.model,effort:UP.reasoningEffort,status:'EXECUTED'})});
 const s=await new BatchCoordinator(wrong,await store()).run(plan(POLICY));
 assert.equal(s.reason,'EXECUTOR_MODEL_DRIFT');
});

test('legacy plans (no policy) keep single-model behaviour and never escalate',async()=>{
 const used:string[]=[];
 const s=await new BatchCoordinator(adapters([{status:'FAIL'},{status:'FAIL'},{status:'PASS'},{status:'PASS'}],used),await store()).run(plan());
 assert.equal(s.phase,'COMPLETE');assert.ok(used.every(u=>u.endsWith('gpt-5.6-luna/medium')));
});

test('policy validation is strict and bound into the signed digest',()=>{
 assert.doesNotThrow(()=>assertPlan(plan(POLICY)));
 assert.throws(()=>assertExecutorPolicy({...START,executorPolicy:{...POLICY,start:UP}}),/EXECUTOR_POLICY_START_MISMATCH/);
 assert.throws(()=>assertExecutorPolicy({...START,executorPolicy:{...POLICY,escalateTo:START}}),/ESCALATION_NOT_DIFFERENT/);
 assert.throws(()=>assertExecutorPolicy({...START,executorPolicy:{...POLICY,extra:1} as never}),/INVALID_EXECUTOR_POLICY/);
 assert.throws(()=>assertExecutorPolicy({...START,executorPolicy:{schema:'GACM_EXECUTOR_POLICY_V1',start:START,escalateAfterFailures:1}}),/THRESHOLD/);
 assert.throws(()=>assertExecutorPolicy({...START,executorPolicy:{...POLICY,escalateTo:{model:'bad model',reasoningEffort:'high'}}}),/MODEL_OR_EFFORT/);
 assert.throws(()=>assertExecutorPolicy({model:'gpt-6.1-terra',reasoningEffort:'high'}),/UNAUTHORIZED_MODEL_OR_EFFORT/); // legacy path unchanged
 assert.notEqual(frozenDigest(plan(POLICY)),frozenDigest(plan({...POLICY,escalateTo:{model:'gpt-6-sol',reasoningEffort:'high'}})),'policy is part of the signed digest');
});

test('non-default executors keep the restricted scope (no controller repos, zero spend, readiness)',()=>{
 assert.throws(()=>assertPlan(plan(POLICY,{repository:'https://github.com/chriskulbaba2025/gacm-controller.git'})),/UNAUTHORIZED_NON_DEFAULT_EXECUTOR_SCOPE/);
 assert.throws(()=>assertPlan(plan({...POLICY,escalateTo:{model:'gpt-5.6-terra',reasoningEffort:'medium'}},{readinessProtocol:undefined})),/UNAUTHORIZED_TERRA_SCOPE/);
 assert.throws(()=>assertPlan(plan(POLICY,{maxProviderSpendUsd:1})),/UNAUTHORIZED_NON_DEFAULT_EXECUTOR_SCOPE/);
});

test('Sol Medium is eligible only for a canonical attached controller-maintenance plan',()=>{
 const policy=preparedExecutorPolicy([1,1]);
 const maintenance:Partial<BatchPlan>={
  project:'charter-maintenance',repository:'https://github.com/chriskulbaba2025/gacm-controller.git',
  preparationProtocol:'GACM_CANONICAL_PREPARATION_V1',verifierInputPolicy:'GACM_REVIEWED_INPUT_MANIFEST_V1',
  ...policy.start
 };
 assert.doesNotThrow(()=>assertPlan(plan(policy,maintenance)));
 assert.doesNotThrow(()=>assertPlan(plan(undefined,{...maintenance,...START})));
 const denied=/UNAUTHORIZED_NON_DEFAULT_EXECUTOR_SCOPE/;
 const high={...policy.start,reasoningEffort:'high'};
 assert.throws(()=>assertPlan(plan({...policy,start:high},{...maintenance,...high})),denied);
 assert.throws(()=>assertPlan(plan({...policy,escalateTo:UP},maintenance)),denied);
 assert.throws(()=>assertPlan(plan({...policy,escalateTo:UP,escalateAfterFailures:1},maintenance)),denied);
 assert.throws(()=>assertPlan(plan({...policy,start:UP},{...maintenance,...UP})),denied);
 for(const repository of ['https://github.com/other/gacm-controller.git',
  'https://github.com/chriskulbaba2025/gacm-trial.git','https://github.com/owner/product.git',
  'https://github.com/chriskulbaba2025/gacm-controller.git.invalid']){
  assert.throws(()=>assertPlan(plan(policy,{...maintenance,repository})),denied);
 }
 assert.throws(()=>assertPlan(plan(policy,{...maintenance,project:'prysm'})),denied);
 assert.throws(()=>assertPlan(plan(policy,{...maintenance,maxProviderSpendUsd:1})),denied);
 assert.throws(()=>assertPlan(plan(policy,{...maintenance,estimatedProviderSpendUsd:1})),denied);
 assert.throws(()=>assertPlan(plan(policy,{...maintenance,existingWorkspace:undefined})),denied);
 assert.throws(()=>assertPlan(plan(policy,{...maintenance,preparationProtocol:undefined})),denied);
 assert.throws(()=>assertPlan(plan(policy,{...maintenance,verifierInputPolicy:undefined})),denied);
 assert.throws(()=>assertPlan(plan(policy,{...maintenance,governanceCommit:undefined})),/INVALID_ATTACHED_BATCH_AUTHORITY/);
 assert.throws(()=>assertPlan(plan(policy,{...maintenance,businessDispatch:'BUSINESS_MCP_V1'})),/INVALID_ATTACHED_BATCH_AUTHORITY/);
 assert.throws(()=>assertPlan(plan(policy,{...maintenance,standingAuthority:{
  schema:'GACM_STANDING_WORKFLOW_V1',governanceCommit:'c'.repeat(40),
  governanceDigest:'d'.repeat(64),principalId:'12345678-1234-1234-1234-123456789012'
 }})),/INVALID_ATTACHED_BATCH_AUTHORITY/);
});

test('prepared default: Sol starts, Astra gets at most two attempts, then the owner is asked',async()=>{
 const policy=preparedExecutorPolicy([3,3]),p=plan(policy,policy.start),used:string[]=[];
 const s=await new BatchCoordinator(adapters([{status:'FAIL'},{status:'FAIL'},{status:'FAIL'}],used),await store()).run(p);
 assert.equal(s.phase,'HOLD');assert.equal(s.reason,'TRANCHE_REPAIR_BOUND_EXHAUSTED');
 assert.deepEqual(used,['T1:1:gpt-6.2-sol/medium','T1:2:gpt-6.3-astra/medium','T1:3:gpt-6.3-astra/medium']);
 assert.equal(preparedExecutorPolicy([1,1]).escalateTo,undefined);
 assert.ok(preparedExecutorPolicy([1,2]).escalateTo);
});

test('the signing text names the escalation model and leaves single-model plans unchanged',()=>{
 const policy=preparedExecutorPolicy([3]);
 assert.equal(describeExecutors(plan(policy,policy.start)),'model gpt-6.2-sol, effort medium, moving to model gpt-6.3-astra, effort medium after 1 failed independent check(s) in a tranche');
 assert.equal(describeExecutors(plan()),'model gpt-5.6-luna, effort medium');
});

test('selection helpers',()=>{
 const p=plan(POLICY);
 assert.equal(executorForAttempt(p,0).model,START.model);assert.equal(executorForAttempt(p,1).model,UP.model);
 const p2=plan({...POLICY,escalateAfterFailures:2});
 assert.equal(executorForAttempt(p2,1).model,START.model);assert.equal(executorForAttempt(p2,2).model,UP.model);
 assert.deepEqual(possibleExecutorsForAttempt(p,1).map(x=>x.model),[START.model]);
 assert.deepEqual(possibleExecutorsForAttempt(p,2).map(x=>x.model),[START.model,UP.model]);
 assert.ok(isPolicyExecutor(p,UP.model,UP.reasoningEffort));assert.ok(!isPolicyExecutor(p,UP.model,'medium'));
 assert.ok(verificationFailIsModelFixable({status:'FAIL'}));assert.ok(verificationFailIsModelFixable({status:'FAIL',failureClass:'PRODUCT_DEFECT'}));
 assert.ok(!verificationFailIsModelFixable({status:'FAIL',failureClass:'VERIFIER_DEFECT'}));assert.ok(!verificationFailIsModelFixable({status:'HOLD'}));
});

const catalog=JSON.stringify({models:[{slug:'gpt-5.6-luna',supported_reasoning_levels:[{effort:'medium'}]},{slug:'gpt-6.1-terra',visibility:'list',supported_reasoning_levels:[{effort:'low'},{effort:'high'}]}]});
test('model availability is verified against the Codex catalog before dispatch',()=>{
 const cat=parseCodexModelCatalog(catalog);
 assert.equal(evaluateModelAvailability(plan(POLICY),cat).status,'READY');
 assert.equal(evaluateModelAvailability(plan({...POLICY,escalateTo:{model:'gpt-9-nope',reasoningEffort:'high'}}),cat).reason,'EXECUTOR_MODEL_UNAVAILABLE:gpt-9-nope');
 assert.equal(evaluateModelAvailability(plan({...POLICY,escalateTo:{model:'gpt-6.1-terra',reasoningEffort:'xhigh'}}),cat).reason,'EXECUTOR_EFFORT_UNSUPPORTED:gpt-6.1-terra:xhigh');
 assert.throws(()=>parseCodexModelCatalog('not json'),/UNPARSEABLE/);assert.throws(()=>parseCodexModelCatalog('{"models":[]}'),/EMPTY/);
});

const CODEX=process.env.PRYSM_GACM_CODEX_CLI_JS||'C:\\Users\\kulba\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js';
const hasCodex=await access(CODEX).then(()=>true,()=>false);
test('REAL catalog: installed Codex lists the default executor with medium effort',{skip:hasCodex?false:'codex CLI not installed (NOT_RUN)'},()=>{
 const r=spawnSync(process.execPath,[CODEX,'debug','models'],{encoding:'utf8',timeout:60000,maxBuffer:64*1024*1024});
 assert.equal(r.status,0);
 const cat=parseCodexModelCatalog(r.stdout);
 assert.equal(evaluateModelAvailability(plan(),cat).status,'READY');
 assert.ok(cat.length>=1);
});
