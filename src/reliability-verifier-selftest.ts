import test from 'node:test';
import assert from 'node:assert/strict';
import {BatchCoordinator,JsonBatchStateStore,frozenDigest,type BatchAdapters,type BatchPlan,type ExecutionReceipt} from './batch-coordinator.js';
import {classifyVerifierFailure,type VerifierControlEvidence} from './verifier-diagnostics.js';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const base:VerifierControlEvidence={exitCode:1,candidateBefore:'candidate',candidateAfter:'candidate',
 receipt:{checkId:'check-a',candidate:'candidate',after:'candidate',code:1,termination:null,stdout:'not ok',stderr:''},
 controls:{verifierIdentity:true,contractIdentity:true,authorityCurrent:true,actionAuthorized:true,
  budgetAvailable:true,dependencyAvailable:true,receiptIntegrity:true}};

test('exact receipt controls distinguish product and verifier failures',()=>{
 assert.equal(classifyVerifierFailure(base),'PRODUCT_DEFECT');
 assert.equal(classifyVerifierFailure({...base,controls:{...base.controls,receiptIntegrity:false}}),'VERIFIER_DEFECT');
 assert.equal(classifyVerifierFailure({...base,termination:'TIMEOUT',exitCode:null,receipt:{...base.receipt,termination:'TIMEOUT'}}),'INFRASTRUCTURE_FAILURE');
 assert.equal(classifyVerifierFailure({...base,candidateAfter:'changed'}),'SECURITY_AUTHORITY_FAILURE');
 assert.equal(classifyVerifierFailure({...base,controls:{...base.controls,budgetAvailable:false}}),'BUDGET_STOP');
 assert.equal(classifyVerifierFailure({...base,receipt:{...base.receipt,code:2}}),'UNKNOWN_EVIDENCE');
});

function plan():BatchPlan{return {schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId:'sr02-family-control',project:'sandbox',
 repository:'https://github.com/example/sandbox.git',startSha:'a'.repeat(40),approvedBranch:'main',originalObjective:'classify exact verifier outcomes',
 model:'gpt-5.6-luna',reasoningEffort:'medium',maxExecutions:6,maxDurationSeconds:600,maxProviderSpendUsd:0,
 permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,tranches:[
  {id:'T1',objective:'one',verificationContractDigest:'1'.repeat(64),executionRecipeDigest:'2'.repeat(64),allowedPaths:['src/**'],forbiddenPaths:['.env'],maxAttempts:3},
  {id:'T2',objective:'two',verificationContractDigest:'3'.repeat(64),executionRecipeDigest:'4'.repeat(64),allowedPaths:['src/**'],forbiddenPaths:['.env'],maxAttempts:3}],
 approval:{approverId:'owner',authorityRecord:'approval',frozenDigest:''}} as BatchPlan;}

test('unrelated failure families do not share allowance; same family resets on three failures',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'sr02-verifier-'));
 try{
  const p=plan();p.approval.frozenDigest=frozenDigest(p);
  const candidate={workspaceId:'fixture',sourceSha:p.startSha,changeDigest:'b'.repeat(64),changedPaths:[]};
  const adapters:BatchAdapters={
   verifyApproval:async(_p,digest)=>({status:'PASS',authorityId:'approval',digest}),
   preflight:async()=>{},
   execute:async(_p,t,a,runId)=>({runId,candidate,model:p.model,effort:p.reasoningEffort,status:'EXECUTED'} as ExecutionReceipt),
   verify:async(_p,t,r)=>({status:'FAIL',issuerRole:'INDEPENDENT_VERIFIER',runId:r.runId,changeDigest:r.candidate.changeDigest,
    contractDigest:t.verificationContractDigest,evidenceRefs:['receipt'],defectFamily:t.id,reason:'exact receipt failure'}),
   verifyCandidateScope:async()=>{},
   revalidateAccepted:async()=>({status:'PASS',issuerRole:'INDEPENDENT_VERIFIER',candidateChangeDigest:candidate.changeDigest,acceptedTrancheIds:[],evidenceRefs:['receipt']})
  };
  const state=await new BatchCoordinator(adapters,new JsonBatchStateStore(root)).run(p);
  assert.equal(state.reason,'THREE_FAILED_REPAIRS_RESET_DIAGNOSIS_REQUIRED');
  assert.equal(state.familyAttempts.T1,3);
  assert.equal(state.familyAttempts.T2,undefined);
 }finally{await rm(root,{recursive:true,force:true});}
});
