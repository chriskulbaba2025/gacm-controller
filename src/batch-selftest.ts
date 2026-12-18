/** No paid models or provider calls: fail-closed coordinator regression. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {generateKeyPairSync,sign} from 'node:crypto';
import {BatchCoordinator,JsonBatchStateStore,canonical,frozenDigest,type BatchPlan,
 type BatchAdapters,type Candidate,type BatchState} from './batch-coordinator.js';
import {verifyBatchApproval} from './batch-live.js';
import {ActionGate,recipeDigest,type Recipe} from './batch-action-gate.js';

function plan(n=3):BatchPlan {
 const p:BatchPlan={schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId:'unit-batch',
  project:'gacm',repository:'https://github.com/owner/repo.git',
  startSha:'a'.repeat(40),approvedBranch:'candidate',
  model:'gpt-5.6-luna',reasoningEffort:'medium',maxExecutions:8,maxDurationSeconds:600,maxProviderSpendUsd:0,
  permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,
  tranches:Array.from({length:n},(_,i)=>({id:'T'+(i+1),objective:'Tranche '+(i+1),
   verificationContractDigest:String(i+1).repeat(64),executionRecipeDigest:'f'.repeat(64),allowedPaths:['src/**'],forbiddenPaths:['.env'],
   maxAttempts:3})),approval:{approverId:'owner',authorityRecord:'human-approval-1',frozenDigest:''}};
 p.approval.frozenDigest=frozenDigest(p);return p;
}
function candidate(n:number):Candidate{
 return {workspaceId:'same-worktree',sourceSha:'a'.repeat(40),changeDigest:String(n).padStart(64,'0'),
  changedPaths:['src/core.ts']};
}
function adapters(over:Partial<BatchAdapters>={},events:string[]=[]):BatchAdapters{
 let n=0;
 return {verifyApproval:async(p,d)=>({status:'PASS',authorityId:p.approval.authorityRecord,digest:d}),
  preflight:async()=>{events.push('preflight');},
  execute:async(p,t,a,op,previous)=>{events.push(t.id+':'+a+':'+(previous?.workspaceId||'NEW'));
   return {runId:'run-'+(++n),candidate:candidate(n),model:p.model,effort:p.reasoningEffort,status:'EXECUTED'};},
  verifyCandidateScope:async()=>{events.push('scope');},
  verify:async(p,t,r)=>({status:'PASS',issuerRole:'INDEPENDENT_VERIFIER',runId:r.runId,
    changeDigest:r.candidate.changeDigest,contractDigest:t.verificationContractDigest,evidenceRefs:['proof']}),
  revalidateAccepted:async(p,s,c)=>({status:'PASS',issuerRole:'INDEPENDENT_VERIFIER',
    candidateChangeDigest:c.changeDigest,acceptedTrancheIds:s.accepted.map(x=>x.trancheId),
    evidenceRefs:['recheck']}),
  reconcileExecutionEffect:async()=> 'NO_EFFECT' as const,...over};
}
async function runner(over:Partial<BatchAdapters>={},events:string[]=[]){
 const store=new JsonBatchStateStore(await mkdtemp(path.join(os.tmpdir(),'gacm-batch-')));
 return {run:new BatchCoordinator(adapters(over,events),store),store};
}
test('three tranches, same worktree, proof and advancement',async()=>{
 const events:string[]=[],r=await runner({},events),s=await r.run.run(plan());
 assert.equal(s.phase,'COMPLETE');assert.equal(s.executionCount,3);
 assert.deepEqual(s.accepted.map(x=>x.trancheId),['T1','T2','T3']);
 assert.deepEqual(events.filter(x=>x.startsWith('T')),['T1:1:NEW','T2:1:same-worktree','T3:1:same-worktree']);
});
test('progress reports persisted acceptance before actual next dispatch, never calls an accepted tranche RUNNING again',async()=>{
 const p=plan(2),dir=await mkdtemp(path.join(os.tmpdir(),'gacm-progress-')),store=new JsonBatchStateStore(dir),events:string[]=[];
 const api=adapters({},events);const progress:import('./batch-coordinator.js').BatchProgress[]=[];
 const runner=new BatchCoordinator(api,store,undefined,e=>{progress.push(e);events.push(e.phase+':'+e.trancheId);});
 try{const s=await runner.run(p);assert.equal(s.phase,'COMPLETE');assert.deepEqual(progress.map(e=>[e.phase,e.trancheId,e.accepted]),[['RUNNING','T1',0],['PASS','T1',1],['RUNNING','T2',1],['PASS','T2',2]]);assert.ok(events.indexOf('PASS:T1')<events.indexOf('RUNNING:T2'));assert.equal(progress[1].nextTrancheId,'T2');assert.equal(progress[3].nextTrancheId,undefined);await runner.run(p);assert.equal(progress.length,4);}finally{await import('node:fs/promises').then(x=>x.rm(dir,{recursive:true,force:true}));}
});
test('terminal state serialization is valid JSON and status reloads',async()=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'gacm-status-'));
 const store=new JsonBatchStateStore(directory);
 const state:BatchState={schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:'status-batch',
  frozenDigest:'a'.repeat(64),phase:'COMPLETE',trancheIndex:1,attempts:{T1:1},familyAttempts:{},
  executionCount:1,startedAt:new Date().toISOString(),reservedSpendUsd:0,actualSpendUsd:0,
  inFlight:null,accepted:[],lastCandidate:null,reason:undefined};
 await store.save(state);
 const raw=await readFile(path.join(directory,'status-batch.json'),'utf8');
 assert.doesNotThrow(()=>JSON.parse(raw));
 assert.ok(!raw.includes('undefined'));
 const {reason:_reason,...expected}=state;
 assert.deepEqual(await store.load('status-batch'),expected);
});
test('failed independent audit repairs before continuing',async()=>{
 let i=0;const events:string[]=[],r=await runner({verify:async(p,t,x)=>({status:++i===1?'FAIL':'PASS',
 issuerRole:'INDEPENDENT_VERIFIER',runId:x.runId,changeDigest:x.candidate.changeDigest,
 contractDigest:t.verificationContractDigest,evidenceRefs:['independent'],defectFamily:'TYPECHECK'})},events);
 const s=await r.run.run(plan(2));assert.equal(s.phase,'COMPLETE');assert.equal(s.executionCount,3);
 assert.deepEqual(events.filter(x=>x.startsWith('T')),['T1:1:NEW','T1:2:same-worktree','T2:1:same-worktree']);
});
test('executor PASS cannot replace independent verification',async()=>{
 const r=await runner({verify:async(p,t,x)=>({status:'PASS',issuerRole:'EXECUTOR',runId:x.runId,
 changeDigest:x.candidate.changeDigest,contractDigest:t.verificationContractDigest,evidenceRefs:['invented']})});
 const s=await r.run.run(plan());assert.equal(s.phase,'HOLD');assert.equal(s.trancheIndex,0);
});
test('accepted tranche currentness is verified on new candidate',async()=>{
 const r=await runner({revalidateAccepted:async(p,s,c)=>({status:'FAIL',
  issuerRole:'INDEPENDENT_VERIFIER',candidateChangeDigest:c.changeDigest,
  acceptedTrancheIds:s.accepted.map(x=>x.trancheId),evidenceRefs:['regressed']})});
 const s=await r.run.run(plan());assert.equal(s.phase,'HOLD');assert.equal(s.trancheIndex,1);
});
test('unapproved model rejected prior to any dispatch',async()=>{
 const p=plan();(p as any).model='gpt-5.6';p.approval.frozenDigest=frozenDigest(p);
 const r=await runner();await assert.rejects(r.run.run(p),/MODEL/);
});
test('interrupted in-flight action is not replayed',async()=>{
 const p=plan(),r=await runner();
 const state:BatchState={schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:p.batchId,
 frozenDigest:frozenDigest(p),phase:'EXECUTING',trancheIndex:0,attempts:{T1:1},
 familyAttempts:{},executionCount:1,reservedSpendUsd:0,actualSpendUsd:0,startedAt:new Date().toISOString(),
 inFlight:{trancheId:'T1',operationId:'already-dispatched'},accepted:[],lastCandidate:null};
 await r.store.save(state);const s=await r.run.run(p);
 assert.equal(s.phase,'HOLD');assert.equal(s.executionCount,1);
});
test('executor-blocked T3 resumes after accepted prior tranches',async()=>{
 const p=plan(3),events:string[]=[],r=await runner({},events);
 const prior1=candidate(1),prior2=candidate(2);
 const state:BatchState={schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:p.batchId,
 frozenDigest:frozenDigest(p),phase:'HOLD',trancheIndex:2,attempts:{T1:1,T2:1,T3:1},
 familyAttempts:{},executionCount:3,reservedSpendUsd:0,actualSpendUsd:0,startedAt:new Date().toISOString(),
 inFlight:{trancheId:'T3',operationId:'t3-dispatch',runId:'batch-t3-1'},
 accepted:[{trancheId:'T1',runId:'run-1',workspaceId:'same-worktree',changeDigest:prior1.changeDigest,evidenceRefs:['t1-proof']},
  {trancheId:'T2',runId:'run-2',workspaceId:'same-worktree',changeDigest:prior2.changeDigest,evidenceRefs:['t2-proof']}],
 lastCandidate:prior2,reason:'EXECUTOR_BLOCKED:EXECUTOR_EXIT_OR_HOLD_1'};
 await r.store.save(state);
 const resumed=await r.run.run(p,{confirmRecovery:'LEGACY_UNCLASSIFIED'}); // Charter E: legacy holds need explicit confirmation
 assert.equal(resumed.phase,'COMPLETE');
 assert.equal(resumed.executionCount,4);
 assert.deepEqual(events.filter(x=>x.startsWith('T')),['T3:2:same-worktree']);
 assert.deepEqual(resumed.accepted.map(x=>x.trancheId),['T1','T2','T3']);
});
test('executor recovery fails closed without effect reconciliation',async()=>{
 const p=plan(2),r=await runner({reconcileExecutionEffect:undefined});
 const state:BatchState={schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:p.batchId,
  frozenDigest:frozenDigest(p),phase:'HOLD',trancheIndex:0,attempts:{T1:1},familyAttempts:{},executionCount:1,
  reservedSpendUsd:0,actualSpendUsd:0,startedAt:new Date().toISOString(),inFlight:{trancheId:'T1',operationId:'op',runId:'run'},accepted:[],lastCandidate:null,
  reason:'EXECUTOR_BLOCKED:EXECUTOR_EXIT_OR_HOLD_1'};
 await r.store.save(state);const stopped=await r.run.run(p,{confirmRecovery:'LEGACY_UNCLASSIFIED'});
 assert.equal(stopped.phase,'HOLD');assert.equal(stopped.reason,'EXECUTOR_EFFECT_RECONCILIATION_UNAVAILABLE');
});
test('executor recovery fails closed when effect is unknown',async()=>{
 const p=plan(2),r=await runner({reconcileExecutionEffect:async()=> 'UNKNOWN'});
 const state:BatchState={schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:p.batchId,
  frozenDigest:frozenDigest(p),phase:'HOLD',trancheIndex:0,attempts:{T1:1},familyAttempts:{},executionCount:1,
  reservedSpendUsd:0,actualSpendUsd:0,startedAt:new Date().toISOString(),inFlight:{trancheId:'T1',operationId:'op',runId:'run'},accepted:[],lastCandidate:null,
  reason:'EXECUTOR_BLOCKED:EXECUTOR_EXIT_OR_HOLD_1'};
 await r.store.save(state);const stopped=await r.run.run(p,{confirmRecovery:'LEGACY_UNCLASSIFIED'});
 assert.equal(stopped.phase,'HOLD');assert.equal(stopped.reason,'EXECUTOR_EFFECT_RECONCILIATION_UNRESOLVED');
});
test('missing signature cannot approve and valid Ed25519 signature can',async()=>{
 const p=plan(),root=await mkdtemp(path.join(os.tmpdir(),'gacm-sign-'));
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 process.env.GACM_BATCH_APPROVAL_DIR=root;
 process.env.GACM_BATCH_APPROVER_PUBLIC_KEY=publicKey.export({type:'spki',format:'pem'}).toString();
 const digest=frozenDigest(p);
 assert.equal((await verifyBatchApproval(p,digest)).status,'HOLD');
 const record={schema:'GACM_SIGNED_BATCH_APPROVAL_V1',status:'APPROVED',batchId:p.batchId,
  authorityId:p.approval.authorityRecord,approverId:p.approval.approverId,frozenDigest:digest,
  expiresAt:'2099-01-01T00:00:00Z'};
 const signature=sign(null,Buffer.from(canonical(record)),privateKey).toString('base64');
 await writeFile(path.join(root,p.approval.authorityRecord+'.json'),JSON.stringify({...record,signature}));
 assert.equal((await verifyBatchApproval(p,digest)).status,'PASS');
 const bad={...record,status:'REVOKED',signature};
 await writeFile(path.join(root,p.approval.authorityRecord+'.json'),JSON.stringify(bad));
 assert.equal((await verifyBatchApproval(p,digest)).status,'HOLD');
 delete process.env.GACM_BATCH_APPROVAL_DIR;delete process.env.GACM_BATCH_APPROVER_PUBLIC_KEY;
});


test('per-action recipe authorizes only exact frozen action and ordered transitions',()=>{
 const p=plan(2);const rules=(kind:string,tool:string,params:string[])=>[{
  action_kind:kind,tools:[tool],target_patterns:[p.repository],
  parameter_constraints:{allowed_keys:params,required_keys:params,exact:{tranche:'T1'}},judgment_slot_id:null
 }];
 const recipe:Recipe={schema:'GACM_EXECUTION_RECIPE_V1',recipe_id:'recipe-T1',version:'1',
  state:'FROZEN',work_unit_id:'T1',mutation_policy:'GOVERNED_REFREEZE_REQUIRED',
  steps:[{step_id:'exec',sequence:1,allowed_actions:rules('CODEX_EXECUTE','codex-cli',['tranche']),
    bounded_judgment_slots:[],acceptable_prior_states:['EXECUTION'],expected_result_states:['EXECUTED'],
    evidence_requirements:['codex-log'],stop_conditions:['authority-drift']},
   {step_id:'verify',sequence:2,allowed_actions:rules('INDEPENDENT_VERIFY','gacm-local-verifier',['tranche']),
    bounded_judgment_slots:[],acceptable_prior_states:['EXECUTION'],expected_result_states:['VERIFIED'],
    evidence_requirements:['verifier-log'],stop_conditions:['evidence-drift']}]};
 assert.match(recipeDigest(recipe),/^[a-f0-9]{64}$/);
 recipe.steps[1].allowed_actions[0].parameter_constraints.allowed_values={tranche:['T1']};
 const gate=new ActionGate(recipe,'T1');
 const exec={action_id:'a1',step_id:'exec',action_kind:'CODEX_EXECUTE',tool:'codex-cli',
   target:p.repository,parameters:{tranche:'T1'}};
 assert.equal(gate.authorize(exec),'ALLOW');
 gate.recordResult('a1','EXECUTED',['log']);
 assert.equal(gate.currentStep.step_id,'verify');
 const v={...exec,action_id:'a2',step_id:'verify',action_kind:'INDEPENDENT_VERIFY',
  tool:'gacm-local-verifier'};
 assert.equal(gate.authorize(v),'ALLOW');
 gate.recordResult('a2','VERIFIED',['test-log']);
 assert.equal(gate.authorityState,'VERIFICATION');
 assert.equal(gate.authorizeVerificationRetry({...v,action_id:'retry'}),'ALLOW');
 assert.throws(()=>gate.authorizeVerificationRetry({...v,action_id:'bad-retry',parameters:{tranche:'OTHER'}}),/RECOVERY_ACTION_AUTHORITY_DENIED/);
 assert.throws(()=>gate.authorize(exec),/ACTION_AUTHORITY_DENIED/);
});
test('per-action gate denies unapproved action before execution',()=>{
 const r:Recipe={schema:'GACM_EXECUTION_RECIPE_V1',recipe_id:'gate',version:'1',state:'FROZEN',
 work_unit_id:'T1',mutation_policy:'GOVERNED_REFREEZE_REQUIRED',steps:[{
 step_id:'run',sequence:1,bounded_judgment_slots:[],acceptable_prior_states:['EXECUTION'],
 expected_result_states:['EXECUTED'],evidence_requirements:['log'],stop_conditions:['stop'],
 allowed_actions:[{action_kind:'CODEX_EXECUTE',tools:['codex-cli'],target_patterns:['repo'],
 parameter_constraints:{allowed_keys:['tranche'],required_keys:['tranche'],exact:{tranche:'T1'}},
 judgment_slot_id:null}]}]};
 const gate=new ActionGate(r,'T1');
 assert.throws(()=>gate.authorize({action_id:'bad',step_id:'run',action_kind:'DEPLOY',tool:'vercel',
 target:'production',parameters:{tranche:'T1'}}),/ACTION_AUTHORITY_DENIED/);
 assert.equal(gate.authorityState,'BLOCKED');
});
test('cumulative expenditure reservation stops before the paid ceiling',async()=>{
 const p=plan(3);p.maxProviderSpendUsd=5;p.estimatedProviderSpendUsd=2;p.approval.frozenDigest=frozenDigest(p);
 const r=await runner({execute:async(p,t,a,op,previous)=>({runId:`paid-${a}-${t.id}`,candidate:candidate(a),model:p.model,effort:p.reasoningEffort,status:'EXECUTED',actualSpendUsd:2})});
 const s=await r.run.run(p);assert.equal(s.phase,'HOLD');assert.equal(s.reason,'CUMULATIVE_EXPENDITURE_CEILING');
 assert.equal(s.executionCount,2);assert.equal(s.reservedSpendUsd,4);assert.equal(s.actualSpendUsd,4);
});
test('nonzero expenditure requires an independent cost receipt',async()=>{
 const p=plan(2);p.maxProviderSpendUsd=5;p.estimatedProviderSpendUsd=1;p.approval.frozenDigest=frozenDigest(p);
 const r=await runner();const s=await r.run.run(p);assert.equal(s.phase,'HOLD');assert.equal(s.reason,'COST_RECEIPT_UNAVAILABLE');
});

test('verifier infrastructure HOLD does not dispatch another repair or classify a code failure',async()=>{
 const events:string[]=[],p=plan(2),r=await runner({verify:async(_p,t,receipt)=>({status:'HOLD',issuerRole:'INDEPENDENT_VERIFIER',runId:receipt.runId,changeDigest:receipt.candidate.changeDigest,contractDigest:t.verificationContractDigest,evidenceRefs:['infrastructure-receipt'],reason:'VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT',defectFamily:'check'})},events);
 const state=await r.run.run(p);
 assert.equal(state.phase,'HOLD');assert.equal(state.reason,'VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT');
 assert.equal(state.executionCount,1);assert.deepEqual(state.familyAttempts,{});assert.equal(state.accepted.length,0);
 assert.deepEqual(events.filter(x=>x.startsWith('T')),['T1:1:NEW']);
});

for(const reason of ['VERIFIER_AUTHORITY_NOT_CURRENT','VERIFIER_ACTION_NOT_AUTHORIZED']){
 test('coordinator preserves authority HOLD reason '+reason,async()=>{
  const p=plan(2),r=await runner({verify:async(_p,t,receipt)=>({status:'HOLD',issuerRole:'INDEPENDENT_VERIFIER',runId:receipt.runId,changeDigest:receipt.candidate.changeDigest,contractDigest:t.verificationContractDigest,evidenceRefs:['authority-hold-receipt'],reason,defectFamily:'SECURITY_AUTHORITY_FAILURE'})});
  const state=await r.run.run(p);assert.equal(state.phase,'HOLD');assert.equal(state.reason,reason);assert.equal(state.accepted.length,0);
 });
}

test('readiness stop after accepted work preserves attempts and resumes after refresh',async()=>{
 let fresh=true, executions=0;
 const r=await runner({
  preflight:async()=>{if(!fresh)throw Error('READINESS_RECEIPT_INVALID');},
  execute:async(p,t)=>{executions++;return {runId:'r-'+t.id,candidate:candidate(executions),model:p.model,effort:p.reasoningEffort,status:'EXECUTED'};},
  verify:async(_p,t,receipt)=>{if(t.id==='T1')fresh=false;return {status:'PASS',issuerRole:'INDEPENDENT_VERIFIER',runId:receipt.runId,changeDigest:receipt.candidate.changeDigest,contractDigest:t.verificationContractDigest,evidenceRefs:['evidence']};}
 });
 const p=plan(2),held=await r.run.run(p);
 assert.equal(held.reason,'BLOCKED:READINESS_RECEIPT_INVALID');assert.equal(held.executionCount,1);assert.deepEqual(held.accepted.map(x=>x.trancheId),['T1']);
 const again=await r.run.run(p);assert.equal(again.reason,'BLOCKED:READINESS_RECEIPT_INVALID');assert.equal(again.lastResumeCheck?.reason,'READINESS_RECEIPT_INVALID');assert.ok(again.lastResumeCheck?.at);assert.equal(again.executionCount,1);
 fresh=true;const resumed=await r.run.run(p);assert.equal(resumed.phase,'COMPLETE');assert.equal(resumed.executionCount,2);assert.deepEqual(resumed.accepted.map(x=>x.trancheId),['T1','T2']);assert.equal(executions,2);
});

test('pre-dispatch oracle refusal leaves the last attempt, execution budget and accepted work untouched',async()=>{
 const p=plan(2);p.tranches[1].maxAttempts=1;p.approval.frozenDigest=frozenDigest(p);
 const r=await runner({prepareDispatch:async(_p,t)=>{if(t.id==='T2')throw Error('CP03_EXPECTED_FAILURE_UNPROVEN');}});
 const state=await r.run.run(p);
 assert.equal(state.reason,'BLOCKED:CP03_EXPECTED_FAILURE_UNPROVEN');
 assert.deepEqual(state.attempts,{T1:1});assert.equal(state.executionCount,1);
 assert.deepEqual(state.accepted.map(x=>x.trancheId),['T1']);assert.equal(state.inFlight,null);
 assert.equal(state.intents?.length,1);assert.deepEqual(await r.run.run(p),state);
});

test('persisted state consistency rejects false completion and conflicting ledgers without adapter dispatch',async()=>{
 const p=plan(2),dir=await mkdtemp(path.join(os.tmpdir(),'gacm-state-consistency-')),store=new JsonBatchStateStore(dir),events:string[]=[];
 const c=new BatchCoordinator(adapters({},events),store);
 try{
  const valid=await c.run(p);
  assert.equal(valid.phase,'COMPLETE');const priorEvents=[...events];
  await store.save({...valid,trancheIndex:0,accepted:[],attempts:{},executionCount:0});
  await assert.rejects(c.run(p),/BATCH_STATE_TERMINAL_CHECKPOINT_MISMATCH/);
  await store.save({...valid,executionCount:1});
  await assert.rejects(c.run(p),/BATCH_STATE_ATTEMPT_LEDGER_MISMATCH/);
  await store.save({...valid,accepted:[...valid.accepted].reverse()});
  await assert.rejects(c.run(p),/BATCH_STATE_ACCEPTED_CHECKPOINT_MISMATCH/);
  await store.save(valid);assert.equal((await c.run(p)).phase,'COMPLETE');
  assert.deepEqual(events,priorEvents);
 }finally{await import('node:fs/promises').then(x=>x.rm(dir,{recursive:true,force:true}));}
});
