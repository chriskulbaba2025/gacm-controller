import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {generateKeyPairSync,sign} from 'node:crypto';
import {canonical} from './batch-coordinator.js';
import {checkReleaseGrant,reserveRelease,type Scope} from './production-admission.js';
import {observeVercelLinkedProject as observe,checkVercelLinkedSettlement as settle} from './vercel-linked-release.js';
import {hostedDecision,digest,type Qualification} from './hosted-decision.js';
const sha='a'.repeat(40),old='b'.repeat(40);
function fixture(org:string,repo:string,repoId:number){
 const orgId='team_'+org,projectId='prj_'+repo,id='dpl_'+repo,productionDomains=[repo+'.example.org',repo+'.example.net'];
 return {repository:'https://github.com/'+org+'/'+repo+'.git',branch:'main',remoteSha:sha,binding:{orgId,projectId},
  team:{team:{id:orgId,billing:{plan:'pro'},defaultContinuousUsageKind:'metered'}},
  project:{id:projectId,accountId:orgId,autoAssignCustomDomains:true,targets:{production:{id}},ssoProtection:{deploymentType:'all_except_custom_domains'},
   link:{type:'github',org,repo,repoId,productionBranch:'main'}},
  domains:{domains:[...productionDomains.map(name=>({name,verified:true,gitBranch:null})),{name:'branch.example.com',verified:true,gitBranch:'old'}],pagination:{next:null,count:productionDomains.length+1}},
  deployment:{id,projectId,ownerId:orgId,target:'production',readyState:'READY',aliasAssigned:true,alias:[...productionDomains,'auto-branch.example.com'],
   gitSource:{type:'github',repoId,ref:'main',sha}},productionDomains};
}

const now=Date.parse('2026-12-25T04:00:00Z'),candidate='c'.repeat(40),tree='d'.repeat(40),h='e'.repeat(64);
const refs={observation:'a'.repeat(64),qualification:'b'.repeat(64)};
for(const app of [fixture('orchard','pears',12),fixture('harbor','boats',34)]){
 test('bounded linked production decision '+app.repository,async()=>{
  const project=app.project.link.repo,repoId=app.project.link.repoId;
  const deployed={...app.deployment,gitSource:{...app.deployment.gitSource,ref:'previous/ref',sha:old}};
  const input={...app,deployment:deployed};
  const authority={project,repository:app.repository,governanceRepository:'https://github.com/shared/governance',projectAttachmentDigest:h,branch:app.branch,startSha:sha,governanceCommit:sha,governanceDigest:h};
  const o={...observe(input),authority};
  assert.equal(o.status,'HOLD');assert.equal(o.executionAuthorized,false);
  const scope:Scope={project,repository:app.repository,run_id:'batch-'+project,candidate_sha:candidate,candidate_artifact_identity:h,
   current_authoritative_sha:sha,rollback_target_sha:sha,governance_commit:sha,governance_digest:h,controller_sha:sha,
   operational_context_id:tree,attachment_digest:h,acceptance_digest:h,provider_id:'github',account_identity:app.project.link.org,
   endpoint_identity:'refs/heads/main',environment:'production',action:'publish',release_id:'release-'+project,rollback_artifact:h};
  const q:Qualification={schema:'HOSTED_OPERATOR_QUALIFICATION_V1',observation:refs.observation,releaseId:scope.release_id,candidate,tree,
   team:app.binding.orgId,project:app.binding.projectId,repoId,deployment:deployed.id,domains:[...app.productionDomains].sort(),
   measuredAt:new Date(now-1000).toISOString(),validUntil:new Date(now+60000).toISOString(),
   billingEvidence:'c'.repeat(64),rollbackEvidence:'f'.repeat(64),includedUsd:20,usedUsd:5,estimatedBuildUsd:4,
   rollback:'VERIFIED_OWNER_INSTANT_ROUTING_ONLY',currency:'USD',builds:1,upgrades:false,additionalServices:false};
  const cli={...o,status:'HOLD',reason:'CLI_ROUTING_PRIOR_ONLY',deployedRef:null,
   prior:{deploymentId:deployed.id,productionDomains:q.domains,source:'cli',createdAt:100}};
  const routed=hostedDecision(scope,refs,cli,structuredClone(cli),q,repoId,now);
  assert.equal(routed.priorRef,null);assert.equal(routed.sourceRefEquivalent,false);
  assert.equal(routed.githubRollbackPermitted,false);assert.equal(routed.executionAuthorized,false);
  for(const change of [{autoAssignCustomDomains:false},{reason:'PRODUCTION_CONFIGURATION_HOLD'},{deployedRef:'main'},{reason:'LINK_AND_CURRENT_SOURCE_VERIFIED'},{status:'PASS'},
   {prior:{...cli.prior,gitCommit:old}},{prior:{...cli.prior,createdAt:0}}]){
   const bad={...cli,...change};
   assert.throws(()=>hostedDecision(scope,refs,bad,bad,q,repoId,now));
  }
  assert.throws(()=>hostedDecision(scope,refs,cli,{...cli,prior:{...cli.prior,createdAt:101}},q,repoId,now));
  const decision=hostedDecision(scope,refs,o,structuredClone(o),q,repoId,now);
  assert.equal(decision.prior.gitCommit,old);assert.equal(decision.priorRef,'previous/ref');
  assert.equal(decision.zeroSpendGuaranteed,false);assert.equal(decision.executionAuthorized,false);
  assert.equal(decision.automaticRollback,false);
  for(const patch of [{repoId:99},{team:'team_other'},{project:'prj_other'},{deployment:'dpl_other'},{domains:[]},{usedUsd:19},
   {upgrades:true},{additionalServices:true},{builds:2},{rollback:'REBUILD'},{estimatedBuildUsd:0},{candidate:sha},{tree:old},
   {releaseId:'different'},{observation:h},{billingEvidence:''},{validUntil:new Date(now).toISOString()}])
   assert.throws(()=>hostedDecision(scope,refs,o,o,{...q,...patch} as Qualification,repoId,now));
  for(const patch of [{remoteSha:old},{repoId:99},{deployedRef:'main'},{prior:{}},{teamId:'team_other'},{projectId:'prj_other'}])
   assert.throws(()=>hostedDecision(scope,refs,o,{...o,...patch},q,repoId,now));
  assert.throws(()=>hostedDecision(scope,refs,o,o,q,repoId+1,now));
  const blocked={...observe({...input,project:{...app.project,paused:true}}),authority};
  assert.throws(()=>hostedDecision(scope,refs,blocked,blocked,q,repoId,now));
  const {privateKey,publicKey}=generateKeyPairSync('ed25519'),key=publicKey.export({format:'pem',type:'spki'}).toString();
  const bound={...scope,hostedDigest:digest(decision)};
  const body={schema:'GACM_OWNER_PRODUCTION_ACTION_V1' as const,scope:bound,decisionDigest:digest({scope:bound,decision}),
   issuedAt:new Date(now-1).toISOString(),expiresAt:q.validUntil};
  const signed={...body,signature:sign(null,Buffer.from(canonical(body)),privateKey).toString('base64')};
  const live={scope:bound,decisionDigest:body.decisionDigest,reviewStatus:'READY_FOR_OWNER' as const,effectsReconciled:true,
   verifiedCandidateTree:true,rollbackVerified:true,revoked:false};
  checkReleaseGrant(signed,live,key,now);
  assert.throws(()=>checkReleaseGrant({...signed,signature:''},live,key,now));
  assert.throws(()=>checkReleaseGrant(signed,{...live,scope},key,now));
  assert.throws(()=>checkReleaseGrant(signed,{...live,revoked:true},key,now));
  assert.throws(()=>checkReleaseGrant(signed,{...live,effectsReconciled:false},key,now));
  const dir=await mkdtemp(path.join(os.tmpdir(),'hosted-claim-'));
  try{
   await assert.rejects(reserveRelease(dir,bound,body.decisionDigest,{...decision,branch:'other'}));
   await reserveRelease(dir,bound,body.decisionDigest,decision);
   await assert.rejects(reserveRelease(dir,bound,body.decisionDigest,decision),/EEXIST/);
  }finally{await rm(dir,{recursive:true,force:true})}
  const target={...app,remoteSha:candidate,project:{...app.project,targets:{production:{id:'dpl_next'}}},
   deployment:{...app.deployment,id:'dpl_next',gitSource:{...app.deployment.gitSource,sha:candidate}}};
  assert.equal(settle(target,candidate,app.productionDomains[0]!,decision.prior).status,'PASS');
  assert.equal(settle(input,candidate,app.productionDomains[0]!,decision.prior).status,'HOLD');
  assert.equal(settle({...target,deployment:{...target.deployment,alias:app.productionDomains.slice(1)}},candidate,app.productionDomains[0]!,decision.prior).status,'HOLD');
 });
}
