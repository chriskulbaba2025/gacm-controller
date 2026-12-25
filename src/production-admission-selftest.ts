import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync,sign} from 'node:crypto';
import {checkReleaseGrant,checkCompletedSource,reserveRelease,type Scope} from './production-admission.js';
import {canonical,frozenDigest,type BatchPlan,type BatchState} from './batch-coordinator.js';

const now=Date.parse('2026-12-24T14:00:00.000Z');
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const pub=publicKey.export({format:'pem',type:'spki'}).toString();
const sha='a'.repeat(40),digest='b'.repeat(64);
function fixture(project:string){
 const scope:Scope={project,repository:'https://github.com/example/'+project,run_id:'BATCH-'+project,candidate_sha:sha,
 candidate_artifact_identity:digest,current_authoritative_sha:'b'.repeat(40),rollback_target_sha:'c'.repeat(40),
 governance_commit:sha,governance_digest:digest,controller_sha:sha,operational_context_id:project,
 attachment_digest:digest,acceptance_digest:digest,provider_id:'example',account_identity:project,
 endpoint_identity:'https://'+project+'.invalid',environment:'production',action:'deploy',
 release_id:'release-'+project,rollback_artifact:digest};
 const body={schema:'GACM_OWNER_PRODUCTION_ACTION_V1' as const,scope,decisionDigest:digest,
  issuedAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+60000).toISOString()};
 const signed={...body,signature:sign(null,Buffer.from(canonical(body)),privateKey).toString('base64')};
 const live={scope:structuredClone(scope),decisionDigest:digest,reviewStatus:'READY_FOR_OWNER' as const,
  effectsReconciled:true,verifiedCandidateTree:true,rollbackVerified:true,revoked:false};
 return {scope,signed,live};
}
test('independent applications and exact signed release scope',()=>{
 const a=fixture('first'),b=fixture('second');
 for(const x of [a,b])checkReleaseGrant(x.signed,x.live,pub,now);
 assert.throws(()=>checkReleaseGrant(a.signed,b.live,pub,now),/IDENTITY_DRIFT/);
 for(const k of Object.keys(a.scope)){
  assert.throws(()=>checkReleaseGrant(a.signed,{...a.live,scope:{...a.scope,[k]:'changed'}},pub,now));
 }
 assert.throws(()=>checkReleaseGrant({...a.signed,scope:b.scope},b.live,pub,now),/OWNER_SIGNATURE/);
 assert.throws(()=>checkReleaseGrant({...a.signed,schema:'GACM_SIGNED_BATCH_APPROVAL_V1' as any},a.live,pub,now));
 assert.throws(()=>checkReleaseGrant(a.signed,a.live,pub,now+60000),/EXPIRED/);
 for(const patch of [{revoked:true},{effectsReconciled:false},{verifiedCandidateTree:false},{rollbackVerified:false},{decisionDigest:'c'.repeat(64)}])
  assert.throws(()=>checkReleaseGrant(a.signed,{...a.live,...patch},pub,now));
});
test('release source requires complete, bound, local-only batch',()=>{
 const {scope:s}=fixture('first');
 const p={project:s.project,repository:s.repository,batchId:s.run_id,projectAttachmentDigest:digest,
 governanceCommit:sha,governanceDigest:digest,permitsProductionMutation:false,permitsPushMergeDeployPublish:false,tranches:[{}]} as BatchPlan;
 const b={batchId:p.batchId,phase:'COMPLETE',inFlight:null,accepted:[{changeDigest:digest,evidenceRefs:['verifier']}],
  lastCandidate:{changeDigest:digest},frozenDigest:frozenDigest(p)} as BatchState;
 checkCompletedSource(s,p,b);
 for(const patch of [{phase:'HOLD'},{inFlight:{}},{accepted:[]},{lastCandidate:null},{frozenDigest:'x'}])
  assert.throws(()=>checkCompletedSource(s,p,{...b,...patch} as BatchState));
 assert.throws(()=>checkCompletedSource({...s,project:'other'},p,b));
});
test('reservation survives interrupted work and competing consumers',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'charter-reservation-'));
 try{
  const s=fixture('first').scope;
  const results=await Promise.allSettled([reserveRelease(dir,s,digest),reserveRelease(dir,s,digest)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  await assert.rejects(reserveRelease(dir,s,digest),/EEXIST/);
  assert.equal((await readdir(dir)).length,1);
 }finally{await rm(dir,{recursive:true,force:true})}
});
