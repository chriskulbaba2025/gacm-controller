import test from 'node:test';
import assert from 'node:assert/strict';
import {matchesIndependentReviewer as match, assertReviewerBinding} from './reviewer-binding.js';
import {frozenDigest,assertPlan,type BatchPlan} from './batch-coordinator.js';
import {readFileSync} from 'node:fs';
const reviewer={model:'gpt-6.2-sol',effort:'medium'} as const;
const executor={model:'deterministic',effort:'none'};
const plan={executionKind:'DETERMINISTIC_IDENTITY_V1',model:executor.model,reasoningEffort:executor.effort,preparationProtocol:'GACM_CANONICAL_PREPARATION_V1',independentReviewer:reviewer,permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,maxProviderSpendUsd:0};
test('independent Sol identity is distinct from deterministic execution',()=>{
 assert(match(plan,reviewer));assert(!match(plan,executor));
 assert(!match(plan,{...reviewer,effort:'high'}));assert(!match(plan,{...reviewer,model:'untrusted'}));
});
test('old grants retain prior receipt binding',()=>{
 const old={...plan,independentReviewer:undefined};assert(match(old,executor));assert(!match(old,reviewer));
});
test('reject extra authority and unsupported scope',()=>{
 for(const override of [{executionKind:undefined},{preparationProtocol:undefined},{permitsProductionMutation:true},{permitsPushMergeDeployPublish:true},{permitsSubagents:true},{maxProviderSpendUsd:1},{model:'gpt-6.2-sol'},{reasoningEffort:'high'},{independentReviewer:{...reviewer,effort:'high'}},{independentReviewer:{...reviewer,extra:true}}]){
  assert.throws(()=>assertReviewerBinding({...plan,...override}),/INDEPENDENT_REVIEWER_BINDING_DENIED/);
 }
});
for(const file of (process.env.REVIEWER_TEST_PLANS??'').split(';').filter(Boolean))test('plan digest locks reviewer on '+file,()=>{
 const p:BatchPlan=JSON.parse(readFileSync(file,'utf8'));assertPlan(p);
 const derived={...p,independentReviewer:reviewer};assert.notEqual(frozenDigest(p),frozenDigest(derived));
 assert.throws(()=>assertPlan(derived));
 derived.approval={...p.approval,frozenDigest:frozenDigest(derived)};assertPlan(derived);
});
