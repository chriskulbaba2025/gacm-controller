import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,writeFile,rm,readdir,realpath,symlink} from 'node:fs/promises';
import path from 'node:path';import os from 'node:os';
import {spawn} from 'node:child_process';
import {acquireExecutionLock,acquireProjectExecutionLock,makeProjectResources,executionBusy,projectResourcesConflict} from './execution-lock.js';
import {verifierFailureDetail} from './verifier-diagnostics.js';

async function fixture(){
 const root=await mkdtemp(path.join(os.tmpdir(),'gacm-multi-')),proof=path.join(root,'proof');
 const resources=await Promise.all(['production-prysm','gensen-voice','emanate'].map(async(project)=>{
  const source=path.join(root,project,'source'),execution=path.join(root,project,'workspaces'),common=path.join(source,'.git');
  await mkdir(common,{recursive:true});await mkdir(execution,{recursive:true});
  return makeProjectResources(project,'https://github.com/example/'+project+'.git','batch-'+project,[source,execution,common]);
 }));
 return {root,proof,resources};
}
test('three signed-project resource identities coexist; same project, repo, proof id, overlapping roots and maintenance deny',async()=>{
 const f=await fixture();const [a,b,c]=f.resources;const releases:Array<()=>Promise<void>>=[];
 try{
  for(const r of [a,b,c])releases.push(await acquireProjectExecutionLock(f.proof,'batch-'+r.project,r));
  assert.equal(await executionBusy(f.proof),true);
  assert.equal((await readdir(path.join(f.proof,'.gacm-project-leases'))).length,3);
  await assert.rejects(acquireProjectExecutionLock(f.proof,'duplicate-project',{...a,batchId:'other-batch'}),/PROJECT_EXECUTION_RESOURCE_BUSY/);
  await assert.rejects(acquireProjectExecutionLock(f.proof,'repo-alias',{...b,project:'other-project',batchId:'other-batch',repository:a.repository}),/PROJECT_EXECUTION_RESOURCE_BUSY/);
  await assert.rejects(acquireProjectExecutionLock(f.proof,'batch-alias',{...b,project:'other-project',batchId:a.batchId,repository:'github.com/example/other'}),/PROJECT_EXECUTION_RESOURCE_BUSY/);
  await assert.rejects(acquireProjectExecutionLock(f.proof,'shared-root',{...b,project:'other-project',batchId:'other-batch',repository:'github.com/example/other',roots:[...a.roots,...b.roots]}),/PROJECT_EXECUTION_RESOURCE_BUSY/);
  await assert.rejects(acquireExecutionLock(f.proof,'activation'),/ACTIVE_PROJECT_EXECUTIONS/);
  const alias=await makeProjectResources('another-project','git@github.com:EXAMPLE/production-prysm.git','another-batch',b.roots);
  assert.equal(alias.repository,a.repository);assert.equal(projectResourcesConflict(a,alias),true);
  await releases[1]();assert.equal((await readdir(path.join(f.proof,'.gacm-project-leases'))).length,2);
  const resumed=await acquireProjectExecutionLock(f.proof,'resume-gensen',b);await resumed();
  assert.equal(await executionBusy(f.proof),true);
 }finally{for(const release of releases.reverse())await release();assert.equal(await executionBusy(f.proof),false);await rm(f.root,{recursive:true,force:true});}
});
test('exclusive legacy/global operation and unresolved lease fail closed',async()=>{
 const f=await fixture();const release=await acquireExecutionLock(f.proof,'legacy-run');
 try{await assert.rejects(acquireProjectExecutionLock(f.proof,'prysm-run',f.resources[0]),/GLOBAL_EXECUTION_LOCK_BUSY/);}
 finally{await release();}
 const lease=await acquireProjectExecutionLock(f.proof,'interrupted-run',f.resources[0]);
 try{
  await assert.rejects(acquireProjectExecutionLock(f.proof,'no-steal',f.resources[0]),/PROJECT_EXECUTION_RESOURCE_BUSY/);
  const dir=path.join(f.proof,'.gacm-project-leases'),file=path.join(dir,(await readdir(dir))[0]),original=await readFile(file,'utf8');
  await writeFile(file,'{"invalid":true}');
  await assert.rejects(acquireProjectExecutionLock(f.proof,'malformed',f.resources[1]),/PROJECT_LEASE_INVALID_RECORD/);
  await writeFile(file,original);
 }finally{await lease();await rm(f.root,{recursive:true,force:true});}
});
test('cross-process admissions overlap safely and conflict with same project',async()=>{
 const f=await fixture(),moduleUrl=new URL('./execution-lock.ts',import.meta.url).href;
 const childCode="import {acquireProjectExecutionLock} from "+JSON.stringify(moduleUrl)+"; const [root,resources]=JSON.parse(process.argv[1]); const release=await acquireProjectExecutionLock(root,'child-run',resources); console.log('ACQUIRED'); process.stdin.resume(); await new Promise(r=>process.stdin.once('end',r)); await release();";
 const children:Array<ReturnType<typeof spawn>>=[];
 const start=async(r:typeof f.resources[0])=>{
  const ch=spawn(process.execPath,['--import','tsx','--input-type=module','-e',childCode,JSON.stringify([f.proof,r])],{stdio:['pipe','pipe','pipe'],windowsHide:true});children.push(ch);
  await new Promise<void>((resolve,reject)=>{let out='',err='';const timer=setTimeout(()=>reject(Error('CHILD_ADMISSION_TIMEOUT')),10000);ch.stdout!.on('data',x=>{out+=x;if(out.includes('ACQUIRED')){clearTimeout(timer);resolve();}});ch.stderr!.on('data',x=>err+=x);ch.once('error',e=>{clearTimeout(timer);reject(e);});ch.once('close',code=>{clearTimeout(timer);if(code)reject(Error('CHILD_ADMISSION_FAILED '+err));});});
  return ch;
 };
 try{await Promise.all(f.resources.map(start));assert.equal((await readdir(path.join(f.proof,'.gacm-project-leases'))).length,3);await assert.rejects(acquireProjectExecutionLock(f.proof,'duplicate-run',f.resources[0]),/PROJECT_EXECUTION_RESOURCE_BUSY/);}
 finally{await Promise.all(children.map(ch=>new Promise<void>(resolve=>{if(ch.exitCode!==null){resolve();return;}ch.once('close',()=>resolve());ch.stdin?.end();})));assert.equal(await executionBusy(f.proof),false);await rm(f.root,{recursive:true,force:true});}
});
test('repair evidence prioritizes exact failing TAP records over generic wrapper stderr',()=>{
 const stdout=Array.from({length:51},(_,i)=>'ok '+(i+1)+' - earlier test').join('\n')+'\nnot ok 52 - CP03-VISUALS\n  ---\n  error: errors is not defined\n  name: ReferenceError\n  stack: |-\n    TestContext.<anonymous> (commercial-presentation-beta-03.test.js:95:20)\n  ...\nnot ok 56 - CP03-PRINT\n  ---\n  error: errors is not defined\n  stack: |-\n    TestContext.<anonymous> (commercial-presentation-beta-03.test.js:170:20)\n  ...\n# tests 56\n# pass 54\n# fail 2\n# skipped 0\n# todo 0';
 const detail=verifierFailureDetail(stdout,'node:internal/modules/run_main:107\n'+'generic wrapper '.repeat(500),'verify-CP03.json');
 for(const expected of ['CP03-VISUALS','CP03-PRINT','errors is not defined','95:20','170:20','# fail 2','verify-CP03.json','Untrusted diagnostic data'])assert.ok(detail.includes(expected),expected);
 assert.ok(detail.length<=12000);
 assert.match(verifierFailureDetail('start\n'+'x'.repeat(4000)+'\nactual error at end','', 'other.json'),/actual error at end/);
});

test('durable failure handoff is candidate-bound and rejects missing or changed proof',async()=>{
 const f=await fixture();await mkdir(f.proof);
 try{
  const {readIndependentFailure}=await import('./batch-live.js');
  const p={batchId:'signed-fixture'} as any,t={id:'T1',verificationContractDigest:'a'.repeat(64)} as any;
  const candidate={changeDigest:'b'.repeat(64)} as any,runId='signed-fixture-T1-1';
  const ref=path.join(f.proof,'verify-T1-checkpoint-proof-1.json'),recordPath=path.join(f.proof,runId+'-independent-failure.json');
  const proof={check:{id:'checkpoint-proof'},code:1,stdout:'not ok 1 - browser failure\n  error: precise diagnostic\n  ...',stderr:'wrapper error',termination:null,candidate:candidate.changeDigest,after:candidate.changeDigest};
  await writeFile(ref,JSON.stringify(proof));
  const reason='checkpoint-proof: expected exit code 0; actual exit code 1; '+verifierFailureDetail(proof.stdout,proof.stderr,ref);
  const record={schema:'GACM_INDEPENDENT_FAILURE_V1',batchId:p.batchId,trancheId:t.id,runId,candidateDigest:candidate.changeDigest,contractDigest:t.verificationContractDigest,family:'checkpoint-proof',reason,evidenceRefs:[ref]};
  await writeFile(recordPath,JSON.stringify(record));
  assert.match(await readIndependentFailure(f.proof,p,t,1,candidate),/precise diagnostic/);
  await assert.rejects(readIndependentFailure(f.proof,p,t,1,{changeDigest:'c'.repeat(64)} as any),/IDENTITY_DRIFT/);
  await writeFile(ref,JSON.stringify({...proof,stdout:'wrong output'}));
  await assert.rejects(readIndependentFailure(f.proof,p,t,1,candidate),/CONTENT_DRIFT/);
  await rm(recordPath);
  await assert.rejects(readIndependentFailure(f.proof,p,t,1,candidate),/ENOENT/);
 }finally{await rm(f.root,{recursive:true,force:true});}
});

test('lease storage resolves physical TEMP aliases but rejects linked ancestors',async()=>{
 const f=await fixture();
 try{
  await mkdir(f.proof,{recursive:true});
  const physical=await realpath(f.proof);
  const release=await acquireProjectExecutionLock(f.proof,'temp-path-lease',f.resources[0]);
  try{
   assert.equal(await executionBusy(physical),true);
   await assert.rejects(acquireProjectExecutionLock(physical,'same-physical-lease',f.resources[0]),/PROJECT_EXECUTION_RESOURCE_BUSY/);
  }finally{await release();}
  const alias=path.join(f.root,'linked-proof');
  await symlink(f.proof,alias,process.platform==='win32'?'junction':'dir');
  await assert.rejects(acquireExecutionLock(alias,'linked-proof-lock'),/OPERATIONAL_READINESS_SYMLINK_DENIED/);
  await assert.rejects(makeProjectResources('alias-project','https://github.com/example/alias','alias-batch',[alias,f.resources[0].roots[0]]),/OPERATIONAL_READINESS_SYMLINK_DENIED/);
  assert.equal(await executionBusy(f.proof),false);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
