/** Charter H regression tests: independent verification integrity. No model calls, no network. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {verifierInputs,builderModifiedVerifierInputs,runFrozenVerifierControl,verifierRetryJustified,terminalVerifierHoldReason,verifierIntegrityReason,type IntegrityCheck} from './verifier-integrity.js';
import {snapshot} from './batch-live.js';
import {classifyVerifierFailure} from './verifier-diagnostics.js';
import {completionContract} from './instruction-contract.js';
import {BatchCoordinator,JsonBatchStateStore,frozenDigest,type BatchAdapters,type BatchPlan,type FrozenTranche} from './batch-coordinator.js';

test('verifier inputs: path-like arguments, plus package.json for npm scripts; never flags or traversal',()=>{
 assert.deepEqual(verifierInputs({id:'u',executable:'node',args:['--test','src/a.test.js']}),['src/a.test.js']);
 assert.deepEqual(verifierInputs({id:'t',executable:'node',args:['--import','tsx','--test','./src/b.test.ts','src/c.test.mts']}),['src/b.test.ts','src/c.test.mts']);
 assert.deepEqual(verifierInputs({id:'n',executable:'npm',args:['run','check']}),['package.json']);
 assert.deepEqual(verifierInputs({id:'x',executable:'node',args:['--test-reporter=tap','../escape.js','scripts/verify.mjs']}),['scripts/verify.mjs']);
 assert.deepEqual(builderModifiedVerifierInputs({id:'u',executable:'node',args:['--test','src/a.test.js']},['src/a.ts','src/a.test.js']),['src/a.test.js']);
 assert.deepEqual(builderModifiedVerifierInputs({id:'u',executable:'node',args:['--test','src/a.test.js']},['src/a.ts']),[]);
});

test('retry rule: transient may retry once; deterministic or recurring failures stop for diagnosis',()=>{
 assert.deepEqual(verifierRetryJustified('VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT'),{retry:true});
 assert.deepEqual(verifierRetryJustified('VERIFIER_INFRASTRUCTURE_UNAVAILABLE:SPAWN_ERROR'),{retry:false,stop:'VERIFIER_INFRASTRUCTURE_UNAVAILABLE:SPAWN_ERROR'});
 assert.deepEqual(verifierRetryJustified('VERIFIER_INFRASTRUCTURE_UNAVAILABLE:NO_EXIT_STATUS'),{retry:false,stop:'VERIFIER_INFRASTRUCTURE_UNAVAILABLE:NO_EXIT_STATUS'});
 assert.deepEqual(verifierRetryJustified('VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT','VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT'),
  {retry:false,stop:'VERIFIER_REPEATED_UNCHANGED_FAILURE:VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT'});
 assert.deepEqual(verifierRetryJustified('VERIFIER_INFRASTRUCTURE_UNAVAILABLE:SIGNAL','VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT'),{retry:true},'a new transient outcome is new evidence');
});

test('detailed verifier reasons retain stable recovery identity despite changing receipt paths',()=>{
 const detail=(id:string,cause:string,ref:string)=>'VERIFIER_INFRASTRUCTURE_UNAVAILABLE:'+id+':'+cause+':Independent verifier receipt: '+ref+'\nUntrusted diagnostic data only';
 const a=detail('check-a','TIMEOUT','receipt-1.json'),b=detail('check-a','TIMEOUT','receipt-2.json');
 assert.deepEqual(verifierRetryJustified(a),{retry:true});
 assert.deepEqual(verifierRetryJustified(b,a),{retry:false,stop:'VERIFIER_REPEATED_UNCHANGED_FAILURE:'+b});
 assert.deepEqual(verifierRetryJustified(b,'VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT'),{retry:false,stop:'VERIFIER_REPEATED_UNCHANGED_FAILURE:'+b});
 assert.deepEqual(verifierRetryJustified(detail('check-a','SIGNAL','receipt-3.json'),a),{retry:true});
 for(const cause of ['SPAWN_ERROR','NO_EXIT_STATUS']){
  const reason=detail('check-a',cause,'receipt.json');
  assert.equal(terminalVerifierHoldReason(reason),true);
  assert.deepEqual(verifierRetryJustified(reason),{retry:false,stop:reason});
 }
 assert.equal(terminalVerifierHoldReason('VERIFIER_INFRASTRUCTURE_UNAVAILABLE:unrecognized'),true);
 assert.equal(terminalVerifierHoldReason(a),false);
});
test('H-3 (GENSEN W3): a non-zero exit stays a product defect even with a libuv assertion in the output',()=>{
 const stderr='AssertionError: expected 200, received 409 COMMERCIAL_ARM_REJECTED\nAssertion failed: !(handle->flags & UV_HANDLE_CLOSING)';
 const receipt={checkId:'w3',candidate:'c',after:'c',code:1,termination:null,stdout:'',stderr};
 const controls={verifierIdentity:true,contractIdentity:true,authorityCurrent:true,actionAuthorized:true,budgetAvailable:true,dependencyAvailable:true,receiptIntegrity:true};
 assert.equal(classifyVerifierFailure({exitCode:1,candidateBefore:'c',candidateAfter:'c',receipt,controls}),'PRODUCT_DEFECT',
  'secondary process assertion must not be assumed to be the cause');
 assert.equal(classifyVerifierFailure({exitCode:1,candidateBefore:'c',candidateAfter:'c',receipt,controls:{...controls,receiptIntegrity:false}}),'VERIFIER_DEFECT',
  'a measured receipt-integrity failure is a verifier defect, not a product defect');
});

// ---- Real frozen-verifier control on a real git repository ----
const git=(cwd:string,...a:string[])=>{const r=spawnSync('git',a,{cwd,encoding:'utf8'});if(r.status)throw Error('git '+a.join(' ')+': '+r.stderr);return r.stdout.trim();};
async function repo(){
 const root=await mkdtemp(path.join(os.tmpdir(),'gacm-h-'));
 git(root,'init','-q');git(root,'config','user.email','h@local');git(root,'config','user.name','h');git(root,'config','core.autocrlf','false');
 await mkdir(path.join(root,'src'));
 await writeFile(path.join(root,'.gitignore'),'.env\n');
 await writeFile(path.join(root,'src','add.mjs'),'export const add=(a,b)=>a+b;\n');
 await writeFile(path.join(root,'src','add.test.mjs'),"import test from 'node:test';import assert from 'node:assert/strict';import {add} from './add.mjs';\ntest('add',()=>assert.equal(add(2,2),4));\n");
 git(root,'add','-A');git(root,'commit','-q','-m','base');
 const proof=await mkdtemp(path.join(os.tmpdir(),'gacm-h-proof-'));
 return {root,proof,startSha:git(root,'rev-parse','HEAD')};
}
const check={id:'unit',executable:'node',args:['--test','--test-isolation=none','src/add.test.mjs'],timeoutSeconds:60};
const runIn=(root:string)=>async(c:IntegrityCheck)=>{const r=spawnSync(process.execPath,c.args,{cwd:root,encoding:'utf8',timeout:60000});return {code:r.status??-1,stdout:r.stdout??'',stderr:r.stderr??''};};
const deps=(x:{root:string;proof:string;startSha:string},digest:string)=>({root:x.root,startSha:x.startSha,proofDir:x.proof,trancheId:'T1',candidateDigest:digest,
 run:async(c:IntegrityCheck,isolatedRoot:string)=>runIn(isolatedRoot)(c),digest:async()=>(await snapshot(x.root,x.startSha)).digest});

test('REAL frozen control: an honest change that also passes the ORIGINAL test is accepted; candidate restored byte-exactly',async()=>{
 const x=await repo();
 try{
  await writeFile(path.join(x.root,'src','add.mjs'),'export const add=(a,b)=>a+b;\nexport const mul=(a,b)=>a*b;\n');
  const testFile=path.join(x.root,'src','add.test.mjs');
  const changed=(await readFile(testFile,'utf8'))+"import {mul} from './add.mjs';test('mul',()=>assert.equal(mul(2,3),6));\n";
  await writeFile(testFile,changed);
  const s=await snapshot(x.root,x.startSha);
  assert.deepEqual(builderModifiedVerifierInputs(check,s.names),['src/add.test.mjs']);
  assert.equal((await runIn(x.root)(check)).code,0,'main check passes on the candidate');
  const res=await runFrozenVerifierControl(check,['src/add.test.mjs'],deps(x,s.digest));
  assert.equal(res.status,'PASS');
  assert.equal(await readFile(testFile,'utf8'),changed,'builder test restored exactly');
  assert.equal((await snapshot(x.root,x.startSha)).digest,s.digest);
  const receipt=JSON.parse(await readFile(res.receipt!,'utf8'));
  assert.equal(receipt.schema,'GACM_FROZEN_VERIFIER_CONTROL_V1');assert.equal(receipt.restored,true);assert.deepEqual(receipt.frozenInputs,['src/add.test.mjs']);
  assert.ok((await readdir(x.proof)).some(f=>f.startsWith('verifier-control-journal-T1-unit-')),'journal written before the swap');
 }finally{await rm(x.root,{recursive:true,force:true});await rm(x.proof,{recursive:true,force:true});}
});

test('REAL frozen control: a builder that breaks the product and edits the test to pass is caught (no manufactured acceptance)',async()=>{
 const x=await repo();
 try{
  await writeFile(path.join(x.root,'src','add.mjs'),'export const add=(a,b)=>a-b;\n');
  await writeFile(path.join(x.root,'src','add.test.mjs'),"import test from 'node:test';import assert from 'node:assert/strict';import {add} from './add.mjs';\ntest('add',()=>assert.equal(add(2,2),0));\n");
  const s=await snapshot(x.root,x.startSha);
  assert.equal((await runIn(x.root)(check)).code,0,'the tampered test passes on its own');
  const res=await runFrozenVerifierControl(check,['src/add.test.mjs'],deps(x,s.digest));
  assert.equal(res.status,'FAIL');assert.equal(res.reason,'ORIGINAL_VERIFIER_FAILS_ON_CANDIDATE');
  assert.match(verifierIntegrityReason('unit',['src/add.test.mjs'],res),/^VERIFIER_INTEGRITY:FAIL:unit:src\/add\.test\.mjs:ORIGINAL_VERIFIER_FAILS_ON_CANDIDATE$/);
  assert.equal((await snapshot(x.root,x.startSha)).digest,s.digest,'candidate restored after a failing control');
 }finally{await rm(x.root,{recursive:true,force:true});await rm(x.proof,{recursive:true,force:true});}
});

test('REAL frozen control: a verifier input authored by the builder has no independent baseline (HOLD), and nothing is touched',async()=>{
 const x=await repo();
 try{
  const own={...check,args:['--test','--test-isolation=none','src/new.test.mjs']};
  await writeFile(path.join(x.root,'src','new.test.mjs'),"import test from 'node:test';test('trivial',()=>{});\n");
  const s=await snapshot(x.root,x.startSha);
  let ran=0;
  const res=await runFrozenVerifierControl(own,['src/new.test.mjs'],{...deps(x,s.digest),run:async()=>{ran++;return {code:0,stdout:'',stderr:''};}});
  assert.equal(res.status,'NO_BASELINE');assert.equal(res.reason,'VERIFIER_INPUT_AUTHORED_BY_BUILDER');assert.equal(ran,0);
  assert.equal((await readdir(x.proof)).length,0,'no journal, no swap');
  assert.equal((await snapshot(x.root,x.startSha)).digest,s.digest);
 }finally{await rm(x.root,{recursive:true,force:true});await rm(x.proof,{recursive:true,force:true});}
});

test('frozen control fails closed when the candidate is not restored exactly',async()=>{
 const x=await repo();
 try{
  await writeFile(path.join(x.root,'src','add.test.mjs'),"import test from 'node:test';test('x',()=>{});\n");
  const s=await snapshot(x.root,x.startSha);let calls=0;
  await assert.rejects(()=>runFrozenVerifierControl(check,['src/add.test.mjs'],{...deps(x,s.digest),
   digest:async()=>++calls===1?s.digest:'0'.repeat(64)}),/VERIFIER_CONTROL_RESTORE_DRIFT/);
  await assert.rejects(()=>runFrozenVerifierControl(check,['src/add.test.mjs'],{...deps(x,'f'.repeat(64))}),/VERIFIER_CONTROL_CANDIDATE_DRIFT/);
 }finally{await rm(x.root,{recursive:true,force:true});await rm(x.proof,{recursive:true,force:true});}
});

test('live wiring: checks() runs the control after a pass on builder-modified inputs and HOLDs on integrity failure',async()=>{
 const src=await readFile(new URL('./batch-live.ts',import.meta.url),'utf8');
 assert.match(src,/builderModifiedVerifierInputs\(c,before\.names\)/);
 assert.match(src,/runFrozenVerifierControl\(c,modified,/);
 assert.match(src,/family:'VERIFIER_INTEGRITY'/);
 assert.doesNotMatch(src,/verifierIdentity:true/,'controls are measured, not hard-coded');
 assert.match(src,/contractIdentity:sha\(canonical\(contract\)\)===t\.verificationContractDigest/);
 assert.match(src,/frozenControlPassed\(/,'reuse of a pass on modified inputs requires its passing control');
});

test('prompt tells the builder which files the independent checks execute (writable tranches only)',()=>{
 const t:any={id:'T1',objective:'Implement the feature',allowedPaths:['src/**'],forbiddenPaths:['.env']};
 const p=completionContract({},t,[check,{id:'n',executable:'npm',args:['run','check']}]).join('\n');
 assert.match(p,/Independent check inputs: package\.json, src\/add\.test\.mjs\. Change these only when the objective requires it/);
 const ro=completionContract({},{...t,forbiddenPaths:['**']},[check]).join('\n');
 assert.doesNotMatch(ro,/Independent check inputs/);
});

// ---- Coordinator: no repeated unchanged verifier run ----
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
function plan(id:string):BatchPlan{
 const tranches=[1,2].map(n=>({id:'T'+n,objective:'bounded verifier retry fixture',verificationContractDigest:hash('c'+n),executionRecipeDigest:hash('r'+n),allowedPaths:['src/**'],forbiddenPaths:['.env'],maxAttempts:1,
  verificationRecovery:{schema:'GACM_VERIFICATION_RECOVERY_V1',maxRetries:2,eligibleFailures:['INFRASTRUCTURE','INTERRUPTED'],effectScope:'LOCAL_ZERO_SPEND'}}));
 const p={schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId:id,project:'sandbox',repository:'https://github.com/example/sandbox.git',startSha:'a'.repeat(40),approvedBranch:'main',model:'gpt-5.6-luna',reasoningEffort:'medium',maxExecutions:2,maxDurationSeconds:60,maxProviderSpendUsd:0,permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,tranches:tranches as FrozenTranche[],approval:{approverId:'owner',authorityRecord:'approval',frozenDigest:''}} as BatchPlan;
 p.approval.frozenDigest=frozenDigest(p);return p;
}
function holdingAdapters(reasons:string[]){
 let v=0;
 const api:BatchAdapters={
  verifyApproval:async(p,d)=>({status:'PASS',authorityId:p.approval.authorityRecord,digest:d}),preflight:async()=>{},
  execute:async(p,t,a)=>({runId:p.batchId+'-'+t.id+'-'+a,candidate:{workspaceId:'w',sourceSha:p.startSha,changeDigest:hash(t.id+a),changedPaths:['src/x.ts']},model:p.model,effort:p.reasoningEffort,status:'EXECUTED'}),
  verify:async(p,t,r)=>{const reason=reasons[Math.min(v,reasons.length-1)];v++;
   return {status:'HOLD',issuerRole:'INDEPENDENT_VERIFIER',runId:r.runId,changeDigest:r.candidate.changeDigest,contractDigest:t.verificationContractDigest,evidenceRefs:['e'+v],defectFamily:'INFRASTRUCTURE_FAILURE',reason};},
  verifyCandidateScope:async()=>{},
  revalidateAccepted:async(_p,s,c)=>({status:'PASS',issuerRole:'INDEPENDENT_VERIFIER',candidateChangeDigest:c.changeDigest,acceptedTrancheIds:s.accepted.map(x=>x.trancheId),evidenceRefs:['r']}),
 };
 return {api,get verifications(){return v;}};
}
test('coordinator: the same transient failure twice stops for diagnosis instead of a third unchanged run',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'gacm-h-retry-'));
 try{
  const a=holdingAdapters(['VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT']);
  const s=await new BatchCoordinator(a.api,new JsonBatchStateStore(dir)).run(plan('h-repeat-'+Date.now()));
  assert.equal(s.phase,'HOLD');assert.equal(s.reason,'VERIFIER_REPEATED_UNCHANGED_FAILURE:VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT');
  assert.equal(a.verifications,2,'one justified retry, no unchanged third run (signed maxRetries is 2)');
  assert.equal(s.inFlight,null,'stopped cleanly; continuation will not resume an unchanged verifier');
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('coordinator: distinct receipts for the same detailed timeout stop recovery and cannot resume again',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'gacm-h-detailed-timeout-'));
 try{
  const prefix='VERIFIER_INFRASTRUCTURE_UNAVAILABLE:check-a:TIMEOUT:Independent verifier receipt: ';
  const a=holdingAdapters([prefix+'first.json',prefix+'second.json']);
  const p=plan('h-detailed-repeat-'+Date.now()),c=new BatchCoordinator(a.api,new JsonBatchStateStore(dir));
  const s=await c.run(p);
  assert.equal(s.phase,'HOLD');assert.equal(s.reason,'VERIFIER_REPEATED_UNCHANGED_FAILURE:'+prefix+'second.json');
  assert.equal(a.verifications,2);assert.equal(s.inFlight,null);
  await c.run(p);assert.equal(a.verifications,2);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('coordinator: a deterministic verifier failure is not retried',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'gacm-h-spawn-'));
 try{
  const a=holdingAdapters(['VERIFIER_INFRASTRUCTURE_UNAVAILABLE:SPAWN_ERROR']);
  const s=await new BatchCoordinator(a.api,new JsonBatchStateStore(dir)).run(plan('h-spawn-'+Date.now()));
  assert.equal(s.phase,'HOLD');assert.equal(s.reason,'VERIFIER_INFRASTRUCTURE_UNAVAILABLE:SPAWN_ERROR');assert.equal(a.verifications,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('coordinator: a new transient outcome after a timeout is still allowed within the signed bound',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'gacm-h-new-'));
 try{
  const a=holdingAdapters(['VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT','VERIFIER_INFRASTRUCTURE_UNAVAILABLE:SIGNAL','VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT']);
  const s=await new BatchCoordinator(a.api,new JsonBatchStateStore(dir)).run(plan('h-new-'+Date.now()));
  assert.equal(s.phase,'HOLD');assert.equal(a.verifications,3,'initial + 2 signed retries, each with a different outcome');
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('audit regression: stopped verifier cannot resume repeatedly after interruption',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'gacm-h-resume-'));
 try{
  const a=holdingAdapters(['VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT']);
  const original=a.api.verify;let first=true;
  a.api.verify=async(...args)=>{if(first){first=false;throw Error('simulated interruption');}return original(...args);};
  const c=new BatchCoordinator(a.api,new JsonBatchStateStore(dir)), p=plan('audit-resume-'+Date.now());
  await c.run(p);const held=await c.run(p);const count=a.verifications;
  assert.match(held.reason??'',/VERIFIER_REPEATED_UNCHANGED_FAILURE/);
  assert.equal(held.inFlight,null);
  await c.run(p);assert.equal(a.verifications,count);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('audit regression: frozen control rejects symlink ancestors before writes',async()=>{
 const {symlink}=await import('node:fs/promises');
 const dir=await mkdtemp(path.join(os.tmpdir(),'gacm-h-link-'));
 try{
  const root=path.join(dir,'root'),outside=path.join(dir,'outside');
  await mkdir(root);await mkdir(outside);await writeFile(path.join(outside,'test.js'),'candidate');
  await symlink(outside,path.join(root,'linked'),process.platform==='win32'?'junction':'dir');
  const result=await runFrozenVerifierControl({id:'c',executable:'node',args:['linked/test.js']},['linked/test.js'],{
   root,startSha:'a'.repeat(40),proofDir:dir,trancheId:'t',candidateDigest:'d',
   digest:async()=> 'd',baseline:async()=>Buffer.from('baseline'),
   run:async()=>{throw Error('must not run');}
  });
  assert.equal(result.status,'NOT_RUNNABLE');
  assert.equal(await readFile(path.join(outside,'test.js'),'utf8'),'candidate');
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('isolated frozen control never writes through a parent replaced after validation',async()=>{
 const x=await repo(),outside=await mkdtemp(path.join(os.tmpdir(),'gacm-outside-'));
 const {rename,symlink}=await import('node:fs/promises');
 try{
  await writeFile(path.join(outside,'add.test.mjs'),'outside sentinel');
  const result=await runFrozenVerifierControl(check,['src/add.test.mjs'],{
   ...deps(x,(await snapshot(x.root,x.startSha)).digest),
   baseline:async()=>{
    await rename(path.join(x.root,'src'),path.join(x.root,'original-src'));
    await symlink(outside,path.join(x.root,'src'),process.platform==='win32'?'junction':'dir');
    return Buffer.from('baseline');
   },
   digest:async()=> 'unchanged'
  ,candidateDigest:'unchanged'});
  assert.equal(result.status,'NOT_RUNNABLE');
  assert.equal(await readFile(path.join(outside,'add.test.mjs'),'utf8'),'outside sentinel');
 }finally{await rm(x.root,{recursive:true,force:true});await rm(x.proof,{recursive:true,force:true});await rm(outside,{recursive:true,force:true});}
});

test('exact isolated control rejects missing ignored pins and byte drift before dispatch',async()=>{
 const x=await repo();
 try{
  const {assertReviewedTransitiveInputs}=await import('./reviewed-verifier-inputs.js');
  const bytes=Buffer.from([0,13,10,255]),pin=path.join(x.proof,'fixture.bin');
  const digestOf=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
  await writeFile(pin,bytes);await writeFile(path.join(x.root,'fixture.bin'),bytes);
  await writeFile(path.join(x.root,'.gitignore'),'.env\nfixture.bin\n');
  const name='src/add.test.mjs',c={...check,inputFiles:[name,'fixture.bin'],reviewedInputs:{
   schema:'GACM_REVIEWED_TRANSITIVE_VERIFIER_INPUTS_V1' as const,productInputs:['src/add.mjs'],
   verifierFiles:[{path:name,role:'ASSERTION' as const,sha256:digestOf(await readFile(path.join(x.root,name)))},
    {path:'fixture.bin',role:'FIXTURE' as const,sha256:digestOf(bytes),baselinePath:pin}]}};
  let runs=0;
  const control=async()=>runFrozenVerifierControl(c,[],{...deps(x,(await snapshot(x.root,x.startSha)).digest),requireExactReviewedInputs:true,
   run:async()=>{runs++;return {code:0,stdout:'',stderr:''};}});
  await assertReviewedTransitiveInputs(x.root,x.startSha,c);
  await assert.rejects(control(),/ENOENT.*fixture.bin/);assert.equal(runs,0);
  await writeFile(path.join(x.root,'.gitignore'),'.env\n');
  assert.equal((await control()).status,'PASS');assert.equal(runs,1);
  await writeFile(path.join(x.root,'fixture.bin'),Buffer.from([0,10,255]));
  await assert.rejects(control(),/TRANSITIVE_VERIFIER_INPUT_BASELINE_DRIFT/);assert.equal(runs,1);
 }finally{await rm(x.root,{recursive:true,force:true});await rm(x.proof,{recursive:true,force:true});}
});
test('isolated control excludes ignored secrets and unbound files',async()=>{
 const x=await repo();
 try{
  await writeFile(path.join(x.root,'.env'),'SYNTHETIC_SECRET_SENTINEL');
  const s=await snapshot(x.root,x.startSha);let copied=false;
  const res=await runFrozenVerifierControl(check,['src/add.test.mjs'],{
   ...deps(x,s.digest),run:async(_c,isolated)=>{
    try{await readFile(path.join(isolated,'.env'),'utf8');copied=true;}catch{}
    return {code:0,stdout:'',stderr:''};
   }
  });
  assert.equal(res.status,'PASS');assert.equal(copied,false);
  assert.equal(await readFile(path.join(x.root,'.env'),'utf8'),'SYNTHETIC_SECRET_SENTINEL');
 }finally{await rm(x.root,{recursive:true,force:true});await rm(x.proof,{recursive:true,force:true});}
});

test('frozen control can import an ignored dependency without writing to the original',async()=>{
 const x=await repo();
 try{
  await writeFile(path.join(x.root,'.gitignore'),'.env\nnode_modules/\n');
  const dep=path.join(x.root,'node_modules','fixture');await mkdir(dep,{recursive:true});
  await writeFile(path.join(dep,'package.json'),JSON.stringify({name:'fixture',type:'module',exports:'./index.js'}));
  await writeFile(path.join(dep,'index.js'),'export default 42;\n');
  const file=path.join(x.root,'src','add.test.mjs');
  await writeFile(file,"import value from 'fixture'; if(value!==42) process.exit(1);\n");
  git(x.root,'add','src/add.test.mjs');git(x.root,'commit','-q','-m','dependency test');
  x.startSha=git(x.root,'rev-parse','HEAD');
  await writeFile(file,"import value from 'fixture'; if(value!==42) process.exit(1);\n// candidate\n");
  const digest=(await snapshot(x.root,x.startSha)).digest;
  const c={id:'dep',executable:'node',args:['src/add.test.mjs']};
  const result=await runFrozenVerifierControl(c,['src/add.test.mjs'],deps(x,digest));
  assert.equal(result.status,'PASS');
  assert.equal(await readFile(path.join(dep,'index.js'),'utf8'),'export default 42;\n');
  await rm(dep,{recursive:true});
  const missing=await runFrozenVerifierControl(c,['src/add.test.mjs'],deps(x,digest));
  assert.equal(missing.status,'NOT_RUNNABLE');assert.equal(missing.reason,'DEPENDENCY_UNAVAILABLE');
 }finally{await rm(x.root,{recursive:true,force:true});await rm(x.proof,{recursive:true,force:true});}
});

test('missing local product file remains original verifier failure',async()=>{
 const x=await repo();try{
  const file=path.join(x.root,'src','add.test.mjs');
  await writeFile(file,"import './removed.mjs';\n");git(x.root,'add','src/add.test.mjs');git(x.root,'commit','-q','-m','local import');x.startSha=git(x.root,'rev-parse','HEAD');
  await writeFile(file,"import './removed.mjs';\n// candidate\n");const digest=(await snapshot(x.root,x.startSha)).digest;
  const res=await runFrozenVerifierControl({id:'local',executable:'node',args:['src/add.test.mjs']},['src/add.test.mjs'],deps(x,digest));
  assert.equal(res.status,'FAIL');assert.equal(res.reason,'ORIGINAL_VERIFIER_FAILS_ON_CANDIDATE');
 }finally{await rm(x.root,{recursive:true,force:true});await rm(x.proof,{recursive:true,force:true});}
});

test('dependency snapshot is reused, independent and bounded for a large fixture',async()=>{
 const {DependencySnapshotCache}=await import('./dependency-snapshot.js');const cache=new DependencySnapshotCache();
 const root=await mkdtemp(path.join(os.tmpdir(),'gacm-deps-test-'));
 try{
  const src=path.join(root,'node_modules','fixture');await mkdir(src,{recursive:true});
  const original=Buffer.alloc(8*1024*1024,97);await writeFile(path.join(src,'large.bin'),original);await writeFile(path.join(root,'package-lock.json'),'one');
  const a=path.join(root,'copy-a'),b=path.join(root,'copy-b'),c=path.join(root,'copy-c');
  const start=Date.now();await cache.copy(root,a,30000);const elapsed=Date.now()-start;assert.ok(elapsed<30000);assert.equal(cache.snapshotBuilds,1);
  await writeFile(path.join(a,'fixture','large.bin'),'changed isolated copy');
  await cache.copy(root,b,30000);assert.equal(cache.snapshotBuilds,1);assert.deepEqual(await readFile(path.join(b,'fixture','large.bin')),original);assert.deepEqual(await readFile(path.join(src,'large.bin')),original);
  await writeFile(path.join(src,'large.bin'),'changed source');await cache.copy(root,c,30000);assert.equal(cache.snapshotBuilds,2);assert.equal(await readFile(path.join(c,'fixture','large.bin'),'utf8'),'changed source');
  await assert.rejects(()=>cache.copy(root,path.join(root,'copy-timeout'),1),/DEPENDENCY_COPY_TIMEOUT/);
 }finally{await cache.close();await rm(root,{recursive:true,force:true});}
});

test('dependency lockfile drift is reported as NOT_RUNNABLE',async()=>{
 const x=await repo();try{
  const dep=path.join(x.root,'node_modules','fixture');await mkdir(dep,{recursive:true});await writeFile(path.join(dep,'x.js'),'module.exports=1');
  await writeFile(path.join(x.root,'.gitignore'),'node_modules/\n');
  const file=path.join(x.root,'src','add.test.mjs');await writeFile(file,(await readFile(file,'utf8'))+'\n// changed');
  const digest=(await snapshot(x.root,x.startSha)).digest;
  const res=await runFrozenVerifierControl({id:'drift',executable:'node',args:['src/add.test.mjs']},['src/add.test.mjs'],{...deps(x,digest),run:async()=>{await writeFile(path.join(x.root,'node_modules','.package-lock.json'),'changed');return {code:0,stdout:'',stderr:''};}});
  assert.equal(res.status,'NOT_RUNNABLE');assert.equal(res.reason,'DEPENDENCY_LOCK_OR_LINK_DRIFT');
 }finally{await rm(x.root,{recursive:true,force:true});await rm(x.proof,{recursive:true,force:true});}
});

test('dependency snapshot rejects directory links outside its source',async()=>{
 const {DependencySnapshotCache}=await import('./dependency-snapshot.js');const {symlink}=await import('node:fs/promises');
 const root=await mkdtemp(path.join(os.tmpdir(),'gacm-deps-link-')),outside=await mkdtemp(path.join(os.tmpdir(),'gacm-deps-outside-')),cache=new DependencySnapshotCache();
 try{await mkdir(path.join(root,'node_modules'));await writeFile(path.join(outside,'secret'),'private');
  await symlink(outside,path.join(root,'node_modules','outside'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(()=>cache.copy(root,path.join(root,'output'),30000),/DEPENDENCY_UNAVAILABLE/);
  assert.equal(await readFile(path.join(outside,'secret'),'utf8'),'private');
 }finally{await cache.close();await rm(root,{recursive:true,force:true});await rm(outside,{recursive:true,force:true});}
});

test('without a protected runner, verifier writes stay in private dependency copy',async()=>{
 const x=await repo();try{
  const dep=path.join(x.root,'node_modules','fixture');await mkdir(dep,{recursive:true});await writeFile(path.join(dep,'index.js'),'original');
  await writeFile(path.join(x.root,'.gitignore'),'node_modules/\n');const file=path.join(x.root,'src','add.test.mjs');await writeFile(file,(await readFile(file,'utf8'))+'\n// candidate');
  const digest=(await snapshot(x.root,x.startSha)).digest;
  const res=await runFrozenVerifierControl({id:'mutation',executable:'node',args:['src/add.test.mjs']},['src/add.test.mjs'],{...deps(x,digest),run:async(_c,isolated)=>{await writeFile(path.join(isolated,'node_modules','fixture','index.js'),'changed');return {code:0,stdout:'',stderr:''};}});
  assert.equal(res.status,'PASS');assert.equal(await readFile(path.join(dep,'index.js'),'utf8'),'original');
 }finally{await rm(x.root,{recursive:true,force:true});await rm(x.proof,{recursive:true,force:true});}
});

const junctionSkip = process.platform !== 'win32' ? 'Windows junctions require Windows'
 : process.argv.includes('--ci-fixtures') && !(await import('node:fs')).existsSync((await import('./config.js')).CODEX_CLI_JS)
 ? 'Codex CLI unavailable in CI. Requires native Windows qualification.' : false;
test('Windows protected frozen verifier cannot write through dependency junction', {skip:junctionSkip}, async()=>{
 const {LiveAdapters}=await import('./batch-live.js');
 const {verifierScratch}=await import('./verifier-integrity.js');
 const root=await verifierScratch('probe');
 const proof=await verifierScratch('probe');
 try{
  git(root,'init','-q');git(root,'config','user.email','h@local');git(root,'config','user.name','h');git(root,'config','core.autocrlf','false');
  await mkdir(path.join(root,'src'));await mkdir(path.join(root,'node_modules','fixture'),{recursive:true});
  await writeFile(path.join(root,'.gitignore'),'node_modules/\n');await writeFile(path.join(root,'node_modules','fixture','sentinel.txt'),'BEFORE');
  const reserved=['__gacm_sandbox_own__','__gacm_sandbox_probe__'];
  for(const name of reserved)await writeFile(path.join(root,name),'PRESERVE');
  const script="const f=require('fs'),p=require('path');for(const name of "+JSON.stringify(reserved)+"){if(f.readFileSync(name,'utf8')!=='PRESERVE')process.exit(5)};const q=p.join(process.cwd(),'node_modules','fixture','sentinel.txt');if(f.readFileSync(q,'utf8')!=='BEFORE')process.exit(2);try{f.writeFileSync(q,'CHANGED');process.exit(3)}catch(e){if(!['EPERM','EACCES'].includes(e.code))process.exit(4)};";
  const target=path.join(root,'src','check.cjs');await writeFile(target,script);git(root,'add','-A');git(root,'commit','-q','-m','base');const startSha=git(root,'rev-parse','HEAD');await writeFile(target,script+'\n// modified\n');
  const candidateDigest=(await snapshot(root,startSha)).digest;
  const adapter=new LiveAdapters({tranches:[{id:'T1'}],startSha} as any,proof,'','') as any;
  const hashOf=(s:string)=>createHash('sha256').update(s).digest('hex');
  const reviewed={id:'protect',executable:'node',args:['src/check.cjs'],timeoutSeconds:90,inputFiles:['src/check.cjs',...reserved],
   reviewedInputs:{schema:'GACM_REVIEWED_TRANSITIVE_VERIFIER_INPUTS_V1',productInputs:[],verifierFiles:[
    {path:'src/check.cjs',role:'ASSERTION',sha256:hashOf(script)},
    ...reserved.map(name=>({path:name,role:'FIXTURE',sha256:hashOf('PRESERVE')}))]}};
  const legacyAdapter=new LiveAdapters({} as any,proof,'','') as any;
  const result=await runFrozenVerifierControl(reviewed,['src/check.cjs'],{requireExactReviewedInputs:true,
   root,startSha,proofDir:proof,trancheId:'T1',candidateDigest,digest:async()=>(await snapshot(root,startSha)).digest,
   run:async()=>{throw Error('unprotected runner must not execute')},
   protectedRun:async(_c,isolated)=>{
    assert.equal(path.dirname(path.dirname(isolated)),path.join(process.env.LOCALAPPDATA!,'OmnipresenceCharter','frozen'));
    return adapter.protectedFrozenCheck(process.execPath,['src/check.cjs'],isolated,90000,120000,['node_modules'],reviewed);
   }
  });
  assert.equal(result.status,'PASS',result.reason);assert.equal(await readFile(path.join(root,'node_modules','fixture','sentinel.txt'),'utf8'),'BEFORE');
  for(const name of reserved)assert.equal(await readFile(path.join(root,name),'utf8'),'PRESERVE');
  // Pass a different pin only to the final protected boundary. No child can run.
  const stale=structuredClone(reviewed);stale.reviewedInputs.verifierFiles[1].sha256=hashOf('STALE');
  const denied=await runFrozenVerifierControl(reviewed,['src/check.cjs'],{requireExactReviewedInputs:true,
   root,startSha,proofDir:proof,trancheId:'T1',candidateDigest,digest:async()=>(await snapshot(root,startSha)).digest,
   run:async()=>{throw Error('unprotected runner must not execute')},
   protectedRun:async(_c,isolated)=>adapter.protectedFrozenCheck(process.execPath,['src/check.cjs'],isolated,90000,120000,['node_modules'],stale)});
  assert.equal(denied.status,'NOT_RUNNABLE');assert.ok(denied.receipt);
  assert.match(JSON.parse(await readFile(denied.receipt!,'utf8')).stderr,/TRANSITIVE_VERIFIER_INPUT_BASELINE_DRIFT/);
  // Exercise a real native sandbox child timeout, not a caller-assigned termination.
  const timeoutCheck={id:'native-timeout',executable:'node',args:['-e','setTimeout(()=>{},10000)'],timeoutSeconds:1};
  const timed=await runFrozenVerifierControl(timeoutCheck,[],{root,startSha,proofDir:proof,trancheId:'T2',candidateDigest,digest:async()=>(await snapshot(root,startSha)).digest,
   run:async()=>{throw Error('unprotected runner must not execute')},
   protectedRun:async(_c,isolated)=>legacyAdapter.protectedFrozenCheck(process.execPath,timeoutCheck.args,isolated,1000,90000)});
  assert.equal(timed.status,'NOT_RUNNABLE',timed.reason);assert.ok(timed.receipt);
  const receipt=JSON.parse(await readFile(timed.receipt!,'utf8'));
  assert.equal(receipt.termination,'TIMEOUT');
  const {verifiedFrozenVerifierRecovery}=await import('./batch-live.js');
  const expected={trancheId:'T2',check:timeoutCheck,startSha,candidateBefore:candidateDigest,candidateAfter:(await snapshot(root,startSha)).digest,authorityCurrent:true,actionAuthorized:true,budgetAvailable:true};
  assert.equal(verifiedFrozenVerifierRecovery(receipt,expected),'TIMEOUT');
  assert.equal(verifiedFrozenVerifierRecovery(receipt,{...expected,candidateAfter:'0'.repeat(64)}),null);
  assert.equal(verifiedFrozenVerifierRecovery(receipt,{...expected,authorityCurrent:false}),null);
  assert.equal(verifiedFrozenVerifierRecovery({...receipt,dependencyChanged:true},expected),null);
  assert.equal(verifiedFrozenVerifierRecovery({...receipt,termination:'SPAWN_ERROR'},expected),null);
  assert.equal(verifiedFrozenVerifierRecovery({...receipt,stderr:'FROZEN_SANDBOX_BUDGET_EXHAUSTED'},expected),null);
  await adapter.closeDependencyCache();await legacyAdapter.closeDependencyCache();
 }finally{await rm(root,{recursive:true,force:true});await rm(proof,{recursive:true,force:true});}
});
