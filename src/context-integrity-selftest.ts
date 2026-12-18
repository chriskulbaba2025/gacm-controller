import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {assertContextBinding,validateContextSources,safeContextPath,contextFailureSummary} from './context-integrity.js';
import {verifierInputs,builderModifiedVerifierInputs,assertDeclaredNpmInputs} from './verifier-integrity.js';
import type {BatchPlan,BatchState} from './batch-coordinator.js';

test('signed context binds project and immutable source blobs before dispatch',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'charter-context-'));
 const git=(...args:string[])=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 try{
  git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
  for(const f of ['memory','contract','implementation'])await writeFile(path.join(root,f),f);
  git('add','.');git('commit','-qm','fixture');const sourceSha=git('rev-parse','HEAD');
  const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
  const binding='a'.repeat(64);
  const p={project:'prysm',repository:'https://github.com/example/prysm',approvedBranch:'main',startSha:sourceSha,
   existingWorkspace:{bindingSha256:binding},tranches:[{id:'first'},{id:'second'}],
   contextBinding:{schema:'GACM_CONTEXT_BINDING_V1',project:'prysm',repository:'https://github.com/example/prysm',
    branch:'main',sourceSha,workspaceBindingSha256:binding,acceptedTrancheIds:['first'],reuseDecision:'Retain first',
    sources:[{kind:'MEMORY',path:'memory',sha256:sha('memory')},{kind:'CONTRACT',path:'contract',sha256:sha('contract')},
     {kind:'IMPLEMENTATION',path:'implementation',sha256:sha('implementation')}]}} as unknown as BatchPlan;
  const state={accepted:[{trancheId:'first'}],trancheIndex:1} as BatchState;
  await validateContextSources(p,state,root);
  assert.throws(()=>assertContextBinding({...p,project:'gensen'},state),/CONTEXT_IDENTITY/);
  assert.throws(()=>assertContextBinding(p,{...state,trancheIndex:0}),/CHECKPOINT/);
  p.contextBinding!.sources[0].sha256='0'.repeat(64);
  await assert.rejects(validateContextSources(p,state,root),/SOURCE_DRIFT/);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('declared indirect verifier inputs participate in frozen controls',()=>{
 const check={id:'test',executable:'npm',args:['test'],inputFiles:['tests/check.sh','tests/example.ts']};
 assert.deepEqual(verifierInputs(check),['package.json','tests/check.sh','tests/example.ts']);
 assert.deepEqual(builderModifiedVerifierInputs(check,['tests/check.sh']),['tests/check.sh']);
});
test('context paths and diagnostic data cannot escape or disclose credentials',()=>{
 for(const p of ['../x','a/../b','C:/x','a\\b','.git/config','/x'])assert.equal(safeContextPath(p),false);
 assert.equal(safeContextPath('docs/state.md'),true);
 assert.ok((contextFailureSummary('Authorization: Bearer abcdef1234567890')??'').length<2001);
});

test('reviewed npm verifier manifests cover static script entry points',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'charter-npm-input-'));
 try{
  await writeFile(path.join(root,'package.json'),JSON.stringify({scripts:{test:'node --test tests/check.mjs'}}));
  const check={id:'test',executable:'npm',args:['test'],inputFiles:['tests/check.mjs']};
  await assertDeclaredNpmInputs(root,check);
  await assert.rejects(assertDeclaredNpmInputs(root,{...check,inputFiles:['tests/other.mjs']}),/NOT_DECLARED/);
  await writeFile(path.join(root,'package.json'),JSON.stringify({scripts:{test:'node --test tests/check.mjs',pretest:'node other.mjs'}}));
  await assert.rejects(assertDeclaredNpmInputs(root,check),/LIFECYCLE_REQUIRES_REVIEW/);
  await writeFile(path.join(root,'package.json'),JSON.stringify({scripts:{test:'node --test tests/check.mjs && echo done'}}));
  await assert.rejects(assertDeclaredNpmInputs(root,check),/REQUIRES_REVIEW/);
 }finally{await rm(root,{recursive:true,force:true});}
});
