/** Shared GitHub release adapter. No arbitrary remote, ref, shell or command is supplied
 * by the model. Exact branch publication does not by itself prove hosted deployment. */
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import type {Scope} from './production-admission.js';

type Git=(...args:string[])=>string;
export function githubAdapter(workspace:string,git:Git=(...args)=>execFileSync('git',['--no-replace-objects','-C',workspace,...args],{
 encoding:'utf8',timeout:60000,maxBuffer:1024*1024,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}}).trim()){
 const target=(s:Scope)=>{
  const m=/^https:\/\/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?$/.exec(s.repository);
  assert.ok(m&&s.provider_id==='github'&&s.account_identity.toLowerCase()===m[1].toLowerCase(),'RELEASE_GITHUB_REPOSITORY_DENIED');
  assert.match(s.endpoint_identity,/^refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/);
  git('check-ref-format',s.endpoint_identity);
  assert.ok(['publish','rollback'].includes(s.action),'RELEASE_GITHUB_ACTION_DENIED');
  const remote=git('remote','get-url','origin');
  assert.equal(remote.replace(/\.git$/i,'').toLowerCase(),s.repository.replace(/\.git$/i,'').toLowerCase(),'RELEASE_GITHUB_REMOTE_DRIFT');
  return s.endpoint_identity;
 };
 const observe=(s:Scope)=>{
  const ref=target(s);
  const [sha,seen,...extra]=git('ls-remote',s.repository,ref).split(/\s+/);
  assert.equal(seen,ref,'RELEASE_GITHUB_TARGET_MISSING');
  assert.equal(extra.length,0,'RELEASE_GITHUB_TARGET_AMBIGUOUS');
  assert.match(sha,/^[a-f0-9]{40}$/);
  return sha;
 };
 return {
  observe,
  performOnce(s:Scope){
   const ref=target(s), prior=observe(s);
   assert.equal(prior,s.current_authoritative_sha,'RELEASE_GITHUB_TARGET_DRIFT');
   const next=s.action==='rollback'?s.rollback_target_sha:s.candidate_sha;
   if(s.action==='publish')git('merge-base','--is-ancestor',prior,next);
   assert.equal(git('rev-parse',next+'^{commit}'),next,'RELEASE_GITHUB_COMMIT_UNAVAILABLE');
   // A fresh expected-ref lease protects every operation from a race, including rollback.
   // Publication remains fast-forward only by the check above.
   git('push','--porcelain','--force-with-lease='+ref+':'+prior,s.repository,next+':'+ref);
   const actual=observe(s);
   assert.equal(actual,next,'RELEASE_GITHUB_EFFECT_UNRESOLVED');
   return {effectId:'github-'+createHash('sha256').update(s.repository+'\0'+ref+'\0'+actual).digest('hex'),
    observedSha:actual,observedArtifact:s.action==='rollback'?s.rollback_artifact:s.candidate_artifact_identity};
  }
 };
}
