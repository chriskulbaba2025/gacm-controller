import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {assertPlan,canonical,frozenDigest,BatchCoordinator,JsonBatchStateStore,type BatchPlan,type BatchState,type BatchAdapters} from './batch-coordinator.js';
import {standingRecordBody,standingWorkflowDigest,prepareStandingInvocation,verifyStandingApproval,claimStandingInvocation} from './standing-approval.js';

const actor='a0000000-0000-4000-8000-000000000004';
const first=new Date('2026-12-09T12:00:00Z'),later=new Date('2027-01-09T12:00:00Z');
const mk=(root:string)=>prepareStandingInvocation({
 schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId:'fixture',project:'prysm',repository:'https://example.invalid/fixture.git',
 startSha:'a'.repeat(40),approvedBranch:'fixture',existingWorkspace:{workspacePath:path.join(root,'worktree'),executionBranch:'fixture',bindingSha256:'b'.repeat(64),initialCandidateDigest:'c'.repeat(64)},
 businessDispatch:'BUSINESS_MCP_V1',standingAuthority:{schema:'GACM_STANDING_WORKFLOW_V1',governanceCommit:'d'.repeat(40),governanceDigest:'e'.repeat(64),principalId:actor},
 model:'gpt-5.6-luna',reasoningEffort:'medium',maxExecutions:2,maxDurationSeconds:3600,maxSessionDurationSeconds:600,maxProviderSpendUsd:0,
 estimatedProviderSpendUsd:0,permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,
 tranches:['T1','T2'].map(id=>({id,objective:'Read-only fixture',verificationContractDigest:'f'.repeat(64),executionRecipeDigest:'1'.repeat(64),allowedPaths:['package.json'],forbiddenPaths:['**'],maxAttempts:1})),
 approval:{authorityRecord:'standing-test-fixture-v1',approverId:'synthetic-only',frozenDigest:''}
},first);
function mutate(p:BatchPlan,delta:Partial<BatchPlan>){const m={...p,...delta,approval:{...p.approval}};m.approval.frozenDigest=frozenDigest(m);return m;}

test('standing signature is persistent but exact, independently authenticated, and revocable',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'standing-approval-fixture-'));
 try{
  const p=mk(dir),q=prepareStandingInvocation(p,later),{privateKey,publicKey}=generateKeyPairSync('ed25519');
  const key=publicKey.export({type:'spki',format:'pem'}).toString();
  const record=standingRecordBody(p,first.toISOString());
  const sig=sign(null,Buffer.from(canonical(record)),privateKey).toString('base64');
  const grant=path.join(dir,p.approval.authorityRecord+'.json');
  const bytes=JSON.stringify({...record,signature:sig});
  await writeFile(grant,bytes);
  const verify=(plan:BatchPlan,now=first,principal=actor)=>verifyStandingApproval(plan,frozenDigest(plan),dir,key,principal,now);
  assert.equal((await verify(p)).status,'PASS');
  assert.equal((await verify(q,later)).status,'PASS');
  assert.equal(standingWorkflowDigest(p),standingWorkflowDigest(q));
  assert.notEqual(frozenDigest(p),frozenDigest(q));
  assert.equal((await verify(p,later)).status,'HOLD');
  assert.equal((await verify(p,first,'a0000000-0000-4000-8000-000000000005')).status,'HOLD');
  assert.equal((await verify(mutate(p,{tranches:p.tranches.map(t=>({...t,objective:'Changed objective'}))}))).status,'HOLD');
  assert.equal((await verify(mutate(p,{standingAuthority:{...p.standingAuthority!,governanceCommit:'2'.repeat(40)}}))).status,'HOLD');
  assert.throws(()=>assertPlan(mutate(p,{maxProviderSpendUsd:1})),/READ_ONLY_ZERO_SPEND/);
  assert.throws(()=>assertPlan(mutate(p,{model:'other' as BatchPlan['model']})),/MODEL/);
  assert.throws(()=>assertPlan(mutate(p,{permitsProductionMutation:true as false})),/SIDE_EFFECT/);
  assert.throws(()=>assertPlan(mutate(p,{tranches:p.tranches.map(t=>({...t,forbiddenPaths:[]}))})),/READ_ONLY_ZERO_SPEND/);
  assert.equal((await verify(mutate(p,{batchId:p.batchId+'-duplicate'}))).status,'HOLD');
  await writeFile(grant,JSON.stringify({...record,signature:Buffer.alloc(64).toString('base64')}));
  assert.equal((await verify(p)).status,'HOLD');
  await writeFile(grant,bytes);
  await mkdir(path.join(dir,'standing-revoked'));
  await writeFile(path.join(dir,'standing-revoked',p.approval.authorityRecord+'.json'),'revoked');
  assert.equal((await verify(p)).status,'HOLD');
  assert.equal((await verify(q,later)).status,'HOLD');
  await rm(grant); await writeFile(grant,bytes);
  assert.equal((await verify(q,later)).status,'HOLD');
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('daily invocation ledger survives restart and rejects missing-state replay and changed proof root',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'standing-ledger-fixture-'));
 try{
  const p=mk(dir),q=prepareStandingInvocation(p,later),proof=path.join(dir,'proof');
  await claimStandingInvocation(p,dir,proof,null,first);
  await assert.rejects(claimStandingInvocation(p,dir,proof,null,first),/REPLAY_OR_INTERRUPTED/);
  const state={schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:p.batchId,frozenDigest:frozenDigest(p)} as BatchState;
  await claimStandingInvocation(p,dir,proof,state,first);
  await assert.rejects(claimStandingInvocation(p,dir,path.join(dir,'other'),state,first),/REPLAY_OR_INTERRUPTED/);
  await assert.rejects(claimStandingInvocation(p,dir,proof,state,later),/DAY_DENIED/);
  await claimStandingInvocation(q,dir,path.join(dir,'next-proof'),null,later);
  await assert.rejects(claimStandingInvocation(q,dir,path.join(dir,'next-proof'),null,later),/REPLAY_OR_INTERRUPTED/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('coordinator rechecks revocation after preflight, before verifier and before acceptance',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'standing-coordinator-fixture-'));
 try{
  for(const revokeAt of ['preflight','execute','verify'] as const){
   const p=mk(dir),store=new JsonBatchStateStore(path.join(dir,revokeAt));
   let revoked=false,executions=0,verifications=0;
   const candidate={workspaceId:p.existingWorkspace!.workspacePath,sourceSha:p.startSha,changeDigest:p.existingWorkspace!.initialCandidateDigest,changedPaths:[]};
   const adapter:BatchAdapters={
    async verifyApproval(plan,digest){return revoked?{status:'HOLD',authorityId:'',digest:''}:{status:'PASS',authorityId:plan.approval.authorityRecord,digest};},
    async preflight(){if(revokeAt==='preflight')revoked=true;},
    async execute(){executions++;if(revokeAt==='execute')revoked=true;return {status:'EXECUTED',runId:'synthetic',candidate,model:p.model,effort:p.reasoningEffort,actualSpendUsd:0};},
    async verifyCandidateScope(){},
    async verify(_p,t,r){verifications++;if(revokeAt==='verify')revoked=true;return {status:'PASS',issuerRole:'INDEPENDENT_VERIFIER',runId:r.runId,changeDigest:candidate.changeDigest,contractDigest:t.verificationContractDigest,evidenceRefs:['synthetic']};},
    async revalidateAccepted(){throw Error('unexpected revalidation');}
   };
   const state=await new BatchCoordinator(adapter,store,()=>first).run(p);
   assert.equal(state.phase,'HOLD');
   assert.equal(state.accepted.length,0);
   assert.match(state.reason!,/STANDING_AUTHORITY_REVOKED/);
   assert.equal(executions,revokeAt==='preflight'?0:1);
   assert.equal(verifications,revokeAt==='verify'?1:0);
  }
 }finally{await rm(dir,{recursive:true,force:true});}
});
