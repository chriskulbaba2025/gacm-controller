import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {BatchCoordinator,JsonBatchStateStore,canonical,frozenDigest,type BatchAdapters,type BatchPlan,type ExecutionReceipt,type FrozenTranche} from './batch-coordinator.js';

const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
function plan(batchId:string,recovery?:FrozenTranche['verificationRecovery']):BatchPlan{
 const tranches=[1,2].map(n=>({id:'T'+n,objective:'bounded recovery fixture',verificationContractDigest:hash('contract'+n),executionRecipeDigest:hash('recipe'+n),allowedPaths:['src/**'],forbiddenPaths:['.env'],maxAttempts:1,...(n===1&&recovery?{verificationRecovery:recovery}:{})}));
 const p={schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId,project:'sandbox',repository:'https://github.com/example/sandbox.git',startSha:'a'.repeat(40),approvedBranch:'main',model:'gpt-5.6-luna',reasoningEffort:'medium',maxExecutions:2,maxDurationSeconds:60,maxProviderSpendUsd:0,permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,tranches:tranches as FrozenTranche[],approval:{approverId:'owner',authorityRecord:'approval',frozenDigest:''}} as BatchPlan;
 p.approval.frozenDigest=frozenDigest(p);return p;
}
function adapters(recovery:boolean){
 let executions=0,verifications=0;
 const api:BatchAdapters={
  verifyApproval:async(p,d)=>({status:'PASS',authorityId:p.approval.authorityRecord,digest:d}),
  preflight:async()=>{},
  execute:async(p,t,a,op,prior)=>{executions++;return {runId:p.batchId+'-'+t.id+'-'+a,candidate:{workspaceId:'same',sourceSha:p.startSha,changeDigest:hash(t.id+String(a)),changedPaths:['src/recovery.ts']},model:p.model,effort:p.reasoningEffort,status:'EXECUTED'}},
  verify:async(p,t,r)=>{verifications++;const hold=recovery&&t.id==='T1'&&verifications===1;return {status:hold?'HOLD':'PASS',issuerRole:'INDEPENDENT_VERIFIER',runId:r.runId,changeDigest:r.candidate.changeDigest,contractDigest:t.verificationContractDigest,evidenceRefs:['evidence-'+verifications],defectFamily:hold?'INFRASTRUCTURE_FAILURE':undefined,reason:hold?'VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT':undefined}},
  verifyCandidateScope:async()=>{},
  revalidateAccepted:async(_p,s,c)=>({status:'PASS',issuerRole:'INDEPENDENT_VERIFIER',candidateChangeDigest:c.changeDigest,acceptedTrancheIds:s.accepted.map(x=>x.trancheId),evidenceRefs:['revalidated']})
 };
 return {api,get executions(){return executions},get verifications(){return verifications}};
}

test('verification recovery retries only the verifier and preserves candidate counters',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'gacm-recovery-'));
 try{
  const p=plan('recovery-'+Date.now(),{schema:'GACM_VERIFICATION_RECOVERY_V1',maxRetries:2,eligibleFailures:['INFRASTRUCTURE','INTERRUPTED'],effectScope:'LOCAL_ZERO_SPEND'});
  const a=adapters(true),s=await new BatchCoordinator(a.api,new JsonBatchStateStore(dir)).run(p);
  assert.equal(s.phase,'COMPLETE');assert.equal(a.executions,2);assert.equal(a.verifications,3);
  assert.equal(s.attempts.T1,1);assert.equal(s.executionCount,2);assert.equal(s.accepted.length,2);
  assert.ok(s.intents?.some(x=>x.kind==='VERIFICATION'));assert.ok(s.outcomes?.some(x=>x.status==='HOLD'));
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('legacy non-opt-in verifier HOLD remains fail-closed',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'gacm-legacy-hold-'));
 try{
  const p=plan('legacy-'+Date.now());const a=adapters(true);
  const s=await new BatchCoordinator(a.api,new JsonBatchStateStore(dir)).run(p);
  assert.equal(s.phase,'HOLD');assert.equal(s.reason,'VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT');assert.equal(a.executions,1);assert.equal(a.verifications,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('recovery opt-in rejects paid or external scope',async()=>{
 const p=plan('invalid-'+Date.now(),{schema:'GACM_VERIFICATION_RECOVERY_V1',maxRetries:1,eligibleFailures:['INFRASTRUCTURE'],effectScope:'LOCAL_ZERO_SPEND'});
 p.maxProviderSpendUsd=1;p.approval.frozenDigest=frozenDigest(p);
 await assert.rejects(()=>new BatchCoordinator(adapters(false).api,new JsonBatchStateStore(path.join(os.tmpdir(),'unused'))).run(p),/INVALID_VERIFICATION_RECOVERY_OPT_IN/);
});
