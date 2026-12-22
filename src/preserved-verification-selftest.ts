import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {BatchCoordinator,JsonBatchStateStore,canonical,frozenDigest,type BatchPlan,type BatchAdapters} from './batch-coordinator.js';
import {eligiblePreserved,bindPreserved,claimPreserved,stateDigest} from './preserved-verification.js';

const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
async function example(root:string){
 const hashes={'app/one.js':hash('one')},digest=hash(canonical(hashes));
 const p:BatchPlan={schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId:'preserve-test',project:'test-app',
  repository:'https://github.com/example/test.git',approvedBranch:'local',startSha:'a'.repeat(40),
  projectAttachmentDigest:hash('attachment'),governanceDigest:hash('gov'),governanceCommit:'b'.repeat(40),
  existingWorkspace:{workspacePath:root,executionBranch:'local',bindingSha256:hash('ws'),initialCandidateDigest:hash('{}')},
  preparationProtocol:'GACM_CANONICAL_PREPARATION_V1',originalObjective:'test',requiredCriteria:['T1','T2'],
  objectiveBudget:{schema:'GACM_OBJECTIVE_BUDGET_V1',familyId:hash('budget'),priorBatchIds:[],maxTotalExecutions:2},
  readinessProtocol:{schema:'GACM_DESIGN_READINESS_PROTOCOL_V1',policyDigest:hash('policy'),policyPath:'policy.json',
   receiptPath:'plans/preserve-test.readiness.json',minimumIndependentScore:97},
  executorPolicy:{schema:'GACM_EXECUTOR_POLICY_V1',start:{model:'gpt-6.2-astra',reasoningEffort:'high'}},
  model:'gpt-6.2-astra',reasoningEffort:'high',maxExecutions:2,maxDurationSeconds:600,maxProviderSpendUsd:0,
  permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,
  tranches:['T1','T2'].map(id=>({id,objective:id,verificationContractDigest:hash(id),executionRecipeDigest:hash('r'+id),
   allowedPaths:[id==='T1'?'app/one.js':'app/two.js'],forbiddenPaths:['.env'],maxAttempts:1})),
  approval:{approverId:'test',authorityRecord:'test-approval',frozenDigest:''}};
 const planDigest=p.approval.frozenDigest=frozenDigest(p),calls:string[]=[];
 const store=new JsonBatchStateStore(path.join(root,'state'));
 const adapters:BatchAdapters={
  verifyApproval:async()=>({status:'PASS',authorityId:p.approval.authorityRecord,digest:planDigest}),
  preflight:async()=>{},verifyCandidateScope:async()=>{},
  execute:async(_,t,n,operationId)=>{
   calls.push(t.id);
   const runId=p.batchId+'-'+t.id+'-'+n,model=p.model,effort=p.reasoningEffort;
   const candidate={workspaceId:root,sourceSha:p.startSha,changeDigest:digest,changedPaths:Object.keys(hashes)};
   if(t.id==='T2')return {status:'EXECUTED',runId,model,effort,candidate:{...candidate,changeDigest:hash('two')}};
   const file=(s:string)=>path.join(root,runId+'-'+s);
   const classification=JSON.stringify({schema:'GACM_EXECUTOR_FAILURE_CLASSIFICATION_V1',exitCode:0,termination:null,
    verdict:'HOLD',failureClass:'ENVIRONMENT_OR_DEPENDENCY',detail:'EXECUTOR_REQUIRED_TOOL_UNAVAILABLE',runId,
    candidateDigest:digest,logSha256:hash('log'),finalSha256:hash('final')});
   await writeFile(file('executor-classification.json'),classification);
   await writeFile(file('usage.json'),JSON.stringify({schema:'GACM_CODEX_USAGE_V1',runId,operationId,planDigest,
    dispatchAttempted:true,model,effort,maxExternalProviderSpendUsd:0}));
   await writeFile(file('codex.log'),'log');await writeFile(file('final.txt'),'final');
   return {status:'BLOCKED',model,effort,runId,candidate,failureClass:'ENVIRONMENT_OR_DEPENDENCY',
    failureReason:'ENVIRONMENT_OR_DEPENDENCY:EXECUTOR_REQUIRED_TOOL_UNAVAILABLE',
    failureEvidence:{path:file('executor-classification.json'),sha256:hash(classification)}};
  },
  verify:async(_,t,r)=>({status:'PASS',issuerRole:'INDEPENDENT_VERIFIER',runId:r.runId,changeDigest:r.candidate.changeDigest,
    contractDigest:t.verificationContractDigest,evidenceRefs:['test'],authorityCurrent:true,receiptValid:true,
    receiptObjectiveId:'test',objectiveId:'test',receiptCandidateDigest:r.candidate.changeDigest,criteria:{[t.id]:'PASS'}}),
  revalidateAccepted:async(_,s,c)=>({status:'PASS',issuerRole:'INDEPENDENT_VERIFIER',acceptedTrancheIds:s.accepted.map(x=>x.trancheId),
    candidateChangeDigest:c.changeDigest,criteria:{T1:'PASS'},evidenceRefs:['test']})
 };
 const snap={hashes,digest,names:Object.keys(hashes)};
 adapters.verifyPreserved=async(_,s,e)=>{
  const b=await bindPreserved(p,s,e,root,snap);
  await claimPreserved(b);
  return adapters.verify(p,p.tranches[0],b.receipt);
 };
 const coordinator=new BatchCoordinator(adapters,store);
 const s=await coordinator.run(p);
 assert.equal(s.phase,'HOLD',String(s.reason));assert.deepEqual(calls,['T1']);
 return {s,p,adapters,coordinator,calls,snap,e:stateDigest(s)};
}
for(const scenario of ['recover','drift','revoked','refused','wrong receipt','repeat claim']){
 test('preserved candidate: '+scenario,async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'preserved-test-'));
  try{
   const {p,s,coordinator,calls,adapters,snap,e}=await example(root);
   const resume=()=>coordinator.run(p,{verifyPreserved:e});
   if(scenario==='recover'){
    const done=await resume();
    assert.equal(done.phase,'COMPLETE',String(done.reason));assert.equal(done.executionCount,2);
    assert.deepEqual(done.accepted.map(a=>a.trancheId),['T1','T2']);assert.deepEqual(calls,['T1','T2']);
    await assert.rejects(resume);assert.deepEqual(calls,['T1','T2']);return;
   }
   if(scenario==='revoked'){
    adapters.verifyApproval=async()=>({status:'PASS',authorityId:'other',digest:frozenDigest(p)});
    await assert.rejects(resume,/APPROVAL_INVALID/);
   }else if(scenario==='drift'){
    await assert.rejects(coordinator.run(p,{verifyPreserved:hash('wrong')}),/STATE_DRIFT/);
    await assert.rejects(coordinator.run(p,{verifyPreserved:e,confirmRecovery:'ENVIRONMENT_OR_DEPENDENCY'}));
    for(const patch of [{actualSpendUsd:1},{attempts:{}},{reason:'OTHER'},{outcomes:[{}]}]){
     const bad=Object.assign(structuredClone(s),patch);
     assert.throws(()=>eligiblePreserved(p,bad,stateDigest(bad)));
    }
    await assert.rejects(bindPreserved(p,s,e,root,{...snap,hashes:{}}),/CANDIDATE_DRIFT/);
    await writeFile(path.join(root,s.inFlight!.runId+'-final.txt'),'changed');
    await assert.rejects(resume,/DISPATCH_EVIDENCE_DRIFT/);
   }else if(scenario==='repeat claim'){
    const b=await bindPreserved(p,s,e,root,snap);
    await claimPreserved(b);await assert.rejects(resume,/EEXIST/);
   }else{
    const original=adapters.verify;
    adapters.verify=async(...a)=>({...await original(...a),...(scenario==='refused'?{status:'HOLD' as const}:{receiptValid:false})});
    const stopped=await resume();assert.equal(stopped.phase,'HOLD');assert.equal(stopped.accepted.length,0);
   }
   assert.deepEqual(calls,['T1']);
  }finally{await rm(root,{recursive:true,force:true});}
 });
}
