/** Real multi-package frozen verifier controls; no model, network or product audit. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,readFile,rm,writeFile,symlink} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {runFrozenVerifierControl,verifierScratch,type IntegrityCheck} from './verifier-integrity.js';
import {snapshot,LiveAdapters} from './batch-live.js';
import {existsSync} from 'node:fs';
import {CODEX_CLI_JS} from './config.js';

const git=(cwd:string,...args:string[])=>{const r=spawnSync('git',args,{cwd,encoding:'utf8'});if(r.status!==0)throw Error(r.stderr);return r.stdout.trim()};
const installed=async(root:string,name:string,value:string)=>{
 const folder=path.join(root,'node_modules',name);await mkdir(folder,{recursive:true});
 await writeFile(path.join(folder,'package.json'),JSON.stringify({name,version:value==='root'?'1.0.0':'2.0.0',type:'module',exports:'./index.js'}));
 await writeFile(path.join(folder,'index.js'),'export default '+JSON.stringify(value)+';\n');
};
async function fixture(){
 const root=await verifierScratch('probe'),proof=await verifierScratch('probe'),worker=path.join(root,'services','worker');
 git(root,'init','-q');git(root,'config','user.email','fixture@local');git(root,'config','user.name','fixture');git(root,'config','core.autocrlf','false');
 await mkdir(worker,{recursive:true});await writeFile(path.join(root,'.gitignore'),'node_modules\n.env\n');
 for(const [folder,version] of [[root,'1.0.0'],[worker,'2.0.0']]){
  const pkg={name:'fixture-'+version,version:'1.0.0',type:'module',dependencies:{shared:version}};
  await writeFile(path.join(folder,'package.json'),JSON.stringify(pkg));
  const lock={name:pkg.name,lockfileVersion:3,packages:{'':pkg,'node_modules/shared':{version}}};
  await writeFile(path.join(folder,'package-lock.json'),JSON.stringify(lock));
  await installed(folder,'shared',folder===root?'root':'worker');
  await writeFile(path.join(folder,'node_modules','.package-lock.json'),JSON.stringify(lock));
 }
 await installed(worker,'worker-only','worker');
 await writeFile(path.join(worker,'check.mjs'),"import x from 'shared';import y from 'worker-only';if(x!=='worker'||y!=='worker')throw Error('WORKER_VERSION_DRIFT');export default x;\n");
 await writeFile(path.join(root,'check.mjs'),"import x from 'shared';import worker from './services/worker/check.mjs';if(x!=='root'||worker!=='worker')throw Error('ROOT_VERSION_DRIFT');\n");
 await writeFile(path.join(root,'native-check.mjs'), "import './check.mjs';import fs from 'node:fs';import path from 'node:path';for(const rel of ['node_modules/shared/index.js','services/worker/node_modules/shared/index.js']){const file=path.resolve(rel);for(const p of [file,fs.realpathSync(file)]){const b=fs.readFileSync(p,'utf8');try{fs.writeFileSync(p,'UNEXPECTED_WRITE');throw Error('DEPENDENCY_WRITE_ALLOWED')}catch(e){if(!['EPERM','EACCES'].includes(e.code))throw e}if(fs.readFileSync(p,'utf8')!==b)throw Error('DEPENDENCY_DRIFT')}};\n");
 await writeFile(path.join(worker,'.env'),'ignored secret');
 git(root,'add','-A');git(root,'commit','-q','-m','base');
 const startSha=git(root,'rev-parse','HEAD'),candidateDigest=(await snapshot(root,startSha)).digest;
 const run=async(c:IntegrityCheck,isolated:string)=>{const r=spawnSync(process.execPath,c.args,{cwd:isolated,encoding:'utf8',timeout:60000});return {code:r.status??-1,stdout:r.stdout??'',stderr:r.stderr??''}};
 const deps={root,startSha,proofDir:proof,trancheId:'TEST',candidateDigest,digest:async()=>(await snapshot(root,startSha)).digest,run};
 return {root,proof,worker,check:{id:'nested',executable:'node',args:['check.mjs'],timeoutSeconds:90},deps,cleanup:async()=>{await rm(root,{recursive:true,force:true});await rm(proof,{recursive:true,force:true})}};
}
test('frozen copy preserves separate lockfile-bound root and nested dependency versions',async()=>{
 const x=await fixture();try{
  assert.equal((await x.deps.run(x.check,x.root)).code,0,'original workspace is runnable');
  const result=await runFrozenVerifierControl(x.check,[],x.deps);
  assert.equal(result.status,'PASS',result.reason);
  assert.equal(await readFile(path.join(x.worker,'node_modules','shared','index.js'),'utf8'),'export default "worker";\n');
  assert.equal(await x.deps.digest(),x.deps.candidateDigest);
 }finally{await x.cleanup()}
});
test('nested installed lock drift fails closed even if verifier exits zero',async()=>{
 const x=await fixture();try{
  const r=await runFrozenVerifierControl(x.check,[],{...x.deps,run:async()=>{await writeFile(path.join(x.worker,'node_modules','.package-lock.json'),'drift');return {code:0,stdout:'',stderr:''}}});
  assert.equal(r.status,'NOT_RUNNABLE');assert.equal(r.reason,'DEPENDENCY_LOCK_OR_LINK_DRIFT');
 }finally{await x.cleanup()}
});
test('unprotected nested dependency writes only change disposable copy',async()=>{
 const x=await fixture();try{
 const r=await runFrozenVerifierControl(x.check,[],{...x.deps,run:async(_c,isolated)=>{
  await writeFile(path.join(isolated,'services','worker','node_modules','shared','index.js'),'changed');
  assert.equal(existsSync(path.join(isolated,'services','worker','.env')),false);
  return {code:0,stdout:'',stderr:''};
 }});
 assert.equal(r.status,'PASS',r.reason);
 assert.equal(await readFile(path.join(x.worker,'node_modules','shared','index.js'),'utf8'),'export default "worker";\n');
 }finally{await x.cleanup()}
});
const skip=process.platform!=='win32'?'native Windows':process.argv.includes('--ci-fixtures')&&!existsSync(CODEX_CLI_JS)?'Codex CLI missing in CI':false;
test('native Windows protected verifier uses exact nested versions; source writes are blocked', {skip}, async()=>{
 const x=await fixture();try{
 const adapter=new LiveAdapters({} as any,x.proof,'','') as any;
 const nativeCheck={...x.check,id:'native-existing-write',args:['native-check.mjs']};
 const result=await runFrozenVerifierControl(nativeCheck,[],{...x.deps,run:async()=>{throw Error('unprotected runner forbidden')},protectedRun:async(_c,isolated,...mounts)=>adapter.protectedFrozenCheck(process.execPath,nativeCheck.args,isolated,90000,120000,...mounts)});
 assert.equal(result.status,'PASS',result.reason);
 assert.equal(await readFile(path.join(x.worker,'node_modules','shared','index.js'),'utf8'),'export default "worker";\n');
 await adapter.closeDependencyCache();
 }finally{await x.cleanup()}
});
test('native Windows protected verifier rejects an unsafe nested dependency link', {skip},async()=>{
 const x=await fixture(),outside=await verifierScratch('probe');try{
 await writeFile(path.join(outside,'sentinel'),'untouched');
 await symlink(outside,path.join(x.worker,'node_modules','shared','unsafe'), 'junction');
 const adapter=new LiveAdapters({} as any,x.proof,'','') as any;
 const r=await runFrozenVerifierControl(x.check,[],{...x.deps,run:async()=>{throw Error('unprotected runner forbidden')},protectedRun:async(_c,isolated,...mounts)=>adapter.protectedFrozenCheck(process.execPath,x.check.args,isolated,90000,120000,...mounts)});
 assert.equal(r.status,'NOT_RUNNABLE');assert.ok(r.receipt);
 const receipt=JSON.parse(await readFile(r.receipt!,'utf8'));assert.equal(receipt.stderr,'FROZEN_DEPENDENCY_LINK_SCAN_HOLD');
 assert.equal(await readFile(path.join(outside,'sentinel'),'utf8'),'untouched');
 await adapter.closeDependencyCache();
 }finally{await x.cleanup();await rm(outside,{recursive:true,force:true})}
});
test('unlocked nested installed dependency tree is rejected before the verifier',async()=>{
 const x=await fixture();try{
  await rm(path.join(x.worker,'package-lock.json'));git(x.root,'add','-A');git(x.root,'commit','-q','-m','unlocked fixture');
  const startSha=git(x.root,'rev-parse','HEAD'),candidateDigest=(await snapshot(x.root,startSha)).digest;
  const r=await runFrozenVerifierControl(x.check,[],{...x.deps,startSha,candidateDigest,digest:async()=>(await snapshot(x.root,startSha)).digest,run:async()=>{throw Error('must not run')}});
  assert.equal(r.status,'NOT_RUNNABLE');assert.equal(r.reason,'DEPENDENCY_NESTED_LOCK_REQUIRED');
 }finally{await x.cleanup()}
});
test('absent nested install retains the original ancestor resolution',async()=>{
 const x=await fixture();try{
  await rm(path.join(x.worker,'node_modules'),{recursive:true,force:true});
  await writeFile(path.join(x.worker,'check.mjs'),"import x from 'shared';if(x!=='root')throw Error('ANCESTOR_VERSION_DRIFT');export default 'worker';\n");
  git(x.root,'add','-A');git(x.root,'commit','-q','-m','ancestor fixture');
  const startSha=git(x.root,'rev-parse','HEAD'),candidateDigest=(await snapshot(x.root,startSha)).digest;
  const r=await runFrozenVerifierControl(x.check,[],{...x.deps,startSha,candidateDigest,digest:async()=>(await snapshot(x.root,startSha)).digest});
  assert.equal(r.status,'PASS',r.reason);
 }finally{await x.cleanup()}
});
test('nested install source junction to another tree is not implicitly authorized',async()=>{
 const x=await fixture(),outside=await verifierScratch('probe');try{
  await rm(path.join(x.worker,'node_modules'),{recursive:true,force:true});
  await symlink(outside,path.join(x.worker,'node_modules'),process.platform==='win32'?'junction':'dir');
  assert.equal(git(x.root,'check-ignore','services/worker/node_modules'),'services/worker/node_modules','fixture install links are ignored on both operating systems');
  assert.equal(await x.deps.digest(),x.deps.candidateDigest,'the nested link must reach the dependency topology gate');
  const r=await runFrozenVerifierControl(x.check,[],{...x.deps,run:async()=>{throw Error('must not run')}});
  assert.equal(r.status,'NOT_RUNNABLE');assert.equal(r.reason,'DEPENDENCY_NESTED_LINK_UNSAFE');
 }finally{await x.cleanup();await rm(outside,{recursive:true,force:true})}
});
