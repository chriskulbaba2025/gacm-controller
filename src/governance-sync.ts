/** Shared protected governance-only synchronization. Controller/source changes
 * still require the coordinated maintenance release and its independent qualification. */
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFile,writeFile,mkdir,rename,lstat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {attachedBatchStorage,physicalAttachmentPath} from './project-authority-registry.js';
import {acquireExecutionLock} from './execution-lock.js';
import {readCanonicalAuthority} from './batch-live.js';

const sha=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
const REMOTE='https://github.com/chriskulbaba2025/gacm-trial.git';
const names=['CURRENT_STATE.md','docs/GACM_MVP_AUTHORITY_MANIFEST_V1.md','docs/GACM_CROSS_PROJECT_CURRENTNESS_RECONCILIATION_2026-10-31.md','docs/GACM_EXECUTABLE_LAUNCH_ADMISSION_V1.md','CHARTER.md','README.md'];
const git=(cwd:string,...args:string[])=>execFileSync('git',['--no-replace-objects','-C',cwd,...args],{encoding:'utf8',timeout:60000,maxBuffer:4*1024*1024}).trim();
export function compatibleGovernanceOnly(paths:string[]){
 return paths.length>0&&paths.every(n=>n==='CHARTER.md'||/^tranches\/MA-[0-9]+[A-Z]?\.json$/.test(n));
}
/** Validate exact source sections. Compare content, not just declared blob IDs. */
export function checkSnapshot(text:string,commit:string,read:(name:string)=>{blob:string;body:string}){
 assert.ok(text.includes('Repository: chriskulbaba2025/gacm-trial\n')&&text.includes('Commit: '+commit+'\n'),'SYNC_SNAPSHOT_IDENTITY');
 const sections=[...text.matchAll(/^## ([^\r\n]+\.md)\r?\nGit blob: ([a-f0-9]{40})\r?\nSource: ([^\r\n]+)\r?\n\r?\n/gm)];
 assert.deepEqual(sections.map(x=>x[1]),names,'SYNC_SNAPSHOT_SCOPE');
 sections.forEach((m,i)=>{
  const expected=read(m[1]),start=m.index!+m[0].length,end=sections[i+1]?.index??text.length;
  assert.equal(m[2],expected.blob,'SYNC_BLOB_DRIFT');assert.equal(m[3],REMOTE.replace(/\.git$/,'')+'/blob/'+commit+'/'+m[1],'SYNC_SOURCE_LINK_DRIFT');
  const actual=text.slice(start,end),body=expected.body.trimEnd();
  assert.ok(actual.startsWith(body),'SYNC_BODY_DRIFT');
  assert.ok((i===sections.length-1?['']:m[1]==='CHARTER.md'?['---','---\n\n---']:['---']).includes(actual.slice(body.length).trim()),'SYNC_BODY_SUFFIX');
 });
}
export async function syncGovernance(repo:string,approved:string,staged:string,apply=false){
 assert.match(approved,/^[a-f0-9]{40}$/);
 const store=attachedBatchStorage(),runtime=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
 repo=physicalAttachmentPath(repo,'directory');staged=physicalAttachmentPath(staged,'file');
 const ap=path.join(store.root,'authority','CURRENT-CONTROLLER.json'),canonical=store.authority;
 const safeRead=async(file:string)=>{physicalAttachmentPath(file,'file');assert.equal((await lstat(file)).nlink,1);return readFile(file)};
 const priorPtr=await safeRead(ap),prior=await safeRead(canonical),next=await safeRead(staged),p=JSON.parse(priorPtr.toString());
 assert.equal(sha(prior),p.governanceDigest,'SYNC_INSTALLED_DIGEST_DRIFT');
 const priorAuthority=await readCanonicalAuthority(canonical);
 assert.equal(priorAuthority.commit,p.governanceCommit,'SYNC_PIN_DRIFT');
 const nextAuthority=await readCanonicalAuthority(staged);
 assert.equal(nextAuthority.commit,approved,'SYNC_CANDIDATE_DRIFT');
 assert.notEqual(p.governanceCommit,approved,'SYNC_ALREADY_CURRENT');
 const verify=()=>{
  assert.equal(git(runtime,'rev-parse','HEAD'),p.controllerSha,'SYNC_CONTROLLER_NOT_ACTIVE');
  assert.equal(git(runtime,'status','--porcelain'),'','SYNC_CONTROLLER_DIRTY');
  assert.equal(git(runtime,'ls-remote','https://github.com/chriskulbaba2025/gacm-controller.git','refs/heads/main').split(/\s+/)[0],p.controllerSha,'SYNC_CONTROLLER_DRIFT');
  assert.equal(git(repo,'rev-parse','HEAD'),approved,'SYNC_REPOSITORY_HEAD');
  assert.equal(git(repo,'status','--porcelain'),'','SYNC_REPOSITORY_DIRTY');
  assert.equal(git(repo,'remote','get-url','origin'),REMOTE,'SYNC_REMOTE_DRIFT');
  assert.equal(git(repo,'ls-remote',REMOTE,'refs/heads/main').split(/\s+/)[0],approved,'SYNC_PUBLISHED_DRIFT');
  git(repo,'merge-base','--is-ancestor',p.governanceCommit,approved);
  const changed=git(repo,'diff','--name-only',p.governanceCommit,approved).split(/\r?\n/);
  assert.ok(compatibleGovernanceOnly(changed),'SYNC_COORDINATED_RELEASE_REQUIRED');
  const read=(commit:string,name:string)=>({blob:git(repo,'rev-parse',commit+':'+name),body:execFileSync('git',['--no-replace-objects','-C',repo,'show',commit+':'+name],{encoding:'utf8',timeout:60000})});
  checkSnapshot(prior.toString(),p.governanceCommit,name=>read(p.governanceCommit,name));
  checkSnapshot(next.toString(),approved,name=>read(approved,name));
  return changed;
 };
 const changed=verify();
 const runs=JSON.parse(execFileSync('gh',['run','list','-R','chriskulbaba2025/gacm-trial','--branch','main','--commit',approved,'--workflow','GACM Governance Regression','--json','headSha,status,conclusion,url','--limit','4'],{encoding:'utf8',timeout:60000}));
 const ci=runs.find((r:any)=>r.headSha===approved&&r.status==='completed'&&r.conclusion==='success');
 assert.ok(ci,'SYNC_HOSTED_QUALIFICATION_REQUIRED');
 const result={from:p.governanceCommit,to:approved,digest:sha(next),changed,hosted:ci.url,executionAuthorized:false};
 if(!apply)return {status:'READY_FOR_MAINTENANCE',...result};
 const unlock=await acquireExecutionLock(store.proof,'governance-sync-'+approved.slice(0,20));
 try{
  verify();assert.ok((await safeRead(ap)).equals(priorPtr)&&(await safeRead(canonical)).equals(prior),'SYNC_AUTHORITY_CHANGED');
  assert.ok((await safeRead(staged)).equals(next),'SYNC_STAGED_DRIFT');
  const backup=path.join(store.root,'rollback-governance-'+approved.slice(0,12)+'-'+randomUUID());
  await mkdir(backup);
  await writeFile(path.join(backup,'CURRENT-CONTROLLER.json'),priorPtr,{flag:'wx'});
  await writeFile(path.join(backup,'CANONICAL-AUTHORITY.md'),prior,{flag:'wx'});
  assert.ok((await readFile(path.join(backup,'CURRENT-CONTROLLER.json'))).equals(priorPtr)&&(await readFile(path.join(backup,'CANONICAL-AUTHORITY.md'))).equals(prior),'SYNC_BACKUP_DRIFT');
  const pointer=Buffer.from(JSON.stringify({...p,governanceCommit:approved,governanceDigest:sha(next),observedAt:new Date().toISOString()})+'\n');
  const replace=async(file:string,bytes:Buffer)=>{const temp=file+'.'+randomUUID()+'.new';await writeFile(temp,bytes,{flag:'wx'});await rename(temp,file)};
  try{
   await replace(canonical,next);await replace(ap,pointer);
   const active=await readCanonicalAuthority(canonical);
   assert.equal(active.commit,approved);assert.equal(active.digest,sha(next));assert.ok((await safeRead(ap)).equals(pointer));
   const receipt={status:'PASS',...result,backup,observedAt:new Date().toISOString(),scope:'ALL_ATTACHED_PROJECTS',signedPlansMigrated:false};
   await writeFile(path.join(backup,'SYNCHRONIZATION-RECEIPT.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
   return receipt;
  }catch(err){await replace(canonical,prior);await replace(ap,priorPtr);assert.ok((await safeRead(canonical)).equals(prior)&&(await safeRead(ap)).equals(priorPtr),'SYNC_ROLLBACK_FAILED');throw err}
 }finally{await unlock()}
}
