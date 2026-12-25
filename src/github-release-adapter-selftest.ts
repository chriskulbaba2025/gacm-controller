import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {githubAdapter} from './github-release-adapter.js';
import {bindReleaseCommit} from './release-evidence.js';
import {snapshot} from './batch-live.js';
import {validateReleaseRequest} from './release-native.js';
import type {Scope} from './production-admission.js';

test('actual Git artifact, exact ref publication, independent readback, cross-application denial and rollback',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'charter-release-'));
 const git=(root:string,...args:string[])=>execFileSync('git',['-C',root,'-c','core.autocrlf=false','-c','user.name=Test','-c','user.email=fixture@invalid','-c','commit.gpgsign=false',...args],{stdio:['ignore','pipe','pipe']}).toString().trim();
 try{
  const remote=path.join(dir,'upstream.git'),work=path.join(dir,'work');
  git(dir,'init','--bare',remote);git(dir,'clone',remote,work);
  git(work,'checkout','-b','main');
  await writeFile(path.join(work,'entry.txt'),'base\n');
  git(work,'add','entry.txt');git(work,'commit','-m','base');git(work,'push','origin','main');
  const base=git(work,'rev-parse','HEAD');
  await writeFile(path.join(work,'entry.txt'),'candidate\n');
  const snap=await snapshot(work,base);
  git(work,'add','entry.txt');
  const tree=git(work,'write-tree'),next=git(work,'commit-tree',tree,'-p',base,'-m','accepted release');
  assert.equal(await bindReleaseCommit(work,base,next,snap.digest),tree);
  await assert.rejects(bindReleaseCommit(work,base,base,snap.digest),/RELEASE_CHANGED_PATHS_DRIFT/);
  const repo='https://github.com/example/first.git',other='https://github.com/example/second.git';
  // Translate only the fixture's known URL to the bare local Git repository. All Git operations are real.
  const adapter=githubAdapter(work,(...args)=>{
   if(args.join(' ')==='remote get-url origin')return repo;
   return git(work,...args.map(a=>a===repo?remote:a));
  });
  const s={repository:repo,provider_id:'github',account_identity:'example',endpoint_identity:'refs/heads/main',
   candidate_sha:next,current_authoritative_sha:base,rollback_target_sha:base,action:'publish',
   candidate_artifact_identity:snap.digest,rollback_artifact:'b'.repeat(64)} as Scope;
  assert.equal(adapter.observe(s),base);
  assert.throws(()=>adapter.performOnce({...s,repository:other}),/REMOTE_DRIFT/);
  assert.throws(()=>adapter.performOnce({...s,current_authoritative_sha:next}),/TARGET_DRIFT/);
  const effect=adapter.performOnce(s);assert.equal(effect.observedSha,next);
  assert.equal(adapter.observe(s),next);
  assert.throws(()=>adapter.performOnce(s),/TARGET_DRIFT/);
  const rolled=adapter.performOnce({...s,action:'rollback',current_authoritative_sha:next});
  assert.equal(rolled.observedSha,base);assert.equal(adapter.observe(s),base);
  await writeFile(path.join(work,'entry.txt'),'changed after acceptance\n');
  await assert.rejects(bindReleaseCommit(work,base,next,snap.digest),/WORKSPACE_DRIFT/);
 }finally{await rm(dir,{recursive:true,force:true})}
});
test('release request only accepts exact typed identities and no commands',()=>{
 const r={project:'first',batchId:'batch-first',releaseId:'release-first',candidateSha:'a'.repeat(40),targetRef:'refs/heads/main',action:'publish' as const};
 validateReleaseRequest(r);
 for(const patch of [{project:undefined},{action:'deploy'},{targetRef:'--force'},{candidateSha:'HEAD'},{command:'git push'},{action:'rollback'}]){
  assert.throws(()=>validateReleaseRequest({...r,...patch} as any));
 }
 validateReleaseRequest({...r,action:'rollback',priorReleaseId:'release-previous'});
});
