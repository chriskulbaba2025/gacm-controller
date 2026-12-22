/** Objective-family continuation accounting under the existing native project
 * or exclusive lock. No new attempt counters, signatures or lock roots. */
import {createHash,createPublicKey,verify} from 'node:crypto';
import {readFile,readdir,lstat,realpath} from 'node:fs/promises';
import path from 'node:path';
import {normalizeProjectRemote,sameProjectRemote} from './project-authority-registry.js';
import {HELD_CONTINUATION_SCHEMA} from './operational-readiness.js';
import {assertBatchStateConsistency,canonical,frozenDigest,type BatchPlan,type BatchState} from './batch-coordinator.js';
import {approvalCoversBatchWindow} from './execution-timing.js';
/** V1 retains the historical +1 rule. V2 authorizes exactly one repair and
 * one read-only qualification on an exhausted family, with ordinary owner signing.
 * Neither version refunds an attempt or changes the objective identity. */
export type ObjectiveBudgetAmendment={schema:'GACM_OBJECTIVE_BUDGET_AMENDMENT_V1'|'GACM_OBJECTIVE_BUDGET_AMENDMENT_V2';familyId:string;successorBatchId:string;parentBatchId:string;parentFrozenDigest:string;parentStateSha256:string;previousCeiling:number;newCeiling:number;priorExecutions:number};
export type ObjectiveBudget={schema:'GACM_OBJECTIVE_BUDGET_V1';familyId:string;maxTotalExecutions:number;priorBatchIds:string[];amendment?:ObjectiveBudgetAmendment;diagnosisReset?:{schema:'GACM_DIAGNOSIS_RESET_EVIDENCE_V1';reportPath:string;reportSha256:string;candidateDigest:string}};const hash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
const safe=/^[A-Za-z0-9._-]{3,120}$/;
export function objectiveFamilyId(p:Pick<BatchPlan,'project'|'repository'|'originalObjective'>){
 if(!p.originalObjective?.trim())throw Error('OBJECTIVE_FAMILY_ORIGINAL_OBJECTIVE_REQUIRED');
 return hash(canonical({project:p.project,repository:normalizeProjectRemote(p.repository),originalObjective:p.originalObjective.trim()}));
}
export function assertObjectiveBudget(p:BatchPlan){
 const b=p.objectiveBudget;if(!b||b.schema!=='GACM_OBJECTIVE_BUDGET_V1'||b.familyId!==objectiveFamilyId(p)||!Number.isSafeInteger(b.maxTotalExecutions)||b.maxTotalExecutions<p.maxExecutions||b.maxTotalExecutions>100||!Array.isArray(b.priorBatchIds)||b.priorBatchIds.some(id=>typeof id!=='string'||!safe.test(id)||id===p.batchId)||new Set(b.priorBatchIds).size!==b.priorBatchIds.length)throw Error('OBJECTIVE_BUDGET_REQUIRED_OR_INVALID');
 if(b.amendment!==undefined){
  const a=b.amendment,digest=/^[a-f0-9]{64}$/;
  const keys=['schema','familyId','successorBatchId','parentBatchId','parentFrozenDigest','parentStateSha256','previousCeiling','newCeiling','priorExecutions'].sort();
  const increment=a?.schema==='GACM_OBJECTIVE_BUDGET_AMENDMENT_V1'?1:a?.schema==='GACM_OBJECTIVE_BUDGET_AMENDMENT_V2'?2:0;
  if(!a||typeof a!=='object'||Array.isArray(a)||canonical(Object.keys(a).sort())!==canonical(keys)||!increment||a.familyId!==b.familyId||a.successorBatchId!==p.batchId||a.parentBatchId!==b.priorBatchIds.at(-1)||typeof a.parentBatchId!=='string'||!safe.test(a.parentBatchId)||typeof a.parentFrozenDigest!=='string'||!digest.test(a.parentFrozenDigest)||typeof a.parentStateSha256!=='string'||!digest.test(a.parentStateSha256)||!Number.isSafeInteger(a.previousCeiling)||a.previousCeiling<1||a.newCeiling!==a.previousCeiling+increment||a.newCeiling!==b.maxTotalExecutions||!Number.isSafeInteger(a.priorExecutions)||a.priorExecutions<1||a.priorExecutions>a.previousCeiling||p.standingAuthority!==undefined||p.continuation?.schema!==HELD_CONTINUATION_SCHEMA||p.continuation.parentStateSha256!==a.parentStateSha256)
   throw Error('OBJECTIVE_BUDGET_AMENDMENT_INVALID');
  if(increment===2&&(
    a.priorExecutions!==a.previousCeiling||p.maxExecutions!==2||p.maxProviderSpendUsd!==0||
    (p.estimatedProviderSpendUsd??0)!==0||!p.projectAttachmentDigest||
    p.preparationProtocol!=='GACM_CANONICAL_PREPARATION_V1'||p.verifierInputPolicy!=='GACM_REVIEWED_INPUT_MANIFEST_V1'||
    p.businessDispatch!==undefined||p.executionKind!==undefined||
    !Array.isArray(p.tranches)||p.tranches.length!==2||p.tranches.some(t=>t.maxAttempts!==1)||
    !Array.isArray(p.tranches[1]?.forbiddenPaths)||!p.tranches[1].forbiddenPaths.includes('**')
  ))throw Error('OBJECTIVE_BUDGET_TWO_STEP_SCOPE_DENIED');
 }
 return b;
}
const pathKey=(v:string)=>process.platform==='win32'?path.resolve(v).toLowerCase():path.resolve(v);
async function readExactBytes(file:string){
 const st=await lstat(file);
 if(!st.isFile()||st.isSymbolicLink()||pathKey(await realpath(file))!==pathKey(file))throw Error('OBJECTIVE_PROOF_PATH_DENIED');
 return readFile(file);
}
async function readExact(file:string){return JSON.parse((await readExactBytes(file)).toString('utf8'));}
async function requireContinuationParents(p:BatchPlan,proof:string,known:Set<string>){
 if(!p.continuation)return;
 const refs=[{file:p.continuation.parentStatePath,digest:p.continuation.parentStateSha256}];
 if(p.continuation.priorContinuation)refs.push({file:p.continuation.priorContinuation.statePath,digest:p.continuation.priorContinuation.stateSha256});
 for(const ref of refs){
  if(typeof ref.file!=='string'||!path.isAbsolute(ref.file)||!/^[a-f0-9]{64}$/.test(ref.digest))throw Error('OBJECTIVE_CONTINUATION_PARENT_REFERENCE_INVALID');
  const parts=path.relative(proof,path.resolve(ref.file)).split(path.sep);
  const id=parts[0]?.startsWith('BATCH-')?parts[0].slice(6):'';
  if(parts.length!==3||!safe.test(id)||parts[1]!=='state'||parts[2]!==id+'.json'||pathKey(ref.file)!==pathKey(path.join(proof,'BATCH-'+id,'state',id+'.json')))throw Error('OBJECTIVE_CONTINUATION_PARENT_SCOPE_DENIED');
  if(!known.has(id))throw Error('OBJECTIVE_CONTINUATION_PARENT_OMITTED:'+id);
  if(hash(await readExactBytes(ref.file))!==ref.digest)throw Error('OBJECTIVE_CONTINUATION_PARENT_DIGEST_DRIFT:'+id);
 }
}
type HistoricalBudget={plan:BatchPlan;state:BatchState;stateSha256:string};
/** Reuse the canonical signed batch approval format and protected public key.
 * Historical expiry is checked at recorded start, not the current clock. The
 * current proposed amendment is unsigned at preparation; ordinary native
 * approval verification still precedes every execution dispatch. */
async function assertHistoricalOwnerApproval(root:string,item:HistoricalBudget){
 const p=item.plan,s=item.state;
 if(typeof p.approval.authorityRecord!=='string'||!safe.test(p.approval.authorityRecord)||p.standingAuthority!==undefined)throw Error('OBJECTIVE_AMENDMENT_PARENT_APPROVAL_INVALID:'+p.batchId);
 try{
  const r=await readExact(path.join(root,'approvals',p.approval.authorityRecord+'.json'));
  if(r.schema!=='GACM_SIGNED_BATCH_APPROVAL_V1'||r.status!=='APPROVED'||r.batchId!==p.batchId||r.authorityId!==p.approval.authorityRecord||r.approverId!==p.approval.approverId||r.frozenDigest!==frozenDigest(p)||typeof r.expiresAt!=='string'||!approvalCoversBatchWindow(p.maxDurationSeconds,r.expiresAt,s.startedAt)||typeof r.signature!=='string')throw Error('HISTORICAL_APPROVAL_RECORD_INVALID');
  const {signature,...signed}=r,key=await readExactBytes(path.join(root,'keys','owner-public.pem'));
  if(!verify(null,Buffer.from(canonical(signed)),createPublicKey(key),Buffer.from(signature,'base64')))throw Error('HISTORICAL_APPROVAL_SIGNATURE_INVALID');
 }catch{throw Error('OBJECTIVE_AMENDMENT_PARENT_APPROVAL_INVALID:'+p.batchId);}
}
/** Strict chain only when an amendment is involved. Legacy equal-ceiling
 * plans retain their existing accounting semantics. Earlier signed ceilings
 * are never rewritten; each increment must be the next exact successor. */
async function validateAmendmentLineage(p:BatchPlan,root:string,history:HistoricalBudget[]){
 const all=[...history.map(x=>x.plan),p],proof=path.join(root,'proof');
 let prior=0,ceiling:number|undefined;
 for(let i=0;i<all.length;i++){
  const plan=all[i]!,b=assertObjectiveBudget(plan),am=b.amendment,parent=history[i-1];
  const prefix=history.slice(0,i).map(x=>x.plan.batchId);
  if(b.familyId!==p.objectiveBudget!.familyId||canonical(b.priorBatchIds)!==canonical(prefix))throw Error('OBJECTIVE_AMENDMENT_LINEAGE_DRIFT:'+plan.batchId);
  // After a signed single successor, only another exhausted single V1
  // slot may follow. A change of schema cannot reset the two-slot limit.
  if(parent?.plan.tranches.length===1&&parent.plan.objectiveBudget?.amendment?.schema==='GACM_OBJECTIVE_BUDGET_AMENDMENT_V1'){
   if(am?.schema!=='GACM_OBJECTIVE_BUDGET_AMENDMENT_V1'||plan.tranches.length!==1||
      plan.maxExecutions!==1||plan.tranches[0].maxAttempts!==1||prior!==ceiling||
      b.maxTotalExecutions>6||(b.maxTotalExecutions===6&&!plan.tranches[0].forbiddenPaths?.includes('**')))
    throw Error('OBJECTIVE_SINGLE_SUCCESSOR_LINEAGE_DENIED:'+plan.batchId);
  }
  if(i===0){if(am)throw Error('OBJECTIVE_AMENDMENT_ROOT_INVALID');ceiling=b.maxTotalExecutions;}
  else if(am){
   if(!parent||am.previousCeiling!==ceiling||am.parentBatchId!==parent.plan.batchId||am.parentFrozenDigest!==parent.plan.approval.frozenDigest||am.parentStateSha256!==parent.stateSha256||am.priorExecutions!==prior||pathKey(plan.continuation!.parentStatePath)!==pathKey(path.join(proof,'BATCH-'+parent.plan.batchId,'state',parent.plan.batchId+'.json')))throw Error('OBJECTIVE_AMENDMENT_PARENT_OR_LEDGER_DRIFT:'+plan.batchId);
   ceiling=am.newCeiling;
  }else if(b.maxTotalExecutions!==ceiling)throw Error('OBJECTIVE_FAMILY_OR_BUDGET_DRIFT:'+plan.batchId);
  if(prior+plan.maxExecutions>b.maxTotalExecutions)throw Error('OBJECTIVE_CONTINUATION_EXCEEDS_REMAINING_ATTEMPTS');
  if(i<history.length){const item=history[i]!;await assertHistoricalOwnerApproval(root,item);prior+=item.state.executionCount;}
 }
}
export async function readObjectiveBudget(p:BatchPlan,root:string,ownExecutions=0){
 const b=assertObjectiveBudget(p),proof=path.join(root,'proof'),plans=path.join(root,'plans');
 if(!path.isAbsolute(root)||!Number.isSafeInteger(ownExecutions)||ownExecutions<0||ownExecutions>p.maxExecutions)throw Error('OBJECTIVE_CURRENT_EXECUTION_COUNT_OR_ROOT_INVALID');
 const known=new Set(b.priorBatchIds);
 await requireContinuationParents(p,proof,known);
 const history:HistoricalBudget[]=[];
 let priorExecutions=0;
 const families:Record<string,number>=Object.create(null);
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
  if(record.batchId!==id||record.project!==p.project||!sameProjectRemote(record.repository,p.repository)||record.approval.frozenDigest!==frozenDigest(record))throw Error('OBJECTIVE_PARENT_PLAN_IDENTITY_DRIFT:'+id);
  const frozen=await readExact(path.join(proof,'BATCH-'+id,'frozen-plan.json')) as BatchPlan;
  const stateBytes=await readExactBytes(path.join(proof,'BATCH-'+id,'state',id+'.json'));
  const state=JSON.parse(stateBytes.toString('utf8')) as BatchState;
  if(frozenDigest(frozen)!==record.approval.frozenDigest||frozen.approval.frozenDigest!==record.approval.frozenDigest||state.schema!=='GACM_SEQUENTIAL_BATCH_STATE_V1'||state.frozenDigest!==record.approval.frozenDigest||state.batchId!==id||!Number.isSafeInteger(state.executionCount)||state.executionCount<0||state.executionCount>record.maxExecutions||!['COMPLETE','FAIL','HOLD'].includes(state.phase)||state.inFlight)throw Error('OBJECTIVE_PARENT_STATE_NOT_RECONCILED:'+id);
  assertBatchStateConsistency(record,state);
  if(record.objectiveBudget&&(record.objectiveBudget.familyId!==b.familyId||record.objectiveBudget.priorBatchIds.some(parent=>!known.has(parent))))throw Error('OBJECTIVE_FAMILY_OR_BUDGET_DRIFT:'+id);
  history.push({plan:record,state,stateSha256:hash(stateBytes)});
  priorExecutions+=state.executionCount;for(const [family,count] of Object.entries(state.familyAttempts??{})){if(!Number.isSafeInteger(count)||count<0)throw Error('OBJECTIVE_REPAIR_LEDGER_INVALID');families[family]=(families[family]??0)+count;}
 }
 if(b.amendment||history.some(x=>x.plan.objectiveBudget?.amendment))await validateAmendmentLineage(p,root,history);
 else for(const x of history)if(x.plan.objectiveBudget&&x.plan.objectiveBudget.maxTotalExecutions!==b.maxTotalExecutions)throw Error('OBJECTIVE_FAMILY_OR_BUDGET_DRIFT:'+x.plan.batchId);
 // At zero remaining, already-executed evidence may still be verified. The coordinator guards every new dispatch with the signed maxExecutions bound.
 if(priorExecutions+ownExecutions>b.maxTotalExecutions)throw Error('OBJECTIVE_EXECUTION_BUDGET_EXHAUSTED');
 if(Object.values(families).some(n=>n>=3)){
  const reset=b.diagnosisReset;
  if(!reset||reset.schema!=='GACM_DIAGNOSIS_RESET_EVIDENCE_V1'||!path.isAbsolute(reset.reportPath)||!/^[a-f0-9]{64}$/.test(reset.reportSha256)||reset.candidateDigest!==p.existingWorkspace?.initialCandidateDigest)throw Error('OBJECTIVE_THREE_FAILURE_DIAGNOSIS_RESET_REQUIRED');
  const bytes=await readExactBytes(reset.reportPath);if(hash(bytes)!==reset.reportSha256)throw Error('OBJECTIVE_DIAGNOSIS_RESET_REPORT_DRIFT');
  const report=JSON.parse(bytes.toString('utf8'));
  const stateDigests=Object.fromEntries(history.map(x=>[x.plan.batchId,x.stateSha256]));
  if(report.schema!=='GACM_DIAGNOSIS_RESET_REPORT_V1'||report.familyId!==b.familyId||report.candidateDigest!==reset.candidateDigest||canonical(report.priorBatchIds)!==canonical(b.priorBatchIds)||canonical(report.familyAttempts)!==canonical(families)||canonical(report.historicalStateDigests)!==canonical(stateDigests)||typeof report.diagnosis!=='string'||!report.diagnosis.trim()||!Array.isArray(report.failureReceipts)||!report.failureReceipts.length)throw Error('OBJECTIVE_DIAGNOSIS_RESET_REPORT_INVALID');
  for(const r of report.failureReceipts){if(!r||typeof r.path!=='string'||!path.isAbsolute(r.path)||!/^[a-f0-9]{64}$/.test(r.sha256)||!pathKey(r.path).startsWith(pathKey(proof)+path.sep)||hash(await readExactBytes(r.path))!==r.sha256)throw Error('OBJECTIVE_DIAGNOSIS_RESET_EVIDENCE_DRIFT');}
 }
 if(priorExecutions+p.maxExecutions>b.maxTotalExecutions)throw Error('OBJECTIVE_CONTINUATION_EXCEEDS_REMAINING_ATTEMPTS');
 return {familyId:b.familyId,priorExecutions,priorRepairFamilies:families,remaining:b.maxTotalExecutions-priorExecutions-ownExecutions};
}
