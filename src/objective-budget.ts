/** Objective-family continuation accounting under the existing native project
 * or exclusive lock. No new attempt counters, signatures or lock roots. */
import {createHash} from 'node:crypto';
import {readFile,readdir,lstat} from 'node:fs/promises';
import path from 'node:path';
import {canonical,frozenDigest,type BatchPlan,type BatchState} from './batch-coordinator.js';
export type ObjectiveBudget={schema:'GACM_OBJECTIVE_BUDGET_V1';familyId:string;maxTotalExecutions:number;priorBatchIds:string[]};
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
const safe=/^[A-Za-z0-9._-]{3,120}$/;
export function objectiveFamilyId(p:Pick<BatchPlan,'project'|'repository'|'originalObjective'>){
 if(!p.originalObjective?.trim())throw Error('OBJECTIVE_FAMILY_ORIGINAL_OBJECTIVE_REQUIRED');
 return hash(canonical({project:p.project,repository:p.repository.toLowerCase().replace(/\.git$/,''),originalObjective:p.originalObjective.trim()}));
}
export function assertObjectiveBudget(p:BatchPlan){
 const b=p.objectiveBudget;if(!b||b.schema!=='GACM_OBJECTIVE_BUDGET_V1'||b.familyId!==objectiveFamilyId(p)||!Number.isSafeInteger(b.maxTotalExecutions)||b.maxTotalExecutions<p.maxExecutions||b.maxTotalExecutions>100||!Array.isArray(b.priorBatchIds)||b.priorBatchIds.some(id=>typeof id!=='string'||!safe.test(id)||id===p.batchId)||new Set(b.priorBatchIds).size!==b.priorBatchIds.length)throw Error('OBJECTIVE_BUDGET_REQUIRED_OR_INVALID');
 return b;
}
async function readExact(file:string){const st=await lstat(file);if(!st.isFile()||st.isSymbolicLink())throw Error('OBJECTIVE_PROOF_PATH_DENIED');return JSON.parse(await readFile(file,'utf8'));}
export async function readObjectiveBudget(p:BatchPlan,root:string,ownExecutions=0){
 const b=assertObjectiveBudget(p),proof=path.join(root,'proof'),plans=path.join(root,'plans');
 const known=new Set(b.priorBatchIds);
 let priorExecutions=0;
 const families:Record<string,number>={};
 for(const name of await readdir(plans)){if(!name.endsWith('.json')||name===p.batchId+'.json')continue;
  // Native registered plans only; readiness documents never qualify as plans.
  const rec=await readExact(path.join(plans,name));if(rec?.schema!=='GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1'||rec.project!==p.project)continue;
  if(rec.approval?.frozenDigest!==frozenDigest(rec))throw Error('OBJECTIVE_PRIOR_PLAN_IDENTITY_DRIFT:'+name);
  const same=rec.originalObjective&&objectiveFamilyId(rec)===b.familyId;
  if(same&&!known.has(rec.batchId)){
   const statePath=path.join(proof,'BATCH-'+rec.batchId,'state',rec.batchId+'.json');
   try{await lstat(statePath);throw Error('OBJECTIVE_PRIOR_EXECUTION_OMITTED:'+rec.batchId);}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  }
 }
 for(const id of b.priorBatchIds){
  const record=await readExact(path.join(plans,id+'.json')) as BatchPlan;
  if(record.batchId!==id||record.project!==p.project||record.repository.toLowerCase().replace(/\.git$/,'')!==p.repository.toLowerCase().replace(/\.git$/,'')||record.approval.frozenDigest!==frozenDigest(record))throw Error('OBJECTIVE_PARENT_PLAN_IDENTITY_DRIFT:'+id);
  const frozen=await readExact(path.join(proof,'BATCH-'+id,'frozen-plan.json')) as BatchPlan;
  const state=await readExact(path.join(proof,'BATCH-'+id,'state',id+'.json')) as BatchState;
  if(frozenDigest(frozen)!==record.approval.frozenDigest||state.frozenDigest!==record.approval.frozenDigest||state.batchId!==id||!Number.isSafeInteger(state.executionCount)||state.executionCount<0||!['COMPLETE','FAIL','HOLD'].includes(state.phase)||state.inFlight)throw Error('OBJECTIVE_PARENT_STATE_NOT_RECONCILED:'+id);
  if(record.objectiveBudget&&(record.objectiveBudget.familyId!==b.familyId||record.objectiveBudget.maxTotalExecutions!==b.maxTotalExecutions||record.objectiveBudget.priorBatchIds.some(parent=>!known.has(parent))))throw Error('OBJECTIVE_FAMILY_OR_BUDGET_DRIFT:'+id);
  priorExecutions+=state.executionCount;for(const [family,count] of Object.entries(state.familyAttempts??{})){if(!Number.isSafeInteger(count)||count<0)throw Error('OBJECTIVE_REPAIR_LEDGER_INVALID');families[family]=(families[family]??0)+count;}
 }
 if(priorExecutions+ownExecutions>=b.maxTotalExecutions)throw Error('OBJECTIVE_EXECUTION_BUDGET_EXHAUSTED');
 if(Object.values(families).some(n=>n>=3))throw Error('OBJECTIVE_THREE_FAILURE_DIAGNOSIS_RESET_REQUIRED');
 if(priorExecutions+p.maxExecutions>b.maxTotalExecutions)throw Error('OBJECTIVE_CONTINUATION_EXCEEDS_REMAINING_ATTEMPTS');
 return {familyId:b.familyId,priorExecutions,priorRepairFamilies:families,remaining:b.maxTotalExecutions-priorExecutions-ownExecutions};
}
