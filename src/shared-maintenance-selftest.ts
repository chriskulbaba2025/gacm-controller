import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sharedMaintenance,requireSharedCurrentness} from './shared-maintenance.js';

test('one drift decision covers every attachment and never changes signed authority',()=>{
 const prior='a'.repeat(40),next='b'.repeat(40);
 const x=sharedMaintenance(prior,next);
 assert.equal(x.governance.scope,'ALL_ATTACHED_PROJECTS');
 assert.equal(x.governance.next,'RECONCILE_PROTECTED_GOVERNANCE_ONCE');
 assert.equal(x.governance.automaticActivation,false);
 assert.equal(x.governance.renewExistingApprovals,false);
 for(const pair of [[prior,next],['',''],[prior,''],[next,prior]]){
  assert.throws(()=>requireSharedCurrentness(pair[0],pair[1]),/ATTACHED_GOVERNANCE_CURRENTNESS_HOLD/);
 }
 const y=requireSharedCurrentness(next,next);
 assert.equal(y.current,true);
 assert.equal(y.production.executionAuthorized,false);
 assert.equal(y.production.requiresSeparateOwnerGrant,true);
 assert.equal(y.production.localBatchAuthorized,false);
});
