import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {frozenDigest,type BatchPlan,type BatchState} from './batch-coordinator.js';
import {objectiveFamilyId,readObjectiveBudget} from './objective-budget.js';
import {sameProjectRemote} from './project-authority-registry.js';
const h=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const freeze=(p:BatchPlan)=>{p.approval.frozenDigest=frozenDigest(p);return p;};
function plan(id:string,objective='Original objective',repository='https://github.com/example/fixture.git'):BatchPlan{
 const p:BatchPlan={schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId:id,project:'fixture-app',repository,approvedBranch:'main',startSha:'a'.repeat(40),model:'gpt-5.6-luna',reasoningEffort:'medium',originalObjective:objective,maxExecutions:2,maxDurationSeconds:60,maxProviderSpendUsd:0,permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,tranches:['ONE','TWO'].map(t=>({id:t,objective:'fixture',allowedPaths:['README.md'],forbiddenPaths:['.env'],maxAttempts:1,verificationContractDigest:'b'.repeat(64),executionRecipeDigest:'c'.repeat(64)})),approval:{authorityRecord:id,approverId:'fixture',frozenDigest:''}};
 p.objectiveBudget={schema:'GACM_OBJECTIVE_BUDGET_V1',familyId:objectiveFamilyId(p),maxTotalExecutions:4,priorBatchIds:[]};return freeze(p);
}
test('native objective continuation accounting cannot reset consumed attempts or block earned verification',async t=>{
 const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'charter-objective-budget-')));
 const proof=path.join(root,'proof'),plans=path.join(root,'plans');
 try{
  await mkdir(proof);await mkdir(plans);
  await t.test('all admitted equivalent repository spellings share a single budget identity',()=>{
   const a=plan('fixture-a'),b=plan('fixture-b','Original objective',' https://github.com/EXAMPLE/fixture.git ');
   assert.equal(sameProjectRemote(a.repository,b.repository),true);
   assert.equal(objectiveFamilyId(a),objectiveFamilyId(b));
   assert.notEqual(objectiveFamilyId(a),objectiveFamilyId(plan('fixture-other','Different objective')));
  });
  await t.test('verification preflight at exact exhausted execution bound is allowed; excess is refused',async()=>{
   const p=plan('exact-bound');p.objectiveBudget!.maxTotalExecutions=2;freeze(p);
   assert.equal((await readObjectiveBudget(p,root,2)).remaining,0);
   await assert.rejects(readObjectiveBudget(p,root,3),/OBJECTIVE_CURRENT_EXECUTION_COUNT_OR_ROOT_INVALID/);
   await assert.rejects(readObjectiveBudget(p,root,-1),/OBJECTIVE_CURRENT_EXECUTION_COUNT_OR_ROOT_INVALID/);
  });
  const parent=plan('fixture-parent'),base=path.join(proof,'BATCH-'+parent.batchId),stateDir=path.join(base,'state'),file=path.join(stateDir,parent.batchId+'.json');
  await mkdir(stateDir,{recursive:true});
  await writeFile(path.join(plans,parent.batchId+'.json'),JSON.stringify(parent));
  await writeFile(path.join(base,'frozen-plan.json'),JSON.stringify(parent));
  const state:BatchState={schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:parent.batchId,frozenDigest:parent.approval.frozenDigest,phase:'COMPLETE',trancheIndex:2,attempts:{ONE:1,TWO:1},familyAttempts:{},executionCount:2,startedAt:new Date().toISOString(),reservedSpendUsd:0,actualSpendUsd:0,inFlight:null,accepted:parent.tranches.map(t=>({trancheId:t.id,runId:'fixture-'+t.id,workspaceId:'fixture-workspace',changeDigest:'d'.repeat(64),evidenceRefs:['fixture-evidence']})),lastCandidate:null};
  const store=async(s:BatchState)=>{await writeFile(file,JSON.stringify(s));return h(await readFile(file));};
  const digest=await store(state);
  await t.test('continuation must declare exact parent even if objective wording differs',async()=>{
   const p=plan('reworded-continuation','Changed wording');
   p.continuation={schema:'GACM_CONTINUATION_V1',parentStatePath:file,parentStateSha256:digest};freeze(p);
   await assert.rejects(readObjectiveBudget(p,root),/OBJECTIVE_CONTINUATION_PARENT_OMITTED/);
   p.objectiveBudget!.priorBatchIds=[parent.batchId];freeze(p);
   await assert.rejects(readObjectiveBudget(p,root),/OBJECTIVE_FAMILY_OR_BUDGET_DRIFT/);
  });
  await t.test('same-family omission, immutable receipt, prior state and allowance are checked',async()=>{
   const p=plan('legitimate-continuation','Original objective',' https://github.com/EXAMPLE/fixture.git ');
   await assert.rejects(readObjectiveBudget(p,root),/OBJECTIVE_PRIOR_EXECUTION_OMITTED/);
   p.continuation={schema:'GACM_CONTINUATION_V1',parentStatePath:file,parentStateSha256:digest};
   p.objectiveBudget!.priorBatchIds=[parent.batchId];freeze(p);
   assert.equal((await readObjectiveBudget(p,root,0)).remaining,2);
   assert.equal((await readObjectiveBudget(p,root,2)).remaining,0);
   p.continuation.parentStateSha256='d'.repeat(64);freeze(p);
   await assert.rejects(readObjectiveBudget(p,root),/OBJECTIVE_CONTINUATION_PARENT_DIGEST_DRIFT/);
   p.continuation.parentStateSha256=await store({...state,inFlight:{trancheId:'TWO',operationId:'unsettled'}});freeze(p);
   await assert.rejects(readObjectiveBudget(p,root),/OBJECTIVE_PARENT_STATE_NOT_RECONCILED/);
   p.continuation.parentStateSha256=await store({...state,executionCount:1});freeze(p);
   await assert.rejects(readObjectiveBudget(p,root),/BATCH_STATE_ATTEMPT_LEDGER_MISMATCH/);
   p.continuation.parentStateSha256=await store({...state,executionCount:3});freeze(p);
   await assert.rejects(readObjectiveBudget(p,root),/OBJECTIVE_PARENT_STATE_NOT_RECONCILED/);
   p.continuation.parentStateSha256=await store({...state,familyAttempts:{'PRODUCT_DEFECT:fixture':3}});freeze(p);
   await assert.rejects(readObjectiveBudget(p,root),/OBJECTIVE_THREE_FAILURE_DIAGNOSIS_RESET_REQUIRED/);
   p.continuation.parentStateSha256=await store(state);freeze(p);
   p.continuation.parentStatePath=path.join(root,'outside-proof.json');freeze(p);
   await assert.rejects(readObjectiveBudget(p,root),/OBJECTIVE_CONTINUATION_PARENT_SCOPE_DENIED/);
  });
 }finally{await rm(root,{recursive:true,force:true});}
});
