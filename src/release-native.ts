/** Native owner-operated GitHub publication/rollback. The existing independent
 * batch verification remains the acceptance source. No product is enrolled here. */
import assert from 'node:assert/strict';
import {createHash,createPublicKey,sign,verify} from 'node:crypto';
import {readFile,lstat,readdir,open} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline/promises';
import {approvalCoversBatchWindow} from './execution-timing.js';
import path from 'node:path';
import {canonical,type BatchPlan,frozenDigest} from './batch-coordinator.js';
import {batchProofLocation,loadBoundBatchState} from './batch-proof.js';
import {attachedBatchStorage,physicalAttachmentPath,readProjectAttachment} from './project-authority-registry.js';
import {inspectAttachedBatchProject} from './batch-live.js';
import {acquireExecutionLock} from './execution-lock.js';
import {checkCompletedSource,checkReleaseGrant,reserveRelease,type Scope} from './production-admission.js';
import {bindReleaseCommit,nativeAcceptance,protectedFile} from './release-evidence.js';
import {bindHosting,requiresHosting,settleHosting} from './hosted-native.js';
import {digest,validateHostedRequest,type HostedRequest} from './hosted-decision.js';
import {githubAdapter} from './github-release-adapter.js';

const sha=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const safe=/^[A-Za-z0-9][\w-]{2,100}$/;
const commit=/^[a-f0-9]{40}$/;
const idPath=(proof:string,id:string)=>path.join(proof,'PRODUCTION-'+sha(id));
const sameTarget=(a:Scope,b:Scope)=>['repository','provider_id','account_identity','endpoint_identity','environment'].every(k=>a[k as keyof Scope]===b[k as keyof Scope]);
const readJson=async(root:string,file:string)=>JSON.parse((await protectedFile(root,file)).toString());
async function once(file:string,value:unknown){const h=await open(file,'wx',0o600);try{await h.writeFile(canonical(value)+'\n');await h.sync()}finally{await h.close()}}
function git(cwd:string,...args:string[]){return execFileSync('git',['--no-replace-objects','-C',cwd,...args],{encoding:'utf8',timeout:60000,maxBuffer:1024*1024}).trim()}
async function exists(file:string){try{await lstat(file);return true}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e}}
export type Request={project:string;batchId:string;candidateSha:string;releaseId:string;targetRef:string;action:'publish'|'rollback';priorReleaseId?:string;hosted?:HostedRequest};
export function validateReleaseRequest(r:Request){
 assert.ok(r&&typeof r==='object'&&Object.keys(r).every(k=>['project','batchId','candidateSha','releaseId','targetRef','action','priorReleaseId','hosted'].includes(k)),'RELEASE_REQUEST_SCHEMA');
 assert.ok([r.project,r.batchId,r.releaseId].every(v=>typeof v==='string'&&safe.test(v))&&typeof r.candidateSha==='string'&&commit.test(r.candidateSha),'RELEASE_REQUEST_IDENTITY');
 assert.ok(r.action==='publish'||r.action==='rollback','RELEASE_REQUEST_ACTION');
 assert.ok(typeof r.targetRef==='string'&&/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(r.targetRef),'RELEASE_REQUEST_REF');
 if(r.hosted!==undefined){
  assert.equal(r.action,'publish','HOSTED_GIT_ROLLBACK_DENIED');
  validateHostedRequest(r.hosted);
 }
 if(r.action==='rollback')assert.ok(typeof r.priorReleaseId==='string'&&safe.test(r.priorReleaseId)&&r.releaseId!==r.priorReleaseId,'RELEASE_ROLLBACK_PARENT_REQUIRED');
 else assert.equal(r.priorReleaseId,undefined,'RELEASE_UNEXPECTED_PARENT');
}
async function pendingTarget(proof:string,s:Scope){
 for(const n of await readdir(proof)){
  if(!/^PRODUCTION-[a-f0-9]{64}\.claim\.json$/.test(n))continue;
  const file=path.join(proof,n),prior=await readJson(proof,file);
  if(!sameTarget(prior.scope,s)&&!((prior.scope.hostedDigest||s.hostedDigest)&&
     prior.scope.repository.toLowerCase().replace(/\.git$/,'')===s.repository.toLowerCase().replace(/\.git$/,'')))continue;
  if(prior.scope.hostedDigest&&prior.scope.candidate_sha===s.candidate_sha)throw Error('HOSTED_CANDIDATE_ALREADY_CLAIMED');
  const resolved=file.replace('.claim.json','.resolution.json');
  if(!(await exists(resolved)))throw Error('RELEASE_TARGET_UNRESOLVED_PRIOR_EFFECT');
  const receipt=await readJson(proof,resolved);
  if(prior.scope.hostedDigest)assert.ok(prior.hosted&&digest(prior.hosted)===prior.scope.hostedDigest&&
   receipt.hosted?.domainContinuity===true&&receipt.hosted.deployment?.gitCommit===prior.scope.candidate_sha&&
   receipt.hosted.deployment.deploymentId!==prior.hosted.prior.deploymentId&&
   canonical(receipt.hosted.deployment.productionDomains)===canonical(prior.hosted.prior.productionDomains),'HOSTED_UNRESOLVED');
  assert.ok(receipt.claimDigest===sha(canonical(prior))&&receipt.status==='PASS'&&receipt.observedSha===(prior.scope.action==='rollback'?prior.scope.rollback_target_sha:prior.scope.candidate_sha),'RELEASE_TARGET_RESOLUTION_INVALID');
 }
}
/** Current controller and governance must actually be active. No signed plan is changed. */
async function source(r:Request, capture=false){
 validateReleaseRequest(r);
 const store=attachedBatchStorage(),enrolled=readProjectAttachment(r.project);
 const loc=batchProofLocation(r.project,r.batchId);
 assert.equal(path.resolve(loc.root),path.resolve(store.proof),'RELEASE_PROOF_ROOT');
 const p=await readJson(store.proof,path.join(loc.proofDirectory,'frozen-plan.json')) as BatchPlan;
 const b=await loadBoundBatchState(r.project,r.batchId);
 assert.ok(b&&b.lastCandidate&&b.phase==='COMPLETE'&&p.existingWorkspace,'RELEASE_COMPLETE_NATIVE_SOURCE_REQUIRED');
 const workspace=physicalAttachmentPath(p.existingWorkspace.workspacePath,'directory');
 assert.equal(path.resolve(b.lastCandidate.workspaceId),path.resolve(workspace),'RELEASE_WORKSPACE_BINDING');
 assert.equal(git(workspace,'rev-parse','--show-toplevel').replaceAll('/','\\').toLowerCase(),workspace.replaceAll('/','\\').toLowerCase(),'RELEASE_WORKSPACE_ROOT');
 const active=await inspectAttachedBatchProject(r.project,p.approvedBranch);
 const ptr=await readJson(path.join(store.root,'authority'),path.join(store.root,'authority','CURRENT-CONTROLLER.json'));
 const runtime=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
 assert.equal(git(runtime,'rev-parse','HEAD'),ptr.controllerSha,'RELEASE_INACTIVE_CONTROLLER');
 assert.equal(git(runtime,'status','--porcelain'),'','RELEASE_CONTROLLER_DIRTY');
 assert.equal(git(runtime,'ls-remote','https://github.com/chriskulbaba2025/gacm-controller.git','refs/heads/main').split(/\s+/)[0],ptr.controllerSha,'RELEASE_CONTROLLER_DRIFT');
 assert.equal(active.governanceCommit,ptr.governanceCommit,'RELEASE_GOVERNANCE_DRIFT');
 assert.equal(active.governanceDigest,ptr.governanceDigest,'RELEASE_GOVERNANCE_DRIFT');
 // Completed prior work is historical evidence, not a current dispatch grant.
 // Bind its original approval and independently verified native receipts without rewriting them.
 const ar=p.approval.authorityRecord;
 assert.match(ar,/^[A-Za-z0-9._-]{3,120}$/);
 const original=await readJson(store.approvals,path.join(store.approvals,ar+'.json'));
 const {signature,...body}=original;
 assert.ok(original.schema==='GACM_SIGNED_BATCH_APPROVAL_V1'&&original.status==='APPROVED'&&original.batchId===p.batchId&&
  original.authorityId===ar&&original.approverId===p.approval.approverId&&original.frozenDigest===frozenDigest(p)&&
  typeof signature==='string'&&approvalCoversBatchWindow(p.maxDurationSeconds,original.expiresAt,b.startedAt)&&
  verify(null,Buffer.from(canonical(body)),createPublicKey((await protectedFile(path.join(store.root,'keys'),store.key)).toString()),Buffer.from(signature,'base64')),'RELEASE_ORIGINAL_APPROVAL_INVALID');
 const tree=await bindReleaseCommit(workspace,p.startSha,r.candidateSha,b.lastCandidate.changeDigest);
 const acceptance=await nativeAcceptance(store.root,loc.proofDirectory,p,b);
 const owner=/^https:\/\/github\.com\/([a-zA-Z0-9_.-]+)\//.exec(enrolled.record.repository)?.[1];
 assert.ok(owner,'RELEASE_GITHUB_REMOTE_REQUIRED');
 const s:Scope={project:r.project,repository:enrolled.record.repository,run_id:r.batchId,candidate_sha:r.candidateSha,
  candidate_artifact_identity:b.lastCandidate.changeDigest,current_authoritative_sha:p.startSha,
  rollback_target_sha:p.startSha,rollback_artifact:sha(git(workspace,'rev-parse',p.startSha+'^{tree}')),
  governance_commit:active.governanceCommit,governance_digest:active.governanceDigest,controller_sha:ptr.controllerSha,
  operational_context_id:tree,attachment_digest:enrolled.digest,acceptance_digest:acceptance,provider_id:'github',
  account_identity:owner,endpoint_identity:r.targetRef,environment:'production',action:r.action,release_id:r.releaseId};
 checkCompletedSource(s,p,b);
 const adapter=githubAdapter(workspace);
 const live=adapter.observe(s);
 if(r.action==='publish'){
  s.current_authoritative_sha=live;s.rollback_target_sha=live;
  s.rollback_artifact=sha(git(workspace,'rev-parse',live+'^{tree}'));
  git(workspace,'merge-base','--is-ancestor',live,r.candidateSha);
  assert.notEqual(live,r.candidateSha,'RELEASE_ALREADY_CURRENT');
 }else{
  const parent=idPath(store.proof,r.priorReleaseId!);
  const claim=await readJson(store.proof,parent+'.claim.json'),resolution=await readJson(store.proof,parent+'.resolution.json');
  assert.ok(sameTarget(s,claim.scope)&&claim.scope.action==='publish'&&claim.scope.project===s.project&&claim.scope.run_id===s.run_id&&claim.scope.candidate_sha===s.candidate_sha&&resolution.status==='PASS'&&resolution.claimDigest===sha(canonical(claim))&&resolution.observedSha===r.candidateSha&&live===r.candidateSha,'RELEASE_ROLLBACK_PARENT_DRIFT');
  s.current_authoritative_sha=live;s.rollback_target_sha=claim.scope.rollback_target_sha;
  s.rollback_artifact=sha(git(workspace,'rev-parse',s.rollback_target_sha+'^{tree}'));
  assert.equal(s.rollback_artifact,claim.scope.rollback_artifact,'RELEASE_ROLLBACK_ARTIFACT_DRIFT');
 }
 const root=enrolled.record.repositoryRoot;
 if(capture){
  assert.ok(r.action==='publish'&&!r.hosted,'HOSTED_CAPTURE_REQUIRES_NEW_PUBLISH');
  await pendingTarget(store.proof,s);
  assert.equal(await exists(idPath(store.proof,r.releaseId)+'.claim.json'),false,'RELEASE_ID_ALREADY_USED');
  const {issueHosted}=await import('./hosted-issuer.js');
  r.hosted=await issueHosted(store.proof,r.project,s.endpoint_identity.slice('refs/heads/'.length),s.candidate_sha,s.operational_context_id,s.release_id);
 }
 if(!r.hosted)assert.ok(!await requiresHosting(root,store.proof,s.repository),'HOSTED_DECISION_REQUIRED');
 const hosted=r.hosted?await bindHosting(store.proof,s,r.hosted):undefined;
 if(hosted)s.hostedDigest=digest(hosted);
 const decisionDigest=sha(canonical({...(hosted?{hosted}:{}),schema:'GACM_NATIVE_RELEASE_DECISION_V1',request:r,scope:s,frozenPlan:b.frozenDigest,
   historicalGovernance:{commit:p.governanceCommit,digest:p.governanceDigest}}));
 return {store,adapter,scope:s,decisionDigest,hosted};
}
export async function qualifyHosting(request:Request){
 const r={...request};
 const x=await source(r,true);
 assert.ok(x.hosted&&r.hosted);
 return {request:r,decisionDigest:x.decisionDigest,executionAuthorized:false};
}
export async function reviewRelease(r:Request){
 const x=await source(r);
 await pendingTarget(x.store.proof,x.scope);
 const target=idPath(x.store.proof,r.releaseId);
 assert.equal(await exists(target+'.claim.json'),false,'RELEASE_ID_ALREADY_USED');
 return {status:'READY_FOR_OWNER',scope:x.scope,decisionDigest:x.decisionDigest,...(x.hosted?{hosted:x.hosted}:{}),executionAuthorized:false};
}
 /** Native interactive owner confirmation. No noninteractive approval path. */
export async function signReviewedRelease(r:Request,expected:string,expiry:string){
 assert.ok(process.stdin.isTTY&&process.stdout.isTTY,'RELEASE_OWNER_INTERACTIVE_TERMINAL_REQUIRED');
 const decision=await reviewRelease(r);
 assert.equal(decision.decisionDigest,expected,'RELEASE_DECISION_DRIFT');
 console.log(JSON.stringify(decision,null,2));
 const rl=createInterface({input:process.stdin,output:process.stdout});
 let answer:string;
 try{
  if(decision.hosted){
   const text='ONE BUILD ACCEPT METERED RISK AND OWNER ROUTE ONLY '+decision.hosted.prior.deploymentId+' '+expected;
   assert.equal((await rl.question('Verify both independent provider records, credit and rollback eligibility. Type '+text+': ')).trim(),text,'HOSTED_OWNER_REQUIRED');
  }
  answer=await rl.question('Authorize exactly this production branch action. Type AUTHORIZE '+expected+': ')
 }
 finally{rl.close()}
 assert.equal(answer.trim(),'AUTHORIZE '+expected,'RELEASE_OWNER_CONFIRMATION_REQUIRED');
 const x=await source(r),proof=x.store.proof;
 const unlock=await acquireExecutionLock(proof,'release-sign-'+sha(r.releaseId).slice(0,32));
 try{
  const fresh=await reviewRelease(r);
  assert.equal(fresh.decisionDigest,expected,'RELEASE_DECISION_DRIFT');
  const now=new Date();
  if(fresh.hosted)assert.ok(Date.parse(expiry)<=Date.parse(fresh.hosted.qualification.validUntil),'HOSTED_EXPIRY_OUTSIDE_PROOF');
  assert.ok(new Date(expiry).toISOString()===expiry&&Date.parse(expiry)>now.getTime(),'RELEASE_EXPIRY');
  const body={schema:'GACM_OWNER_PRODUCTION_ACTION_V1' as const,scope:fresh.scope,decisionDigest:fresh.decisionDigest,issuedAt:now.toISOString(),expiresAt:expiry};
  const privateFile=path.join(x.store.root,'keys','owner-private.pem');
  const privateKey=await protectedFile(path.join(x.store.root,'keys'),privateFile);
  const pub=(await protectedFile(path.join(x.store.root,'keys'),x.store.key)).toString();
  assert.equal(createPublicKey(privateKey).export({type:'spki',format:'pem'}).toString(),createPublicKey(pub).export({type:'spki',format:'pem'}).toString(),'RELEASE_SIGNER_KEY_DRIFT');
  const approval={...body,signature:sign(null,Buffer.from(canonical(body)),privateKey).toString('base64')};
  await once(path.join(x.store.approvals,'production-'+sha(r.releaseId)+'.json'),approval);
  return {status:'SIGNED_NOT_DISPATCHED',releaseId:r.releaseId,decisionDigest:expected};
 }finally{await unlock()}
}
export async function executeRelease(r:Request){
 const store=attachedBatchStorage(),proof=store.proof;
 validateReleaseRequest(r);
 // acquireExecutionLock admits exactly one writer for the entire proof root.
 // Keep it from pendingTarget through durable claim and conditional dispatch.
 const unlock=await acquireExecutionLock(proof,'release-execute-production');
 try{
  const x=await source(r),target=idPath(proof,r.releaseId);
  await pendingTarget(proof,x.scope);
  assert.equal(await exists(target+'.claim.json'),false,'RELEASE_ID_ALREADY_USED');
  const grant=await readJson(store.approvals,path.join(store.approvals,'production-'+sha(r.releaseId)+'.json'));
  const revoked=await exists(path.join(store.approvals,'production-'+sha(r.releaseId)+'.revoked.json'));
  checkReleaseGrant(grant,{scope:x.scope,decisionDigest:x.decisionDigest,reviewStatus:'READY_FOR_OWNER',effectsReconciled:true,verifiedCandidateTree:true,rollbackVerified:true,revoked},(await protectedFile(path.join(store.root,'keys'),store.key)).toString(),Date.now());
  // Last protected read after signature and outstanding-effect checks. The existing
  // adapter still compares the ref immediately before its one conditional push.
  if(r.hosted){
   const live=await bindHosting(proof,x.scope,r.hosted);
   assert.equal(digest(live),x.scope.hostedDigest,'HOSTED_FINAL_DRIFT');
   assert.ok(Date.now()<Date.parse(grant.expiresAt)&&!await exists(path.join(store.approvals,'production-'+sha(r.releaseId)+'.revoked.json')),'HOSTED_GRANT_NO_LONGER_CURRENT');
  }else assert.ok(!await requiresHosting(readProjectAttachment(r.project).record.repositoryRoot,proof,x.scope.repository),'HOSTED_DECISION_REQUIRED');
  await reserveRelease(proof,x.scope,x.decisionDigest,x.hosted);
  // If interrupted, the claim remains. No resend, even with a new release ID for this target.
  const effect=x.adapter.performOnce(x.scope);
  await once(target+'.effect.json',{...effect,decisionDigest:x.decisionDigest,state:'INDEPENDENT_READBACK_REQUIRED'});
  return {...effect,status:'INDEPENDENT_READBACK_REQUIRED'};
 }finally{await unlock()}
}
/** Separate read-only provider check plus durable reconciliation, never sends an action. */
export async function reconcileRelease(project:string,id:string){
 assert.ok(safe.test(project)&&safe.test(id),'RELEASE_RECONCILE_ID');
 const store=attachedBatchStorage(),proof=store.proof,base=idPath(proof,id);
 const unlock=await acquireExecutionLock(proof,'release-reconcile-'+sha(id).slice(0,32));
 try{
  const claim=await readJson(proof,base+'.claim.json'),s=claim.scope as Scope;
  assert.equal(s.project,project,'RELEASE_RECONCILE_PROJECT');
  assert.equal(s.release_id,id,'RELEASE_RECONCILE_SCOPE');
  const enrolled=readProjectAttachment(project);
  assert.equal(enrolled.digest,s.attachment_digest,'RELEASE_RECONCILE_ATTACHMENT_DRIFT');
  const grant=await readJson(store.approvals,path.join(store.approvals,'production-'+sha(id)+'.json'));
  // Verify historical signature at its issuance time for readback only; not new authority.
  checkReleaseGrant(grant,{scope:s,decisionDigest:claim.decisionDigest,reviewStatus:'READY_FOR_OWNER',effectsReconciled:true,verifiedCandidateTree:true,rollbackVerified:true,revoked:false},(await protectedFile(path.join(store.root,'keys'),store.key)).toString(),Date.parse(grant.issuedAt));
  const actual=githubAdapter(enrolled.record.repositoryRoot).observe(s);
  const expected=s.action==='rollback'?s.rollback_target_sha:s.candidate_sha;
  if(actual!==expected)return {status:'HOLD',reason:'UNKNOWN_EFFECT_PRESERVED',observedSha:actual};
  assert.equal(!!s.hostedDigest,!!claim.hosted,'HOSTED_CLAIM_SHAPE');
  let settlement;
  if(s.hostedDigest){
   assert.ok(claim.hosted&&digest(claim.hosted)===s.hostedDigest,'HOSTED_CLAIM_DRIFT');
   settlement=await settleHosting(proof,s,claim.hosted);
  }
  const receipt={...(settlement?{hosted:settlement}:{}),status:'PASS',releaseId:id,claimDigest:sha(canonical(claim)),observedSha:actual,observedAt:new Date().toISOString(),productionDeploymentAccepted:false};
  if(await exists(base+'.resolution.json')){
   const old=await readJson(proof,base+'.resolution.json');
   assert.equal(old.claimDigest,receipt.claimDigest,'RELEASE_RESOLUTION_DRIFT');
   assert.equal(old.observedSha,receipt.observedSha,'RELEASE_RESOLUTION_DRIFT');
   return old;
  }
  await once(base+'.resolution.json',receipt);return receipt;
 }finally{await unlock()}
}
