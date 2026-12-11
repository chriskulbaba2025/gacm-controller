import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {BatchCoordinator,JsonBatchStateStore,frozenDigest,type BatchAdapters,type BatchPlan} from './batch-coordinator.js';

function plan():BatchPlan{
 const p:BatchPlan={schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId:'deadline-regression',project:'gacm',repository:'https://github.com/owner/repo.git',startSha:'a'.repeat(40),approvedBranch:'candidate',model:'gpt-5.6-luna',reasoningEffort:'medium',maxExecutions:2,maxDurationSeconds:1,maxProviderSpendUsd:0,permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,tranches:[1,2].map(i=>({id:'T'+i,objective:'T'+i,verificationContractDigest:String(i).repeat(64),executionRecipeDigest:'f'.repeat(64),allowedPaths:['src/**'],forbiddenPaths:['.env'],maxAttempts:1})),approval:{approverId:'owner',authorityRecord:'human-approval',frozenDigest:''}};
 p.approval.frozenDigest=frozenDigest(p);return p;
}

test('expiry at preflight admits no dispatch or acceptance',async()=>{
 const p=plan(),started=Date.parse('2026-12-11T00:00:00.000Z');let now=started,dispatches=0;
 const candidate={workspaceId:'same',sourceSha:p.startSha,changeDigest:'a'.repeat(64),changedPaths:[]};
 const adapters:BatchAdapters={
  verifyApproval:async(plan,digest)=>({status:'PASS',authorityId:plan.approval.authorityRecord,digest}),
  preflight:async()=>{now=started+1000},
  execute:async()=>{dispatches++;return {runId:'run',candidate,model:p.model,effort:p.reasoningEffort,status:'EXECUTED'}},
  verifyCandidateScope:async()=>{},
  verify:async(plan,tranche,receipt)=>({status:'PASS',issuerRole:'INDEPENDENT_VERIFIER',runId:receipt.runId,changeDigest:receipt.candidate.changeDigest,contractDigest:tranche.verificationContractDigest,evidenceRefs:['proof']}),
  revalidateAccepted:async(plan,state,candidate)=>({status:'PASS',issuerRole:'INDEPENDENT_VERIFIER',candidateChangeDigest:candidate.changeDigest,acceptedTrancheIds:state.accepted.map(x=>x.trancheId),evidenceRefs:['recheck']})
 };
 const state=await new BatchCoordinator(adapters,new JsonBatchStateStore(await mkdtemp(path.join(os.tmpdir(),'gacm-deadline-'))),()=>new Date(now)).run(p);
 assert.equal(state.phase,'HOLD');assert.equal(state.reason,'BATCH_DURATION_LIMIT');assert.equal(dispatches,0);assert.equal(state.accepted.length,0);
});
