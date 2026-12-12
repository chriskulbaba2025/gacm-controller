import assert from "node:assert/strict";
import test from "node:test";
import { nextProduct, executeNextProductPlan, type NativeScheduleAdapters, type ProductScheduleEntry } from "./product-scheduling.js";

const entries = (): ProductScheduleEntry[] => [
  { product: "PRYSM", priority: 1, approved: true, state: "BLOCKED", block: "PRODUCT_ONLY", dispatchCount: 0 },
  { product: "GENSEN", priority: 2, approved: true, state: "ELIGIBLE", dispatchCount: 0 },
  { product: "EMANATE", priority: 3, approved: true, state: "ELIGIBLE", dispatchCount: 0 }
];

test("product-only blocker requires explicit continuation policy", () => {
  assert.notEqual(nextProduct(entries(), false).action, "DISPATCH");
  assert.equal(nextProduct(entries(), true).product, "GENSEN");
});

test("dispatched, shared-blocked, and terminal products are never replayed", () => {
  const base = entries();
  assert.notEqual(nextProduct([{ ...base[0], state: "DISPATCHED", dispatchCount: 1 }, base[1], base[2]], true).action, "DISPATCH");
  assert.equal(nextProduct([{ ...base[0], block: "SHARED" }, base[1], base[2]], true).action, "STOP_SHARED_BLOCK");
  assert.equal(nextProduct([{ ...base[0], state: "COMPLETE", dispatchCount: 1 }, { ...base[1], state: "COMPLETE", dispatchCount: 1 }, base[2]], true).product, "EMANATE");
});

test("ambiguous order, unapproved first product, and unknown HOLD fail closed",()=>{
  const [a,b,c]=entries();
  assert.notEqual(nextProduct([a,{...b,priority:1},c],true).action,"DISPATCH");
  assert.notEqual(nextProduct([{...a,state:"ELIGIBLE",approved:false},b,c],true).action,"DISPATCH");
  assert.equal(nextProduct([{...a,state:"HOLD",block:undefined},b,c],true).action,"STOP_SHARED_BLOCK");
  assert.notEqual(nextProduct([{...a,state:"ELIGIBLE",dispatchCount:1},b,c],true).action,"DISPATCH");
});

import {frozenDigest,type BatchPlan,type BatchState} from './batch-coordinator.js';
function planSet():BatchPlan[]{
 return ['production-prysm','gensen-voice','emanate'].map((project,i)=>{
  const p:BatchPlan={schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId:'product-plan-'+i,project,repository:'https://example.invalid/'+project+'.git',startSha:'a'.repeat(40),approvedBranch:'main',model:'gpt-5.6-luna',reasoningEffort:'medium',maxExecutions:2,maxDurationSeconds:60,maxProviderSpendUsd:0,permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,projectAttachmentDigest:'b'.repeat(64),governanceCommit:'c'.repeat(40),governanceDigest:'d'.repeat(64),tranches:['T1','T2'].map(id=>({id,objective:id,verificationContractDigest:'e'.repeat(64),executionRecipeDigest:'f'.repeat(64),allowedPaths:['src/**'],forbiddenPaths:['.env'],maxAttempts:1})),approval:{approverId:'owner',authorityRecord:'approved-'+i,frozenDigest:''}};
  p.approval.frozenDigest=frozenDigest(p);return p;
 });
}
function terminal(p:BatchPlan,phase:BatchState['phase']='COMPLETE',reason?:string):BatchState{
 return {schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:p.batchId,frozenDigest:frozenDigest(p),phase,trancheIndex:phase==='COMPLETE'?2:0,attempts:{T1:1,T2:1},familyAttempts:{},executionCount:2,reservedSpendUsd:0,actualSpendUsd:0,startedAt:new Date().toISOString(),inFlight:null,lastCandidate:null,accepted:phase==='COMPLETE'?p.tranches.map(t=>({trancheId:t.id,runId:'fixture-'+t.id,workspaceId:'fixture',changeDigest:'1'.repeat(64),evidenceRefs:['fixture']})):[],reason};
}
function nativeFixture(){
 const plans=planSet(),states=new Map<string,BatchState>(),events:string[]=[],unapproved=new Set<string>(),stale=new Set<string>(),proofOnly=new Set<string>();
 let busy=false;
 const adapter:NativeScheduleAdapters={busy:async()=>busy,inspect:async p=>({state:states.get(p.batchId)??null,proofExists:states.has(p.batchId)||proofOnly.has(p.batchId),approved:!unapproved.has(p.batchId),current:!stale.has(p.batchId)}),dispatchFresh:async p=>{assert.ok(!states.has(p.batchId));events.push(p.project);const s=terminal(p);states.set(p.batchId,s);return s;}};
 return {plans,states,events,unapproved,stale,proofOnly,adapter,setBusy:(v:boolean)=>busy=v};
}
test('native scheduling invokes exactly one eligible dispatcher in PRYSM, GENSEN, EMANATE order',async()=>{
 const x=nativeFixture();
 for(const product of ['PRYSM','GENSEN','EMANATE'])assert.equal((await executeNextProductPlan(x.plans,x.adapter)).decision.product,product);
 assert.notEqual((await executeNextProductPlan(x.plans,x.adapter)).decision.action,'DISPATCH');
 assert.deepEqual(x.events,['production-prysm','gensen-voice','emanate']);
});
test('native scheduling denies unapproved/stale plans, active lock, ambiguous proof and in-flight work',async()=>{
 const x=nativeFixture(),p=x.plans[0];
 x.setBusy(true);assert.notEqual((await executeNextProductPlan(x.plans,x.adapter)).decision.action,'DISPATCH');x.setBusy(false);
 x.unapproved.add(p.batchId);assert.notEqual((await executeNextProductPlan(x.plans,x.adapter)).decision.action,'DISPATCH');x.unapproved.clear();
 x.stale.add(p.batchId);assert.notEqual((await executeNextProductPlan(x.plans,x.adapter)).decision.action,'DISPATCH');x.stale.clear();
 x.proofOnly.add(p.batchId);assert.notEqual((await executeNextProductPlan(x.plans,x.adapter)).decision.action,'DISPATCH');x.proofOnly.clear();
 x.states.set(p.batchId,{...terminal(p,'EXECUTING'),inFlight:{trancheId:'T1',operationId:'fixture'}});
 assert.notEqual((await executeNextProductPlan(x.plans,x.adapter)).decision.action,'DISPATCH');
 assert.deepEqual(x.events,[]);
});
test('native scheduling never replays HOLD; continuation requires exact explicit product-only policy',async()=>{
 const x=nativeFixture(),p=x.plans[0];
 x.states.set(p.batchId,terminal(p,'HOLD','PRODUCT_SPECIFIC_PROVEN_FIXTURE'));
 assert.equal((await executeNextProductPlan(x.plans,x.adapter)).decision.action,'STOP_SHARED_BLOCK');
 const policy={allowNextAfterProductBlock:true,productOnlyHolds:[{batchId:p.batchId,frozenDigest:frozenDigest(p),reason:'WRONG',classification:'PRODUCT_ONLY' as const}]};
 assert.equal((await executeNextProductPlan(x.plans,x.adapter,policy)).decision.action,'STOP_SHARED_BLOCK');
 policy.productOnlyHolds[0].reason='PRODUCT_SPECIFIC_PROVEN_FIXTURE';
 assert.equal((await executeNextProductPlan(x.plans,x.adapter,{...policy,allowNextAfterProductBlock:false})).decision.action,'NO_ELIGIBLE_PRODUCT');
 assert.equal((await executeNextProductPlan(x.plans,x.adapter,policy)).decision.product,'GENSEN');assert.deepEqual(x.events,['gensen-voice']);
});
test('native scheduling rechecks approval immediately before dispatch',async()=>{
 const x=nativeFixture(),p=x.plans[0];let count=0;
 const inspect=x.adapter.inspect;
 x.adapter.inspect=async q=>{const i=await inspect(q);if(q.batchId===p.batchId&&++count===2)return {...i,approved:false};return i;};
 assert.equal((await executeNextProductPlan(x.plans,x.adapter)).decision.reason,'PRODUCT_AUTHORITY_OR_STATE_DRIFT');
 assert.deepEqual(x.events,[]);
});
