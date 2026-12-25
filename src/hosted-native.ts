import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {lstat,readdir} from 'node:fs/promises';
import path from 'node:path';
import type {Scope} from './production-admission.js';
import {protectedFile} from './release-evidence.js';
import {priorRecord,readLive} from './vercel-linked-native.js';
import {githubName,checkVercelLinkedSettlement} from './vercel-linked-release.js';
import {canonical} from './batch-coordinator.js';
import {hostedDecision,validateHostedRequest,type HostedRequest,type Qualification} from './hosted-decision.js';

async function evidence(proof:string,id:string){
 assert.match(id,/^[a-f0-9]{64}$/);
 const bytes=await protectedFile(proof,path.join(proof,'HOSTED-EVIDENCE-'+id+'.json'));
 assert.equal(createHash('sha256').update(bytes).digest('hex'),id,'HOSTED_EVIDENCE_DRIFT');
 return JSON.parse(bytes.toString('utf8'));
}
function repositoryNumber(repository:string, id:number){
 assert.ok(Number.isSafeInteger(id)&&id>0,'HOSTED_REPOSITORY_ID_REQUIRED');
 const name=githubName(repository);
 assert.ok(name,'HOSTED_GITHUB_REPOSITORY_REQUIRED');
 assert.match(name,/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/);
 const r=JSON.parse(execFileSync('gh',['api','--hostname','github.com','repositories/'+id,'--jq','{id,full_name}'],
  {encoding:'utf8',timeout:30000,windowsHide:true,stdio:['ignore','pipe','ignore']}));
 assert.equal(r.id,id,'HOSTED_REPOSITORY_ID_DRIFT');
 assert.equal(r.full_name.toLowerCase(),name,'HOSTED_RENAME_DRIFT');
 return r.id;
}
// A missing request field must not downgrade a linked project to a Git-only grant.
export async function requiresHosting(root:string,proof:string,repository:string){
 try{await lstat(path.join(root,'.vercel'));return true}
 catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e}
 for(const file of await readdir(proof)){
  if(!/^VERCEL-OBSERVATION-[a-f0-9]{64}\.json$/.test(file))continue;
  const record=await priorRecord(proof,file.slice('VERCEL-OBSERVATION-'.length,-5));
  if(record.observation.repository===githubName(repository))return true;
 }
 return false;
}
export async function readProviderPair(proof:string,usageId:string,recoveryId:string){
 assert.notEqual(usageId,recoveryId,'HOSTED_READBACK_REUSE');
 const usage=await evidence(proof,usageId);
 const recovery=await evidence(proof,recoveryId);
 assert.ok(usage.teamId===recovery.teamId&&usage.currency==='USD'&&recovery.operatorRole==='OWNER'&&
  recovery.routingTargetId===recovery.id&&recovery.readyState==='READY'&&recovery.target==='production'&&
  Date.parse(usage.asOf)<=Date.now()&&Date.now()<Date.parse(recovery.validUntil),'HOSTED_SOURCE_INVALID');
 return {usage,recovery};
}
export async function bindHosting(proof:string,s:Scope,refs:HostedRequest){
 validateHostedRequest(refs);
 const prior=await priorRecord(proof,refs.observation);
 const q=await evidence(proof,refs.qualification) as Qualification;
 assert.ok(Date.parse(prior.observedAt)<=Date.now()&&Date.parse(prior.observedAt)>=Date.parse(q.measuredAt)&&
  Date.parse(prior.observedAt)<Date.parse(q.validUntil),'HOSTED_OBSERVATION_OUTSIDE_WINDOW');
 const billing=await evidence(proof,q.billingEvidence),rollback=await evidence(proof,q.rollbackEvidence);
 // The protected issuer retains the original redacted provider readbacks as
 // separate immutable records. A summary, attestation flag or HTTP 200 alone
 // cannot establish capacity or availability of the old deployment.
 const {usage,recovery}=await readProviderPair(proof,billing.sourceDigest,rollback.sourceDigest);
 assert.ok(billing.sourceDigest!==rollback.sourceDigest&&usage.teamId===q.team&&usage.asOf===q.measuredAt&&
  usage.periodStart===billing.periodStart&&usage.periodEnd===billing.periodEnd&&usage.currency==='USD'&&
  usage.includedAllocationUsd===q.includedUsd&&Array.isArray(usage.meteredCostsUsd)&&usage.meteredCostsUsd.length>0&&
  usage.meteredCostsUsd.every((v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>=0)&&
  usage.meteredCostsUsd.reduce((n:number,x:number)=>n+x,0)===q.usedUsd&&
  typeof billing.maxBuildMinutes==='number'&&Number.isFinite(billing.maxBuildMinutes)&&billing.maxBuildMinutes>0&&
  Number.isSafeInteger(billing.maxBuildCpus)&&billing.maxBuildCpus>0&&
  typeof billing.usdPerCpuMinute==='number'&&billing.usdPerCpuMinute>0&&
  billing.maxBuildMinutes*billing.maxBuildCpus*billing.usdPerCpuMinute<=q.estimatedBuildUsd&&
  billing.project===q.project&&billing.candidate===q.candidate&&billing.tree===q.tree,'HOSTED_METERING_EVIDENCE_REQUIRED');
 assert.ok(usage.chargeCount>0&&usage.usdPerCpuMinute===billing.usdPerCpuMinute&&
  Date.parse(usage.periodStart)<=Date.parse(q.measuredAt)&&Date.parse(q.measuredAt)<Date.parse(usage.periodEnd)&&
  Date.parse(usage.queryEnd)<=Date.parse(usage.periodEnd)&&usage.delayedMetering===true&&
  usage.lastProviderDay===new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Los_Angeles'}).format(Date.parse(q.measuredAt))&&billing.maxBuildCpus===30&&
  billing.maxBuildMinutes===45&&recovery.operatorRole==='OWNER','HOSTED_OPERATOR_SOURCE_DRIFT');
 const before=prior.observation;
 assert.ok('prior' in before&&before.prior&&'deployedRef' in before&&
  recovery.id===q.deployment&&recovery.projectId===q.project&&recovery.teamId===q.team&&recovery.readyState==='READY'&&
  recovery.target==='production'&&recovery.gitSource?.type==='github'&&recovery.gitSource.repoId===q.repoId&&
  recovery.gitSource.sha===before.prior.gitCommit&&recovery.gitSource.ref===before.deployedRef&&
  recovery.routingTargetId===q.deployment&&recovery.operation==='instant-rollback'&&recovery.buildCount===0&&
  recovery.validUntil===q.validUntil&&canonical(recovery.productionDomains)===canonical(q.domains),'HOSTED_EXACT_ROLLBACK_REQUIRED');
 // Only operator-qualified, separately captured proof is admissible. Never infer credit from plan.
 assert.ok(billing.schema==='HOSTED_CAPACITY_READBACK_V1'&&billing.team===q.team&&billing.measuredAt===q.measuredAt&&
  billing.includedUsd===q.includedUsd&&billing.usedUsd===q.usedUsd&&billing.estimatedBuildUsd===q.estimatedBuildUsd&&
  billing.currency==='USD'&&Date.parse(billing.periodStart)<=Date.parse(q.measuredAt)&&Date.parse(billing.periodEnd)>=Date.parse(q.validUntil)&&
  Number.isFinite(Date.parse(billing.periodStart))&&Number.isFinite(Date.parse(billing.periodEnd))&&
  billing.provider==='vercel'&&billing.complete===true,'HOSTED_CAPACITY_DRIFT');
 assert.ok(rollback.schema==='HOSTED_RECOVERY_READBACK_V1'&&rollback.team===q.team&&rollback.project===q.project&&
  rollback.deployment===q.deployment&&rollback.observation===refs.observation&&rollback.eligible===true&&
  rollback.method===q.rollback&&rollback.ownerOperated===true&&rollback.rebuild===false&&
  rollback.validUntil===q.validUntil&&canonical(rollback.domains)===canonical(q.domains),'HOSTED_RECOVERY_DRIFT');
 assert.equal(q.builds,1);
 const repoId=repositoryNumber(s.repository,before.repoId);
 const x=await readLive(s.project,s.endpoint_identity.slice('refs/heads/'.length));
 // A digest establishes byte identity, not the provider of the bytes.
 // Re-read independently before presenting or consuming a signed decision.
 const {captureProvider}=await import('./hosted-issuer.js');
 const fresh=await captureProvider(q.team,q.project,q.deployment);
 const latest=fresh.usage;
 assert.ok(latest.periodStart===usage.periodStart&&latest.periodEnd===usage.periodEnd&&
  latest.includedAllocationUsd===q.includedUsd&&latest.usdPerCpuMinute===billing.usdPerCpuMinute&&
  latest.meteredCostsUsd.reduce((sum,cost)=>sum+cost,0)===q.usedUsd&&
  latest.lastProviderDay===usage.lastProviderDay&&latest.chargeCount===usage.chargeCount&&Date.parse(q.validUntil)<=Date.parse(fresh.recovery.validUntil)&&
  canonical({...fresh.recovery,validUntil:q.validUntil})===canonical(recovery),'HOSTED_PROVIDER_SOURCE_DRIFT');
 const decision=hostedDecision(s,refs,prior.observation,x.observation,q,repoId,Date.now());
 return {...decision,capacityReadback:billing.sourceDigest,recoveryReadback:rollback.sourceDigest,
  protectedObservationTime:prior.observedAt};
}
export type Decision=Awaited<ReturnType<typeof bindHosting>>;
export async function settleHosting(proof:string,s:Scope,d:Decision){
 const r=await priorRecord(proof,d.refs.observation),o=r.observation;
 assert.equal(d.branch,s.endpoint_identity.slice('refs/heads/'.length),'HOSTED_RECONCILIATION_REF');
 assert.equal(d.qualification.candidate,s.candidate_sha,'HOSTED_RECONCILIATION_SHA');
 assert.ok('prior' in o&&o.prior&&'teamId' in o&&'projectId' in o&&'repoId' in o,'HOSTED_PREVIOUS_REQUIRED');
 const x=await readLive(s.project,d.branch),live=x.observation;
 assert.ok('teamId' in live&&'projectId' in live&&'repoId' in live&&live.teamId===o.teamId&&live.projectId===o.projectId&&
  live.repoId===o.repoId&&repositoryNumber(s.repository,o.repoId)===o.repoId&&live.authority.repository===s.repository&&
  live.authority.projectAttachmentDigest===s.attachment_digest&&live.authority.governanceDigest===s.governance_digest&&
  live.authority.governanceCommit===s.governance_commit&&live.authority.startSha===s.candidate_sha&&
  canonical(d.prior)===canonical(o.prior),'HOSTED_SETTLEMENT_SCOPE_DRIFT');
 assert.equal(live.productionBranch,d.branch,'HOSTED_BRANCH_DRIFT');
 assert.equal(live.authority.branch,d.branch,'HOSTED_AUTHORITY_BRANCH_DRIFT');
 assert.equal(live.authority.project,s.project,'HOSTED_AUTHORITY_PROJECT_DRIFT');
 assert.equal(live.authority.governanceRepository,d.authority.governanceRepository,'HOSTED_GOVERNANCE_REPOSITORY_DRIFT');
 const settled=checkVercelLinkedSettlement(x.input,s.candidate_sha,d.prior.productionDomains[0]!,o.prior);
 assert.ok(settled.status==='PASS'&&'prior' in settled&&canonical(settled.prior.productionDomains)===canonical(d.prior.productionDomains),'HOSTED_UNRESOLVED_NO_REDISPATCH');
 return {deployment:settled.prior,domainContinuity:true,productAcceptance:false,releaseAuthorized:false};
}
