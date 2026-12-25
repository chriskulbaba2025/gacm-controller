/** Separate release boundary. Local approvals never authorize an external action.
 * Only a protected host adapter can supply live observations and perform the action.
 * No scheduler, batch, MCP or CLI parameter can supply executable code. */
import {createHash, createPublicKey, verify} from 'node:crypto';
import {open} from 'node:fs/promises';
import path from 'node:path';
import {canonical, type BatchPlan, type BatchState, frozenDigest} from './batch-coordinator.js';

const hash=(data:Buffer|string)=>createHash('sha256').update(data).digest('hex');
const hex=/^[a-f0-9]{64}$/;
const commit=/^[a-f0-9]{40}$/;
const safe=/^[a-zA-Z0-9][\w-]{2,100}$/;
const requireCheck=(value:unknown,reason:string)=>{if(!value)throw Error('RELEASE_'+reason)};
const fields=['project','repository','run_id','candidate_sha','candidate_artifact_identity','current_authoritative_sha',
 'rollback_target_sha','governance_commit','governance_digest','controller_sha','operational_context_id',
 'attachment_digest','acceptance_digest','provider_id','account_identity','endpoint_identity','environment',
 'action','release_id','rollback_artifact'] as const;
export type Scope=Record<typeof fields[number],string> & {hostedDigest?:string};
type Grant={schema:'GACM_OWNER_PRODUCTION_ACTION_V1';scope:Scope;decisionDigest:string;issuedAt:string;
 expiresAt:string;signature:string};
type Observation={scope:Scope;decisionDigest:string;reviewStatus:'READY_FOR_OWNER';effectsReconciled:boolean;
 verifiedCandidateTree:boolean;rollbackVerified:boolean;revoked:boolean};
export function checkReleaseGrant(grant:Grant,live:Observation,key:string,now:number){
 const {signature,...body}=grant;
 const s=grant.scope;
 requireCheck(grant.schema==='GACM_OWNER_PRODUCTION_ACTION_V1'&&
   Object.keys(body).sort().join(',')==='decisionDigest,expiresAt,issuedAt,schema,scope'&&
   typeof signature==='string'&&verify(null,Buffer.from(canonical(body)),createPublicKey(key),Buffer.from(signature,'base64')),'OWNER_SIGNATURE');
 requireCheck(new Date(grant.issuedAt).toISOString()===grant.issuedAt&&new Date(grant.expiresAt).toISOString()===grant.expiresAt&&
   Date.parse(grant.issuedAt)<=now&&now<Date.parse(grant.expiresAt)&&live.revoked===false,'EXPIRED_OR_REVOKED');
 requireCheck((s.hostedDigest===undefined?Object.keys(s).length===fields.length:
   Object.keys(s).length===fields.length+1&&Object.hasOwn(s,'hostedDigest')&&typeof s.hostedDigest==='string'&&
   hex.test(s.hostedDigest)&&s.action==='publish'&&s.provider_id==='github')&&fields.every(f=>Object.hasOwn(s,f)&&typeof s[f]==='string'&&
   /^[\x21-\x7e]{1,512}$/.test(s[f]))&&safe.test(s.release_id)&&safe.test(s.run_id)&&s.environment==='production'&&
   ['publish','deploy','rollback'].includes(s.action)&&[s.governance_commit,s.controller_sha,s.current_authoritative_sha,
   s.candidate_sha,s.rollback_target_sha].every(v=>commit.test(v))&&[s.attachment_digest,s.acceptance_digest,
   s.candidate_artifact_identity,s.governance_digest,s.rollback_artifact,grant.decisionDigest].every(v=>hex.test(v)),'INVALID_BINDING');
 requireCheck(live.reviewStatus==='READY_FOR_OWNER'&&live.effectsReconciled===true&&live.verifiedCandidateTree===true&&
   live.rollbackVerified===true&&live.decisionDigest===grant.decisionDigest&&canonical(live.scope)===canonical(s),'IDENTITY_DRIFT');
}
export function checkCompletedSource(s:Scope,p:BatchPlan,b:BatchState){
 requireCheck(p.project===s.project&&p.repository===s.repository&&p.batchId===s.run_id&&b.batchId===p.batchId&&
   p.projectAttachmentDigest===s.attachment_digest&&commit.test(p.governanceCommit??'')&&hex.test(p.governanceDigest??'')&&
   p.permitsProductionMutation===false&&p.permitsPushMergeDeployPublish===false&&frozenDigest(p)===b.frozenDigest&&
   b.phase==='COMPLETE'&&b.inFlight===null&&b.accepted.length===p.tranches.length&&b.accepted.length>0&&
   b.accepted.at(-1)?.changeDigest===s.candidate_artifact_identity&&b.lastCandidate?.changeDigest===s.candidate_artifact_identity&&
   b.accepted.at(-1)!.evidenceRefs.length>0,'UNACCEPTED_SOURCE');
}
async function putOnce(file:string,value:unknown){
 const fd=await open(file,'wx',0o600);
 try{await fd.writeFile(canonical(value)+'\n');await fd.sync()}finally{await fd.close()}
}
export async function reserveRelease(proof:string,scope:Scope,decisionDigest:string,hosted?:unknown){
 const target=path.join(proof,'PRODUCTION-'+hash(scope.release_id));
 if(scope.hostedDigest!==undefined||hosted!==undefined)
  requireCheck(hosted!==undefined&&scope.hostedDigest===hash(canonical(hosted)),'HOSTED_CLAIM_DRIFT');
 await putOnce(target+'.claim.json',{scope,decisionDigest,...(hosted===undefined?{}:{hosted}),state:'PENDING_RECONCILIATION'});
}
