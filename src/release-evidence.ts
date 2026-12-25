/** Bind a release artifact to native accepted workspace and independent receipt bytes.
 * No candidate/receipt is created or repaired here. This reader is fail closed. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFile,lstat} from 'node:fs/promises';
import path from 'node:path';
import {canonical,type BatchPlan,type BatchState} from './batch-coordinator.js';
import {snapshot,assertFrozenQualification} from './batch-live.js';
import {physicalAttachmentPath} from './project-authority-registry.js';

const sha=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const norm=(p:string)=>process.platform==='win32'?path.resolve(p).toLowerCase():path.resolve(p);
function inside(root:string,file:string){return norm(file).startsWith(norm(root)+path.sep)}
export async function protectedFile(root:string,file:string){
 assert.ok(path.isAbsolute(file)&&inside(root,file),'RELEASE_RECEIPT_OUTSIDE_PROTECTED_ROOT');
 physicalAttachmentPath(file,'file');
 assert.equal((await lstat(file)).nlink,1,'RELEASE_RECEIPT_ALIAS');
 return readFile(file);
}
const git=(root:string,...args:string[])=>execFileSync('git',['--no-replace-objects','-C',root,...args],{maxBuffer:64*1024*1024,timeout:60000});
export async function bindReleaseCommit(workspace:string,start:string,commit:string,expected:string){
 assert.match(commit,/^[a-f0-9]{40}$/);
 // Workspace stays on the accepted baseline; the release commit is materialized separately.
 const before=await snapshot(workspace,start);
 assert.equal(before.digest,expected,'RELEASE_ACCEPTED_WORKSPACE_DRIFT');
 git(workspace,'merge-base','--is-ancestor',start,commit);
 const names=git(workspace,'diff','--no-ext-diff','--no-renames','--name-only','-z',start,commit,'--').toString().split('\0').filter(Boolean).sort();
 assert.deepEqual(names,before.names,'RELEASE_CHANGED_PATHS_DRIFT');
 for(const name of names){
  const raw=git(workspace,'ls-tree','-z',commit,'--',name).toString();
  if(before.hashes[name]==='DELETED'){assert.equal(raw,'','RELEASE_DELETION_DRIFT');continue}
  const m=/^(100644|100755) blob ([a-f0-9]{40})\t([^\0]+)\0$/.exec(raw);
  assert.ok(m&&m[3]===name,'RELEASE_BLOB_IDENTITY_DRIFT');
  const f=path.resolve(workspace,name);
  const file=await readFile(f);
  assert.equal(sha(file),sha(git(workspace,'cat-file','blob',m[2])),'RELEASE_BLOB_CONTENT_DRIFT');
  const mode=(await lstat(f)).mode;
  if(process.platform!=='win32')assert.equal(m[1],(mode&0o111)?'100755':'100644','RELEASE_MODE_DRIFT');
  else {
   // Windows does not infer Git executable mode from NTFS. Compare the staged index.
   const index=git(workspace,'ls-files','--stage','-z','--',name).toString();
   const indexed=/^(100644|100755) [a-f0-9]{40} 0\t/.exec(index);
   assert.equal(m[1],indexed?.[1]??'100644','RELEASE_MODE_DRIFT');
  }
 }
 assert.equal((await snapshot(workspace,start)).digest,expected,'RELEASE_WORKSPACE_CHANGED_DURING_READ');
 return git(workspace,'rev-parse',commit+'^{tree}').toString().trim();
}

/** Require revalidation of every frozen check on the final candidate. Reject old
 * or non-native evidence; a release may qualify those checks through existing
 * independent verification, never through a new invented receipt. */
export async function nativeAcceptance(root:string,proof:string,p:BatchPlan,b:BatchState){
 const expected=b.lastCandidate?.changeDigest;
 assert.ok(expected&&b.phase==='COMPLETE'&&b.inFlight===null,'RELEASE_NATIVE_COMPLETION_REQUIRED');
 const refs=[...new Set(b.accepted.flatMap(x=>x.evidenceRefs))].sort();
 const records=[];
 for(const file of refs){
  const raw=await protectedFile(proof,file);
  const value=JSON.parse(raw.toString());
  records.push({file,sha256:sha(raw),value});
 }
 const checks=[];
 for(const tranche of p.tranches){
  const file=path.join(root,'contracts',tranche.id+'.json');
  const raw=await protectedFile(path.join(root,'contracts'),file);
  const contract=JSON.parse(raw.toString());
  assert.equal(sha(canonical(contract)),tranche.verificationContractDigest,'RELEASE_FROZEN_CONTRACT_DRIFT');
  assert.ok(contract.schema==='GACM_BATCH_VERIFIER_V1'&&Array.isArray(contract.checks)&&contract.checks.length>0,'RELEASE_CONTRACT_INVALID');
  for(const check of contract.checks){
   let hit;
   for(const r of records){
    try{assertFrozenQualification(r.value,tranche.id,check,p.startSha,expected);hit=r;break}catch{/* other receipt */}
   }
   assert.ok(hit,'RELEASE_FINAL_CANDIDATE_CHECK_MISSING:'+tranche.id+':'+check.id);
   checks.push({tranche:tranche.id,check:check.id,contract:tranche.verificationContractDigest,receipt:hit.sha256});
  }
 }
 return sha(canonical({plan:b.frozenDigest,candidate:expected,checks}));
}
