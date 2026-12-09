// Separate, narrowly scoped standing workflow approval; existing one-shot approvals unchanged.
import {createHash,createPublicKey,verify} from 'node:crypto';
import {lstat,mkdir,open,readFile} from 'node:fs/promises';
import path from 'node:path';
import {assertPlan,canonical,frozenDigest,type BatchPlan,type BatchState,type ApprovalResult} from './batch-coordinator.js';
const SAFE=/^standing-[a-z0-9][a-z0-9-]{1,80}[a-z0-9]$/;
const hold:ApprovalResult={status:'HOLD',authorityId:'',digest:''};
export function standingWorkflowDigest(plan:BatchPlan):string{
 const {batchId:_batchId,approval:_approval,...scope}=plan;
 return createHash('sha256').update(canonical(scope)).digest('hex');
}
export function standingDailyBatchId(authorityId:string,day:Date):string{
 if(!SAFE.test(authorityId)||!Number.isFinite(day.getTime()))throw Error('STANDING_INVOCATION_ID_INVALID');
 return authorityId+'-'+day.toISOString().slice(0,10).replaceAll('-','');
}
export function prepareStandingInvocation(template:BatchPlan,now=new Date()):BatchPlan{
 const plan:BatchPlan={...template,batchId:standingDailyBatchId(template.approval.authorityRecord,now),approval:{...template.approval,frozenDigest:''}};
 plan.approval.frozenDigest=frozenDigest(plan);
 assertPlan(plan);
 return plan;
}
export function standingRecordBody(plan:BatchPlan,issuedAt:string){
 if(!plan.standingAuthority)throw Error('STANDING_WORKFLOW_REQUIRED');
 assertPlan(plan);
 return {schema:'GACM_SIGNED_STANDING_WORKFLOW_V1',status:'APPROVED',authorityId:plan.approval.authorityRecord,
  approverId:plan.approval.approverId,workflowDigest:standingWorkflowDigest(plan),issuedAt,
  validity:'UNTIL_REVOKED_OR_SCOPE_CHANGE',maxInvocationsPerUtcDay:1};
}
async function absent(file:string){
 try{await lstat(file);return false;}
 catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return true;throw e;}
}
export async function verifyStandingApproval(plan:BatchPlan,digest:string,dir:string,key:string,principalId:string,
 now=new Date(),startedAt?:string):Promise<ApprovalResult>{
 try{
  assertPlan(plan);
  if(!plan.standingAuthority||plan.standingAuthority.principalId!==principalId||!dir||!path.isAbsolute(dir)||
     !SAFE.test(plan.approval.authorityRecord)||digest!==frozenDigest(plan))return hold;
  const id=plan.approval.authorityRecord;
  if(!await absent(path.join(dir,'standing-revoked',id+'.json')))return hold;
  const day=startedAt?new Date(startedAt):now;
  if(!Number.isFinite(day.getTime())||day>now||plan.batchId!==standingDailyBatchId(id,day))return hold;
  const r=JSON.parse(await readFile(path.join(dir,id+'.json'),'utf8'));
  const {signature,...body}=r;
  if(typeof signature!=='string'||signature.length!==88||typeof r.issuedAt!=='string'||
     !Number.isFinite(Date.parse(r.issuedAt))||Date.parse(r.issuedAt)>now.getTime()||
     canonical(body)!==canonical(standingRecordBody(plan,r.issuedAt)))return hold;
  const pub=createPublicKey(key);
  if(pub.asymmetricKeyType!=='ed25519'||!verify(null,Buffer.from(canonical(body)),pub,Buffer.from(signature,'base64')))return hold;
  return {status:'PASS',authorityId:id,digest};
 }catch{return hold;}
}
/** Call under the existing global execution lock, before dispatch. */
export async function claimStandingInvocation(plan:BatchPlan,ledgerRoot:string,proofDirectory:string,prior:BatchState|null,now=new Date()){
 if(!plan.standingAuthority||!path.isAbsolute(ledgerRoot)||!path.isAbsolute(proofDirectory)||
    plan.batchId!==standingDailyBatchId(plan.approval.authorityRecord,now))throw Error('STANDING_INVOCATION_DAY_DENIED');
 const id=plan.approval.authorityRecord,dir=path.join(ledgerRoot,'standing-workflow-receipts',id);
 const file=path.join(dir,plan.batchId+'.json');
 const body={schema:'GACM_STANDING_INVOCATION_V1',authorityId:id,batchId:plan.batchId,
  workflowDigest:standingWorkflowDigest(plan),frozenDigest:frozenDigest(plan),proofDirectory:path.resolve(proofDirectory)};
 await mkdir(dir,{recursive:true});
 if(!await absent(file)){
  const saved=JSON.parse(await readFile(file,'utf8'));
  if(canonical(saved)!==canonical(body)||!prior||prior.batchId!==plan.batchId||prior.frozenDigest!==body.frozenDigest)
    throw Error('STANDING_INVOCATION_REPLAY_OR_INTERRUPTED_CLAIM');
  return;
 }
 if(prior)throw Error('STANDING_INVOCATION_LEDGER_MISSING');
 const h=await open(file,'wx');
 try{await h.writeFile(JSON.stringify(body)+'\n');await h.sync();}
 finally{await h.close();}
}
