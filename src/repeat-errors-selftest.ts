import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {assertRepeatedErrorsLearned,identifyError,recordRunErrors,repeatErrorDirectory,repeatedErrors} from './repeat-errors.js';

const project='gensen-voice',AUTH='EXECUTOR_BLOCKED:AUTHENTICATION_FAILURE:EXECUTOR_CLI_AUTHENTICATION';
const held=(reason:string)=>({schema:'GACM_SEQUENTIAL_BATCH_STATE_V1' as const,batchId:'batch-1',phase:'HOLD',executionCount:1,reason});
/** Identities produced by gacm-trial src/gacm/learning/repeat_errors.py at 64dafca. */
test('error identities match the ones Charter computes',()=>{
 assert.equal(identifyError(project,{schema:'GACM_INDEPENDENT_FAILURE_V1',runId:'b-T1-1',family:'PRODUCT_DEFECT:approval',
  reason:'approval:x\nnot ok 3 - second client can approve\n  ms: 3'}).id,'RE-3bd6adaba6ee');
 assert.equal(identifyError(project,held(AUTH)).id,'RE-caeaf64675b4');
 assert.equal(identifyError(project,held('BLOCKED:spawn C:\\tools\\node.exe EPERM after 31ms "q"')).id,'RE-5fd30701988f');
});
async function fixture(t:{after:(f:()=>Promise<void>)=>void}){
 const root=await mkdtemp(path.join(os.tmpdir(),'repeat-errors-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const run=async(batchId:string,phase:string,reason?:string,failure?:string,as=project)=>{
  const proof=path.join(root,'BATCH-'+batchId);await mkdir(proof,{recursive:true});
  if(failure)await writeFile(path.join(proof,batchId+'-T1-1-independent-failure.json'),JSON.stringify({schema:'GACM_INDEPENDENT_FAILURE_V1',
   batchId,runId:batchId+'-T1-1',family:'PRODUCT_DEFECT:check',reason:'check:C:\\proof\\'+batchId+'\nnot ok 1 - '+failure}));
  await recordRunErrors(root,as,proof,{schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId,phase,executionCount:1,reason} as never);
 };
 const gate=(ledger:unknown)=>assertRepeatedErrorsLearned(root,project,async()=>JSON.stringify(ledger));
 return {root,run,gate};
}
const none=async():Promise<string>=>{throw Error('must not read Charter');};
test('one occurrence, or the same run recorded twice, does not stop work',async t=>{
 const {root,run}=await fixture(t);
 await run('batch-1','HOLD',AUTH);await run('batch-1','HOLD',AUTH);
 await assertRepeatedErrorsLearned(root,project,none);
});
test('a second occurrence stops new work for that project only',async t=>{
 const {root,run,gate}=await fixture(t),empty={schema:'GACM_REPEAT_ERROR_LEDGER_V1',errors:{}};
 await run('batch-1','HOLD',AUTH);await run('batch-2','HOLD',AUTH,undefined,'production-prysm');
 await gate(empty);
 await run('batch-3','HOLD',AUTH);
 await assert.rejects(gate(empty),/REPEATED_ERROR_UNRESOLVED:RE-caeaf64675b4 .* seen 2 times/);
 await assertRepeatedErrorsLearned(root,'production-prysm',none);
});
test('a failure repaired within a completed run still counts',async t=>{
 const {root,run}=await fixture(t);
 await run('batch-1','COMPLETE',undefined,'second client can approve');await run('batch-2','COMPLETE',undefined,'second client can approve');
 await run('batch-3','COMPLETE',undefined,'report exports');
 assert.deepEqual((await repeatedErrors(root,project)).map(r=>r.occurrences.sort()),[['batch-1-T1-1','batch-2-T1-1']]);
});
test('only a lesson covering every occurrence lets work continue',async t=>{
 const {run,gate}=await fixture(t);
 await run('batch-1','HOLD',AUTH);await run('batch-2','HOLD',AUTH);
 const occurrences=['batch-1','batch-2'].map(batchId=>identifyError(project,{...held(AUTH),batchId}).occurrence);
 const ledger=(entry:object)=>({schema:'GACM_REPEAT_ERROR_LEDGER_V1',errors:{'RE-caeaf64675b4':{project,occurrences,lessons:[{after_occurrences:2}],...entry}}});
 await gate(ledger({}));
 for(const entry of [{lessons:[]},{lessons:[{after_occurrences:1}]},{occurrences:occurrences.slice(0,1),lessons:[{after_occurrences:1}]},{project:'production-prysm'}])
  await assert.rejects(gate(ledger(entry)),/REPEATED_ERROR_UNRESOLVED/,JSON.stringify(entry));
 await run('batch-3','HOLD',AUTH);
 await assert.rejects(gate(ledger({})),/seen 3 times/);
});
test('outside interruptions and consequences are not learned from',async t=>{
 const {root,run}=await fixture(t);
 for(const [i,reason] of ['EXECUTOR_BLOCKED:USAGE_EXHAUSTED:ACCOUNT_USAGE_LIMIT','EXECUTOR_BLOCKED:PROVIDER_UNAVAILABLE:PROVIDER_TRANSPORT',
  'EXECUTOR_BLOCKED:PROCESS_INTERRUPTED:TERMINATED_BY_SIGNAL','TRANCHE_REPAIR_BOUND_EXHAUSTED'].entries())
  for(const n of [1,2])await run('batch-'+i+'-'+n,'HOLD',reason);
 await assert.rejects(readdir(repeatErrorDirectory(root,project)),{code:'ENOENT'});
});
test('unavailable or damaged records stop new work, and secrets are not kept',async t=>{
 const {root,run,gate}=await fixture(t),directory=repeatErrorDirectory(root,project);
 await run('batch-1','HOLD','BLOCKED:password=hunter2');await run('batch-2','HOLD','BLOCKED:password=hunter2');
 for(const name of await readdir(directory))assert.doesNotMatch(await readFile(path.join(directory,name),'utf8'),/hunter2/);
 await assert.rejects(assertRepeatedErrorsLearned(root,project,async()=>{throw Error('offline');}),/REPEAT_ERROR_LEDGER_UNAVAILABLE:offline/);
 await assert.rejects(gate({}),/REPEAT_ERROR_LEDGER_INVALID/);
 await writeFile(path.join(directory,'damaged.json'),'{');
 await assert.rejects(gate({}),/REPEAT_ERROR_MEMORY_UNREADABLE/);
});
