/** Local native CLI: one signed approval runs the whole bounded sequence. */
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {runApprovedBatch,inspectAttachedBatchProject,runNextScheduledProduct} from './batch-live.js';
import {type BatchPlan} from './batch-coordinator.js';
import {batchProjectConfig} from './config.js';
import {loadBoundBatchState} from './batch-proof.js';
import type {SchedulePolicy} from './product-scheduling.js';

async function main(){
 const [verb,arg1,arg2]=process.argv.slice(2);
 if(verb==='run'){
  if(!arg1||arg2)throw Error('Usage: npm run batch:run -- <absolute-batch-plan.json>');
  if(!path.isAbsolute(arg1))throw Error('BATCH_PLAN_PATH_MUST_BE_ABSOLUTE');
  const p=JSON.parse(await readFile(arg1,'utf8')) as BatchPlan;
  if(!p||typeof p.batchId!=='string'||typeof p.project!=='string')
   throw Error('INVALID_BATCH_PLAN');
  const s=await runApprovedBatch(p);
  process.stdout.write(JSON.stringify({batchId:s.batchId,phase:s.phase,
   accepted:s.accepted.map(x=>x.trancheId),trancheIndex:s.trancheIndex,
   executions:s.executionCount,reason:s.reason??null},null,2)+'\n');
  if(s.phase!=='COMPLETE')process.exitCode=2;
  return;
 }
 if(verb==='schedule-next'){
  if(!arg1||arg2||!path.isAbsolute(arg1))throw Error('Usage: tsx src/batch-cli.ts schedule-next <absolute-schedule.json>');
  const input=JSON.parse(await readFile(arg1,'utf8')) as {plans:string[];policy?:SchedulePolicy};
  if(!Array.isArray(input.plans)||input.plans.length!==3||input.plans.some(x=>typeof x!=='string'||!path.isAbsolute(x)))throw Error('EXACT_ABSOLUTE_PRODUCT_PLANS_REQUIRED');
  const plans=await Promise.all(input.plans.map(async f=>JSON.parse(await readFile(f,'utf8')) as BatchPlan));
  const result=await runNextScheduledProduct(plans,input.policy);
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
  if(result.decision.action!=='DISPATCH'||result.state?.phase!=='COMPLETE')process.exitCode=2;
  return;
 }
 if(verb==='status'){
  if(!arg1||!arg2|| !/^[A-Za-z0-9._-]{3,120}$/.test(arg2))
   throw Error('Usage: npm run batch:status -- <prysm|gacm|sandbox> <batch-id>');
  batchProjectConfig(arg1);
  const s=await loadBoundBatchState(arg1,arg2);
  process.stdout.write(JSON.stringify(s??{batchId:arg2,state:'NOT_FOUND'},null,2)+'\n');
  return;
 }
 if(verb==='attach-info'){
  if(!arg1)throw Error('Usage: npm run project:attachment:info -- <project-id> [branch]');
  process.stdout.write(JSON.stringify(await inspectAttachedBatchProject(arg1,arg2),null,2)+'\n');
  return;
 }
 throw Error('Usage: batch:run -- <absolute-plan.json>, batch:status -- <project> <batch-id>, or project:attachment:info -- <project-id> [branch]');
}
main().catch(error=>{process.stderr.write('GACM_BATCH_HOLD: '+(error instanceof Error?error.message:String(error))+'\n');
 process.exitCode=2;});
