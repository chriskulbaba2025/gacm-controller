import test from 'node:test';
import assert from 'node:assert/strict';
import {preserveUnknownEffectState} from './historical-effect-reconciliation.js';
import type {BatchState} from './batch-coordinator.js';
import path from 'node:path';

const operation='aeafc7a2054c65282ac97a37add9595054bcbcbeb9a46433dc49938648ea44f9';
const candidate='b5e856613fcce090ea1f60c2f230c66b5231d511599f48dc1a61ab417b6b5f53';
const receipt=path.resolve('proof','reconciliation','receipt.json');
function state():BatchState{return {schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:'SITE-FACTORY-ARCHITECTURE-COMPLETION-002',
 frozenDigest:'a'.repeat(64),phase:'HOLD',trancheIndex:0,attempts:{'SF-R2-ARCHITECTURE-001':1},familyAttempts:{},executionCount:1,
 startedAt:'2026-12-14T18:50:36.660Z',reservedSpendUsd:0,actualSpendUsd:0,
 inFlight:{trancheId:'SF-R2-ARCHITECTURE-001',operationId:operation},accepted:[],lastCandidate:null,reason:'BLOCKED:UNSAFE_PATH'};}
test('unknown-effect reconciliation preserves attempt and never grants replay',()=>{
 const before=state(),after=preserveUnknownEffectState(before,operation,candidate,receipt);
 assert.equal(after.phase,'HOLD');assert.equal(after.reason,'UNKNOWN_EFFECT_PRESERVED');assert.equal(after.inFlight,null);
 assert.equal(after.executionCount,before.executionCount);assert.deepEqual(after.attempts,before.attempts);
 assert.equal(after.reservedSpendUsd,before.reservedSpendUsd);assert.equal(after.actualSpendUsd,before.actualSpendUsd);
 assert.deepEqual(after.accepted,before.accepted);assert.equal(after.lastCandidate,null);
 assert.deepEqual(after.outcomes?.at(-1),{operationId:operation,kind:'BUILDER',status:'UNKNOWN_EFFECT_PRESERVED',candidateDigest:candidate,evidenceRefs:[receipt]});
});
test('unknown-effect reconciliation rejects wrong operation and non-HOLD state',()=>{
 assert.throws(()=>preserveUnknownEffectState(state(),'b'.repeat(64),candidate,receipt),/NOT_ELIGIBLE/);
 const notHold=state();notHold.phase='PENDING';
 assert.throws(()=>preserveUnknownEffectState(notHold,operation,candidate,receipt),/NOT_ELIGIBLE/);
});
test('unknown-effect reconciliation cannot be mislabeled NO_EFFECT or repeated',()=>{
 const once=preserveUnknownEffectState(state(),operation,candidate,receipt);
 assert.equal(once.outcomes?.[0]?.status,'UNKNOWN_EFFECT_PRESERVED');
 assert.throws(()=>preserveUnknownEffectState(once,operation,candidate,receipt),/NOT_ELIGIBLE/);
});
