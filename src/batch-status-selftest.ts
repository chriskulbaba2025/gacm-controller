import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {batchProofLocation,loadBoundBatchState} from './batch-proof.js';
import {frozenDigest,JsonBatchStateStore,type BatchPlan,type BatchState} from './batch-coordinator.js';
import {projectConfig} from './config.js';

test('proof resolver and status identity fail closed across shared root',async()=>{
 const previous=process.env.GACM_AUTONOMOUS_PROOF_ROOT;
 const root=await mkdtemp(path.join(os.tmpdir(),'gacm-bound-status-'));
 try{
  delete process.env.GACM_AUTONOMOUS_PROOF_ROOT;
  assert.equal(batchProofLocation('sandbox','batch-test').root,projectConfig('sandbox').proofRoot);
  process.env.GACM_AUTONOMOUS_PROOF_ROOT=root;
  const batchId='batch-test';
  const loc=batchProofLocation('sandbox',batchId);
  assert.equal(loc.root,root);
  assert.equal(loc.proofDirectory,batchProofLocation('prysm',batchId).proofDirectory);
  assert.equal(await loadBoundBatchState('sandbox',batchId),null);
  assert.throws(()=>batchProofLocation('sandbox','../escape'));
  const plan={schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId,project:'sandbox',repository:'test',
   startSha:'a'.repeat(40),approvedBranch:'test',model:'gpt-5.6-luna',reasoningEffort:'medium',
   maxExecutions:2,maxDurationSeconds:60,maxProviderSpendUsd:0,permitsProductionMutation:false,
   permitsPushMergeDeployPublish:false,permitsSubagents:false,tranches:[{id:'ONE',objective:'fixture',allowedPaths:['README.md'],forbiddenPaths:['.env'],maxAttempts:1,verificationContractDigest:'b'.repeat(64),executionRecipeDigest:'c'.repeat(64)}],
   approval:{approverId:'test-only',authorityRecord:'test-only',frozenDigest:''}} as BatchPlan;
  plan.approval.frozenDigest=frozenDigest(plan);
  const state:BatchState={schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId,frozenDigest:frozenDigest(plan),
   phase:'COMPLETE',trancheIndex:1,attempts:{ONE:1},familyAttempts:{},executionCount:1,startedAt:new Date().toISOString(),
   reservedSpendUsd:0,actualSpendUsd:0,inFlight:null,accepted:[{trancheId:'ONE',runId:'fixture-run',workspaceId:'fixture-workspace',changeDigest:'d'.repeat(64),evidenceRefs:['fixture-evidence']}],lastCandidate:null};
  await mkdir(loc.proofDirectory,{recursive:true});
  const store=new JsonBatchStateStore(loc.stateDirectory);
  await store.save(state);
  await assert.rejects(loadBoundBatchState('sandbox',batchId),/SCOPE_OR_IDENTITY_DENIED/);
  await writeFile(path.join(loc.proofDirectory,'frozen-plan.json'),JSON.stringify(plan));
  assert.deepEqual(await loadBoundBatchState('sandbox',batchId),state);
  await store.save({...state,trancheIndex:0,accepted:[],attempts:{},executionCount:0});
  await assert.rejects(loadBoundBatchState('sandbox',batchId),/BATCH_STATE_TERMINAL_CHECKPOINT_MISMATCH/);
  await store.save(state);
  await assert.rejects(loadBoundBatchState('prysm',batchId),/SCOPE_OR_IDENTITY_DENIED/);
  await store.save({...state,frozenDigest:'0'.repeat(64)});
  await assert.rejects(loadBoundBatchState('sandbox',batchId),/SCOPE_OR_IDENTITY_DENIED/);
 }finally{
  if(previous===undefined)delete process.env.GACM_AUTONOMOUS_PROOF_ROOT;
  else process.env.GACM_AUTONOMOUS_PROOF_ROOT=previous;
  await rm(root,{recursive:true,force:true});
 }
});
