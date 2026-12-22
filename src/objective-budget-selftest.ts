import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,rm,realpath} from 'node:fs/promises';
import {assertPlan,canonical,frozenDigest,type BatchPlan,type BatchState} from './batch-coordinator.js';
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

test('owner-signed amendment permits precisely one additional cumulative attempt without rewriting history',async t=>{
 const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'charter-budget-amendment-')));
 const proof=path.join(root,'proof'),plans=path.join(root,'plans'),approvals=path.join(root,'approvals'),keys=path.join(root,'keys');
 const key=generateKeyPairSync('ed25519');
 const start=new Date().toISOString(),expiry=new Date(Date.parse(start)+7200000).toISOString();
 const record=(p:BatchPlan)=>({schema:'GACM_SIGNED_BATCH_APPROVAL_V1',status:'APPROVED',batchId:p.batchId,authorityId:p.approval.authorityRecord,approverId:p.approval.approverId,frozenDigest:frozenDigest(p),expiresAt:expiry});
 const signed=async(p:BatchPlan)=>{const r=record(p);const value={...r,signature:sign(null,Buffer.from(canonical(r)),key.privateKey).toString('base64')};await writeFile(path.join(approvals,p.approval.authorityRecord+'.json'),JSON.stringify(value));return value;};
 const persist=async(p:BatchPlan,count:number,families:Record<string,number>)=>{
  freeze(p);const base=path.join(proof,'BATCH-'+p.batchId),file=path.join(base,'state',p.batchId+'.json');
  await mkdir(path.dirname(file),{recursive:true});await writeFile(path.join(plans,p.batchId+'.json'),JSON.stringify(p));await writeFile(path.join(base,'frozen-plan.json'),JSON.stringify(p));
  const state:BatchState={schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:p.batchId,frozenDigest:p.approval.frozenDigest,phase:'HOLD',trancheIndex:0,attempts:{ONE:count},familyAttempts:families,executionCount:count,startedAt:start,reservedSpendUsd:0,actualSpendUsd:0,inFlight:null,accepted:[],lastCandidate:null};
  await writeFile(file,JSON.stringify(state));await signed(p);return {file,digest:h(await readFile(file)),state};
 };
 try{
  for(const dir of [proof,plans,approvals,keys])await mkdir(dir);
  await writeFile(path.join(keys,'owner-public.pem'),key.publicKey.export({type:'spki',format:'pem'}));
  const parent=plan('amend-parent');parent.objectiveBudget!.maxTotalExecutions=2;
  const prior=await persist(parent,1,{'PRODUCT_DEFECT:fixture':1});
  const child=plan('amend-child');child.continuation={schema:'GACM_HELD_BATCH_CONTINUATION_V1',parentStatePath:prior.file,parentStateSha256:prior.digest};
  child.objectiveBudget={...child.objectiveBudget!,maxTotalExecutions:3,priorBatchIds:[parent.batchId],amendment:{schema:'GACM_OBJECTIVE_BUDGET_AMENDMENT_V1',familyId:objectiveFamilyId(child),successorBatchId:child.batchId,parentBatchId:parent.batchId,parentFrozenDigest:frozenDigest(parent),parentStateSha256:prior.digest,previousCeiling:2,newCeiling:3,priorExecutions:1}};freeze(child);
  await t.test('exact parent, one consumed, two remaining, prior families preserved',async()=>{
   const r=await readObjectiveBudget(child,root);assert.equal(r.priorExecutions,1);assert.equal(r.remaining,2);assert.equal(r.priorRepairFamilies['PRODUCT_DEFECT:fixture'],1);
   assert.equal((await readObjectiveBudget(child,root,2)).remaining,0);
   await assert.rejects(readObjectiveBudget(child,root,3),/OBJECTIVE_CURRENT_EXECUTION_COUNT_OR_ROOT_INVALID/);
   assert.equal(h(await readFile(prior.file)),prior.digest);
  });
  await t.test('reject unsigned drift, oversized amendment, mismatched parent and stale count',async()=>{
   const mutate=async(fn:(p:BatchPlan)=>void,expected:RegExp)=>{const x=structuredClone(child);fn(x);freeze(x);await assert.rejects(readObjectiveBudget(x,root),expected);};
   await mutate(x=>{delete x.objectiveBudget!.amendment;},/OBJECTIVE_FAMILY_OR_BUDGET_DRIFT/);
   await mutate(x=>{x.objectiveBudget!.amendment!.newCeiling=4;x.objectiveBudget!.maxTotalExecutions=4;},/OBJECTIVE_BUDGET_AMENDMENT_INVALID/);
   await mutate(x=>{x.objectiveBudget!.amendment!.familyId='f'.repeat(64);},/OBJECTIVE_BUDGET_AMENDMENT_INVALID/);
   await mutate(x=>{x.objectiveBudget!.amendment!.parentFrozenDigest='f'.repeat(64);},/OBJECTIVE_AMENDMENT_PARENT_OR_LEDGER_DRIFT/);
   await mutate(x=>{x.objectiveBudget!.amendment!.priorExecutions=2;},/OBJECTIVE_AMENDMENT_PARENT_OR_LEDGER_DRIFT/);
   await mutate(x=>{x.objectiveBudget!.priorBatchIds=[];},/OBJECTIVE_BUDGET_AMENDMENT_INVALID/);
   await mutate(x=>{x.continuation!.parentStateSha256='f'.repeat(64);x.objectiveBudget!.amendment!.parentStateSha256='f'.repeat(64);},/OBJECTIVE_CONTINUATION_PARENT_DIGEST_DRIFT/);
   await mutate(x=>{x.maxExecutions=3;},/OBJECTIVE_CONTINUATION_EXCEEDS_REMAINING_ATTEMPTS/);
   await mutate(x=>{x.objectiveBudget!.amendment!.successorBatchId='other-batch';},/OBJECTIVE_BUDGET_AMENDMENT_INVALID/);
  });
  await t.test('actual native dispatch approval remains mandatory, and historical approval is cryptographic',async()=>{
   const {verifyBatchApproval}=await import('./batch-live.js');
   const oldDir=process.env.GACM_BATCH_APPROVAL_DIR,oldKey=process.env.GACM_BATCH_APPROVER_PUBLIC_KEY;
   process.env.GACM_BATCH_APPROVAL_DIR=approvals;process.env.GACM_BATCH_APPROVER_PUBLIC_KEY=key.publicKey.export({type:'spki',format:'pem'}).toString();
   try{
    assert.equal((await verifyBatchApproval(child,frozenDigest(child),start)).status,'HOLD');
    await signed(child);assert.equal((await verifyBatchApproval(child,frozenDigest(child),start)).status,'PASS');
    const changed=structuredClone(child);changed.objectiveBudget!.amendment!.priorExecutions=2;freeze(changed);
    assert.equal((await verifyBatchApproval(changed,frozenDigest(changed),start)).status,'HOLD');
    const r=await signed(parent);await writeFile(path.join(approvals,parent.batchId+'.json'),JSON.stringify({...r,signature:'invalid'}));
    await assert.rejects(readObjectiveBudget(child,root),/OBJECTIVE_AMENDMENT_PARENT_APPROVAL_INVALID/);
    await signed(parent);
   }finally{
    if(oldDir===undefined)delete process.env.GACM_BATCH_APPROVAL_DIR;else process.env.GACM_BATCH_APPROVAL_DIR=oldDir;
    if(oldKey===undefined)delete process.env.GACM_BATCH_APPROVER_PUBLIC_KEY;else process.env.GACM_BATCH_APPROVER_PUBLIC_KEY=oldKey;
   }
  });
  const second=await persist(child,1,{'PRODUCT_DEFECT:fixture':1});
  const next=plan('amend-next');next.maxExecutions=1;next.tranches=next.tranches.slice(0,1);
  next.objectiveBudget={...next.objectiveBudget!,maxTotalExecutions:3,priorBatchIds:[parent.batchId,child.batchId]};
  next.continuation={schema:'GACM_HELD_BATCH_CONTINUATION_V1',parentStatePath:second.file,parentStateSha256:second.digest};freeze(next);
  await t.test('ordinary successor recognizes signed historical increase and cannot reuse it',async()=>{
   const r=await readObjectiveBudget(next,root);assert.equal(r.priorExecutions,2);assert.equal(r.remaining,1);assert.equal(r.priorRepairFamilies['PRODUCT_DEFECT:fixture'],2);
   assert.equal((await readObjectiveBudget(next,root,1)).remaining,0);
   const repeat=structuredClone(next);repeat.objectiveBudget!.amendment={...child.objectiveBudget!.amendment!,successorBatchId:next.batchId,parentBatchId:child.batchId,parentFrozenDigest:frozenDigest(child),parentStateSha256:second.digest,priorExecutions:2};freeze(repeat);
   await assert.rejects(readObjectiveBudget(repeat,root),/OBJECTIVE_AMENDMENT_PARENT_OR_LEDGER_DRIFT/);
   const reverse=structuredClone(next);reverse.objectiveBudget!.priorBatchIds.reverse();freeze(reverse);
   await assert.rejects(readObjectiveBudget(reverse,root),/OBJECTIVE_AMENDMENT_LINEAGE_DRIFT/);
   const omitted=structuredClone(next);omitted.objectiveBudget!.priorBatchIds=[child.batchId];freeze(omitted);
   await assert.rejects(readObjectiveBudget(omitted,root),/OBJECTIVE_PRIOR_EXECUTION_OMITTED/);
  });
  await t.test('three family failures remain a mandatory stop',async()=>{
   await writeFile(second.file,JSON.stringify({...second.state,familyAttempts:{'PRODUCT_DEFECT:fixture':2}}));
   next.continuation!.parentStateSha256=h(await readFile(second.file));freeze(next);
   await assert.rejects(readObjectiveBudget(next,root),/OBJECTIVE_THREE_FAILURE_DIAGNOSIS_RESET_REQUIRED/);
   await writeFile(second.file,JSON.stringify(second.state));
  });
 }finally{await rm(root,{recursive:true,force:true});}
});
test('exhausted family permits one repair and one read-only qualification without erasing history',async t=>{
 const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'charter-two-step-')));
 const dirs=['proof','plans','approvals','keys'];
 const key=generateKeyPairSync('ed25519'),start=new Date().toISOString();
 try{
  for(const dir of dirs)await mkdir(path.join(root,dir));
  await writeFile(path.join(root,'keys','owner-public.pem'),key.publicKey.export({type:'spki',format:'pem'}));
  const parent=plan('two-step-parent');parent.maxExecutions=4;parent.tranches.forEach(x=>x.maxAttempts=2);freeze(parent);
  const base=path.join(root,'proof','BATCH-'+parent.batchId),file=path.join(base,'state',parent.batchId+'.json');
  await mkdir(path.dirname(file),{recursive:true});
  await writeFile(path.join(root,'plans',parent.batchId+'.json'),JSON.stringify(parent));
  await writeFile(path.join(base,'frozen-plan.json'),JSON.stringify(parent));
  const state:BatchState={schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:parent.batchId,frozenDigest:parent.approval.frozenDigest,phase:'COMPLETE',trancheIndex:2,attempts:{ONE:2,TWO:2},familyAttempts:{'PRODUCT_DEFECT:fixture':1},executionCount:4,startedAt:start,reservedSpendUsd:0,actualSpendUsd:0,inFlight:null,accepted:parent.tranches.map(x=>({trancheId:x.id,runId:'fixture-'+x.id,workspaceId:'fixture',changeDigest:'d'.repeat(64),evidenceRefs:['fixture']})),lastCandidate:null};
  await writeFile(file,JSON.stringify(state));const digest=h(await readFile(file));
  const approval={schema:'GACM_SIGNED_BATCH_APPROVAL_V1',status:'APPROVED',batchId:parent.batchId,authorityId:parent.approval.authorityRecord,approverId:parent.approval.approverId,frozenDigest:frozenDigest(parent),expiresAt:new Date(Date.parse(start)+7200000).toISOString()};
  await writeFile(path.join(root,'approvals',parent.batchId+'.json'),JSON.stringify({...approval,signature:sign(null,Buffer.from(canonical(approval)),key.privateKey).toString('base64')}));
  const child=plan('two-step-child');
  child.continuation={schema:'GACM_HELD_BATCH_CONTINUATION_V1',parentStatePath:file,parentStateSha256:digest};
  child.projectAttachmentDigest='d'.repeat(64);
  child.preparationProtocol='GACM_CANONICAL_PREPARATION_V1';
  child.verifierInputPolicy='GACM_REVIEWED_INPUT_MANIFEST_V1';
  child.tranches[1]!.forbiddenPaths=['**'];
  child.objectiveBudget={...child.objectiveBudget!,maxTotalExecutions:6,priorBatchIds:[parent.batchId],amendment:{schema:'GACM_OBJECTIVE_BUDGET_AMENDMENT_V2',familyId:objectiveFamilyId(child),successorBatchId:child.batchId,parentBatchId:parent.batchId,parentFrozenDigest:frozenDigest(parent),parentStateSha256:digest,previousCeiling:4,newCeiling:6,priorExecutions:4}};freeze(child);
  await t.test('admission preserves four attempts, family failures and original bytes',async()=>{
   const r=await readObjectiveBudget(child,root);assert.equal(r.priorExecutions,4);assert.equal(r.remaining,2);assert.equal(r.priorRepairFamilies['PRODUCT_DEFECT:fixture'],1);
   assert.equal((await readObjectiveBudget(child,root,2)).remaining,0);assert.equal(h(await readFile(file)),digest);
   await assert.rejects(readObjectiveBudget(child,root,3),/OBJECTIVE_CURRENT_EXECUTION_COUNT_OR_ROOT_INVALID/);
  });
  await t.test('scope and amended ceiling cannot widen',async()=>{
   const reject=async(fn:(p:BatchPlan)=>void,reason:RegExp)=>{const x=structuredClone(child);fn(x);freeze(x);await assert.rejects(readObjectiveBudget(x,root),reason);};
   const scope=/OBJECTIVE_BUDGET_TWO_STEP_SCOPE_DENIED/;
   await reject(x=>{x.maxExecutions=3;},scope);
   await reject(x=>{x.maxProviderSpendUsd=1;},scope);
   await reject(x=>{x.tranches[1]!.forbiddenPaths=[];},scope);
   await reject(x=>{x.tranches[0]!.maxAttempts=2;},scope);
   await reject(x=>{delete x.projectAttachmentDigest;},scope);
   await reject(x=>{delete x.preparationProtocol;},scope);
   await reject(x=>{delete x.verifierInputPolicy;},scope);
   await reject(x=>{x.objectiveBudget!.amendment!.newCeiling=7;x.objectiveBudget!.maxTotalExecutions=7;},/OBJECTIVE_BUDGET_AMENDMENT_INVALID/);
   await reject(x=>{x.objectiveBudget!.amendment!.parentFrozenDigest='f'.repeat(64);},/OBJECTIVE_AMENDMENT_PARENT_OR_LEDGER_DRIFT/);
   await reject(x=>{x.continuation!.parentStateSha256='f'.repeat(64);x.objectiveBudget!.amendment!.parentStateSha256='f'.repeat(64);},/OBJECTIVE_CONTINUATION_PARENT_DIGEST_DRIFT/);
  });
  await t.test('runner selects read-only mode only for qualification',async()=>{
   const {executorSandboxMode}=await import('./executor-sandbox.js');
   assert.equal(executorSandboxMode(child,child.tranches[0]),'workspace-write');
   assert.equal(executorSandboxMode(child,child.tranches[1]),'read-only');
   assert.equal(executorSandboxMode(child),'workspace-write');
   const v1=structuredClone(child);v1.objectiveBudget!.amendment!.schema='GACM_OBJECTIVE_BUDGET_AMENDMENT_V1';
   assert.equal(executorSandboxMode(v1,v1.tranches[1]),'workspace-write');
  });
  await t.test('separate V1 successors consume exactly slots five and six on reconciled history',async()=>{
   const {executorSandboxMode}=await import('./executor-sandbox.js');
   const next=(prior:BatchPlan,statePath:string,stateHash:string)=>{
    const n=prior.objectiveBudget!.maxTotalExecutions,id='slot-'+(n+1);
    const x=structuredClone(child);x.batchId=id;x.approval.authorityRecord=id;
    x.maxExecutions=1;x.tranches=[structuredClone(child.tranches[n===4?0:1])];
    x.governanceCommit='a'.repeat(40);x.governanceDigest='b'.repeat(64);
    x.existingWorkspace={workspacePath:root,executionBranch:'fixture',bindingSha256:'a'.repeat(64),initialCandidateDigest:'d'.repeat(64)};
    x.continuation={schema:'GACM_HELD_BATCH_CONTINUATION_V1',parentStatePath:statePath,parentStateSha256:stateHash};
    x.objectiveBudget={schema:'GACM_OBJECTIVE_BUDGET_V1',familyId:objectiveFamilyId(x),maxTotalExecutions:n+1,
     priorBatchIds:[...prior.objectiveBudget!.priorBatchIds,prior.batchId],
     amendment:{schema:'GACM_OBJECTIVE_BUDGET_AMENDMENT_V1',familyId:objectiveFamilyId(x),successorBatchId:id,parentBatchId:prior.batchId,
      parentFrozenDigest:frozenDigest(prior),parentStateSha256:stateHash,previousCeiling:n,newCeiling:n+1,priorExecutions:n}};
    return freeze(x);
   };
   const five=next(parent,file,digest);assertPlan(five);
   assert.equal(executorSandboxMode(five,five.tranches[0]),'workspace-write');
   assert.equal((await readObjectiveBudget(five,root)).remaining,1);
   const base5=path.join(root,'proof','BATCH-'+five.batchId),file5=path.join(base5,'state',five.batchId+'.json');
   const state5={...state,batchId:five.batchId,frozenDigest:frozenDigest(five),trancheIndex:1,attempts:{ONE:1},familyAttempts:{},executionCount:1,accepted:state.accepted.slice(0,1)};
   const hash5=h(Buffer.from(JSON.stringify(state5))),six=next(five,file5,hash5);
   await assert.rejects(readObjectiveBudget(six,root),/ENOENT/);
   await mkdir(path.dirname(file5),{recursive:true});
   await writeFile(path.join(root,'plans',five.batchId+'.json'),JSON.stringify(five));
   await writeFile(path.join(base5,'frozen-plan.json'),JSON.stringify(five));
   await writeFile(file5,JSON.stringify(state5));
   await assert.rejects(readObjectiveBudget(six,root),/OBJECTIVE_AMENDMENT_PARENT_APPROVAL_INVALID/);
   const a5={...approval,batchId:five.batchId,authorityId:five.batchId,frozenDigest:frozenDigest(five)};
   await writeFile(path.join(root,'approvals',five.batchId+'.json'),JSON.stringify({...a5,signature:sign(null,Buffer.from(canonical(a5)),key.privateKey).toString('base64')}));
   assertPlan(six);assert.equal(executorSandboxMode(six,six.tranches[0]),'read-only');
   const writable=structuredClone(six);writable.tranches[0].forbiddenPaths=[];
   assert.throws(()=>assertPlan(freeze(writable)),/INVALID_BATCH_LENGTH/);
   // A valid standalone V2 shape must not reopen a signed single-slot chain.
   const switched=structuredClone(six);
   switched.maxExecutions=2;switched.tranches=structuredClone(child.tranches);
   switched.objectiveBudget!.maxTotalExecutions=7;
   Object.assign(switched.objectiveBudget!.amendment!,{schema:'GACM_OBJECTIVE_BUDGET_AMENDMENT_V2',newCeiling:7});
   assertPlan(freeze(switched));
   await assert.rejects(readObjectiveBudget(switched,root),/OBJECTIVE_SINGLE_SUCCESSOR_LINEAGE_DENIED/);
   await assert.rejects(readObjectiveBudget(writable,root),/OBJECTIVE_SINGLE_SUCCESSOR_LINEAGE_DENIED/);
   const ledger=await readObjectiveBudget(six,root);
   assert.equal(ledger.priorExecutions,5);assert.equal(ledger.remaining,1);
   assert.equal((await readObjectiveBudget(six,root,1)).remaining,0);
   assert.throws(()=>assertPlan(next(six,file5,hash5)),/INVALID_BATCH_LENGTH/);
   assert.equal(h(await readFile(file)),digest);assert.equal(h(await readFile(file5)),hash5);
  });
 }finally{await rm(root,{recursive:true,force:true});}
});
