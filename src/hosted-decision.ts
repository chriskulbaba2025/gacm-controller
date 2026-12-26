/** Hosted admission is a supplement to the native signed decision, never a sender. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {canonical} from './batch-coordinator.js';
import type {Scope} from './production-admission.js';
import {githubName,commit,cliSource,row,validId} from './vercel-linked-release.js';

export const digest=(x:unknown)=>createHash('sha256').update(canonical(x)).digest('hex');
const hex=/^[0-9a-f]{64}$/;
export type HostedRequest={observation:string;qualification:string};
export function validateHostedRequest(x:HostedRequest){
 assert.ok(x&&Object.keys(x).sort().join(',')==='observation,qualification'&&
   [x.observation,x.qualification].every(v=>typeof v==='string'&&hex.test(v)),'HOSTED_PROTECTED_REFERENCES_REQUIRED');
}
export type Qualification={
 schema:'HOSTED_OPERATOR_QUALIFICATION_V1';observation:string;releaseId:string;candidate:string;tree:string;
 team:string;project:string;repoId:number;deployment:string;domains:string[];measuredAt:string;validUntil:string;
 billingEvidence:string;rollbackEvidence:string;includedUsd:number;usedUsd:number;estimatedBuildUsd:number;
 rollback:'VERIFIED_OWNER_INSTANT_ROUTING_ONLY';currency:'USD';builds:1;upgrades:false;additionalServices:false;
};
export function hostedDecision(s:Scope,refs:HostedRequest,prior:unknown,current:unknown,q:Qualification,githubId:number,now:number){
 validateHostedRequest(refs);
 assert.equal(canonical(prior),canonical(current),'HOSTED_LIVE_DRIFT');
 const o=prior as {repository:string;remoteSha:string;branch:string;status:string;autoAssignCustomDomains:boolean;
   linkStatus:string;reason:string;repoId:number;teamId:string;projectId:string;productionBranch:string;
   prior:import('./vercel-linked-release.js').PriorHosting;deployedRef:string|null;plan:string;
   authority:{project:string;repository:string;governanceRepository:string;projectAttachmentDigest:string;governanceCommit:string;governanceDigest:string;branch:string;startSha:string}
 };
 const a=o.authority;
 assert.ok(typeof q==='object'&&q!==null&&Array.isArray(q.domains)&&q.domains.every(d=>typeof d==='string'),'HOSTED_TYPED_QUALIFICATION');
 assert.ok(s.action==='publish'&&s.provider_id==='github'&&s.environment==='production'&&o.linkStatus==='PASS'&&o.autoAssignCustomDomains===true&&
   ['CLI_ROUTING_PRIOR_ONLY','DEPLOYED_REF_MISMATCH_ROLLBACK_IDENTITY_HOLD','REMOTE_AND_HOSTED_SOURCE_DIFFER','LINK_AND_CURRENT_SOURCE_VERIFIED'].includes(o.reason)&&
   a.project===s.project&&!!a.governanceRepository&&a.repository===s.repository&&githubName(s.repository)===o.repository&&
   a.projectAttachmentDigest===s.attachment_digest&&a.governanceCommit===s.governance_commit&&a.governanceDigest===s.governance_digest&&
   a.startSha===s.current_authoritative_sha&&o.remoteSha===a.startSha&&a.branch===o.productionBranch&&
   s.endpoint_identity==='refs/heads/'+a.branch&&Number.isSafeInteger(githubId)&&githubId>0&&o.repoId===githubId&&
   o.branch===a.branch&&o.prior.gitCommit!==s.candidate_sha&&o.remoteSha!==s.candidate_sha&&typeof o.plan==='string'&&o.plan.length>0&&o.plan!=='UNKNOWN','HOSTED_SCOPE_DRIFT');
 assert.equal(Object.keys(q).sort().join(','),[
  'schema','observation','releaseId','candidate','tree','team','project','repoId','deployment','domains','measuredAt','validUntil',
  'billingEvidence','rollbackEvidence','includedUsd','usedUsd','estimatedBuildUsd','rollback','currency','builds','upgrades','additionalServices'
 ].sort().join(','),'HOSTED_QUALIFICATION_SCHEMA');
 const start=Date.parse(q.measuredAt),end=Date.parse(q.validUntil);
 assert.ok(new Date(start).toISOString()===q.measuredAt&&new Date(end).toISOString()===q.validUntil,'HOSTED_TIME_INVALID');
 assert.ok(q.schema==='HOSTED_OPERATOR_QUALIFICATION_V1'&&q.observation===refs.observation&&q.releaseId===s.release_id&&
   q.candidate===s.candidate_sha&&q.tree===s.operational_context_id&&q.team===o.teamId&&q.project===o.projectId&&
   q.repoId===o.repoId&&q.deployment===o.prior.deploymentId&&canonical(q.domains)===canonical(o.prior.productionDomains)&&
   q.rollback==='VERIFIED_OWNER_INSTANT_ROUTING_ONLY'&&q.currency==='USD'&&q.builds===1&&q.upgrades===false&&q.additionalServices===false&&
   [q.billingEvidence,q.rollbackEvidence].every(x=>typeof x==='string'&&hex.test(x))&&q.billingEvidence!==q.rollbackEvidence&&
   [q.includedUsd,q.usedUsd,q.estimatedBuildUsd].every(n=>Number.isFinite(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER)&&q.estimatedBuildUsd>0&&
   q.includedUsd-q.usedUsd>=q.estimatedBuildUsd&&start<=now&&now<end&&end-start<=86400000,'HOSTED_COST_OR_RECOVERY_UNPROVEN');
 assert.ok(o.prior.productionDomains.length>0&&o.prior.productionDomains.every(x=>typeof x==='string'&&x.length>0)&&
  validId(o.prior.deploymentId,'dpl')&&(o.prior.source==='cli'?
   o.reason==='CLI_ROUTING_PRIOR_ONLY'&&o.status==='HOLD'&&o.deployedRef===null&&cliSource(row(o.prior))&&o.prior.gitCommit===undefined:
   o.reason!=='CLI_ROUTING_PRIOR_ONLY'&&o.deployedRef&&commit(o.prior.gitCommit))&&o.teamId&&o.projectId,'HOSTED_MISSING_PRIOR');
 return {schema:'HOSTED_LINKED_DECISION_V1',refs,qualification:q,prior:o.prior,priorRef:o.deployedRef,branch:a.branch,
  sourceRefEquivalent:o.deployedRef===a.branch&&o.prior.gitCommit===o.remoteSha,githubRollbackPermitted:false,
  team:o.teamId,project:o.projectId,repository:o.repository,repoId:o.repoId,authority:a,
  plan:o.plan,remainingEstimateUsd:q.includedUsd-q.usedUsd,acceptResidualMeteredRisk:true,zeroSpendGuaranteed:false,
  transport:'ONE_CONDITIONAL_GITHUB_PUBLISH',recovery:'OWNER_ONLY_ROUTE_TO_PRIOR_NO_REBUILD_AFTER_FAILURE',
  automaticRollback:false,executionAuthorized:false} as const;
}
