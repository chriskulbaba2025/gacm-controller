/** Actual live-adapter sandbox integration with simulated, zero-provider Codex. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import type {Recipe} from './batch-action-gate.js';
const sha=(v:string)=>createHash('sha256').update(v).digest('hex');
async function command(cwd:string,exe:string,args:string[]){
 return new Promise<string>((resolve,reject)=>{
  const child=spawn(exe,args,{cwd,shell:false,windowsHide:true});
  let out='',err='';
  child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);
  child.on('error',reject);
  child.on('close',c=>c===0?resolve(out.trim()):reject(Error(exe+' '+args.join(' ')+' '+err)));
 });
}
test('real adapter runs signed 3-tranche local Git batch, failed audit then repair then advance',async()=>{
 const inherited=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(GACM_|PRYSM_GACM_|GIT_CONFIG_)/i.test(k)));
 for(const key of Object.keys(inherited))delete process.env[key];
 try{
 const root=await mkdtemp(path.join(os.tmpdir(),'gacm-live-'));
 const bare=path.join(root,'bare.git'),source=path.join(root,'source'),proof=path.join(root,'proof'),
  execRoot=path.join(root,'worktrees'),approvalDir=path.join(root,'approvals'),checks=path.join(root,'contracts'),
  recipes=path.join(root,'recipes');
 for(const p of [source,proof,execRoot,approvalDir,checks,recipes,path.join(root,'authority'),path.join(root,'keys')])await mkdir(p,{recursive:true});
 await command(root,'git',['init','--bare',bare]);
 await command(source,'git',['init','-b','approved']);
 await command(source,'git',['config','user.email','gacm-fixture@example.invalid']);
 await command(source,'git',['config','user.name','GACM Sandbox']);
 await mkdir(path.join(source,'src'),{recursive:true});
 await writeFile(path.join(source,'checker.mjs'),
  "import fs from 'node:fs';import path from 'node:path';"+
  "const file=path.join(process.cwd(),'src',process.argv[2]+'.txt');"+
  "const pass=fs.existsSync(file)&&fs.readFileSync(file,'utf8')==='PASS'; if(!pass){console.log('not ok 52 - fixture actual verifier failure\\n  ---\\n  error: precise failure at checker.mjs:1:1\\n  ...');console.error('generic wrapper error '.repeat(200));}process.exit(pass?0:1);");
 await writeFile(path.join(source,'package.json'),JSON.stringify({private:true,scripts:{'check-T1':'node checker.mjs T1','check-T2':'node checker.mjs T2','check-T3':'node checker.mjs T3'}}));
 await command(source,'git',['add','.']);await command(source,'git',['commit','-m','base']);
 await command(source,'git',['remote','add','origin',bare]);
 await command(source,'git',['push','-u','origin','approved']);
 const startSha=await command(source,'git',['rev-parse','HEAD']);
 await command(bare,'git',['update-ref','refs/heads/main',startSha]);
 const fake=path.join(root,'fake-codex.cjs');
 await writeFile(fake,"const fs=require('node:fs'),path=require('node:path');"+
 "const a=process.argv.slice(2);"+
 "if(a[0]==='login'){console.log('Logged in using ChatGPT');process.exit(0)}"+
 "if(a[0]!=='exec')process.exit(2);"+
 "const dir=a[a.indexOf('-C')+1],final=a[a.indexOf('--output-last-message')+1];"+
 "const prompt=a[a.length-1],m=prompt.match(/tranche (T[1-3]) attempt (\\d+)/);"+
 "if(!m)process.exit(3);"+
 "if(m[1]==='T1'&&m[2]==='2'&&(!prompt.includes('precise failure at checker.mjs:1:1')||!prompt.includes('Independent verifier receipt:')))process.exit(4);"+
 "fs.mkdirSync(path.join(dir,'src'),{recursive:true});"+
 "fs.writeFileSync(path.join(dir,'src',m[1]+'.txt'),m[1]==='T1'&&m[2]==='1'?'FAIL':'PASS');"+
 "if(prompt.includes('signed-fixture-002'))fs.writeFileSync(path.join(dir,'.env'),'UNAUTHORIZED=1');"+
 "fs.writeFileSync(final,'RESULT: READY_FOR_INDEPENDENT_VERIFICATION — scoped fixture ready\\nBLOCKER:\\nNone\\nNEXT ACTION:\\nIndependent audit.');"+
 "console.log('SIMULATED CODEX, NO PROVIDER CALL');");
 await writeFile(path.join(proof,'BATCH-04-CANONICAL-AUTHORITY-SNAPSHOT.md'),
  '# Canonical Charter read-only source snapshot — batch 04\n'+
  'Repository: chriskulbaba2025/gacm-trial\n'+
  'Commit: '+startSha+'\n'+
  'Source: GitHub connector, pinned commit.\n');
 await writeFile(path.join(root,'authority','CANONICAL-AUTHORITY.md'),await readFile(path.join(proof,'BATCH-04-CANONICAL-AUTHORITY-SNAPSHOT.md')));
 Object.assign(process.env,{GACM_TRUSTED_AUTHORITY_ROOT:root,GACM_AUTONOMOUS_PROOF_ROOT:proof,GACM_CANONICAL_AUTHORITY_FILE:path.join(root,'authority','CANONICAL-AUTHORITY.md'),GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'url.'+bare.replaceAll('\\','/')+'.insteadOf',GIT_CONFIG_VALUE_0:'https://github.com/chriskulbaba2025/gacm-trial.git'});
 process.env.PRYSM_GACM_CODEX_CLI_JS=fake;
 process.env.GACM_BATCH_APPROVAL_DIR=approvalDir;
 process.env.GACM_BATCH_CONTRACT_DIR=checks;
 process.env.GACM_BATCH_RECIPE_DIR=recipes;
 const {PROJECTS}=await import('./config.js');
 PROJECTS.sandbox.root=source;PROJECTS.sandbox.expectedRemote=bare;
 PROJECTS.sandbox.proofRoot=proof;PROJECTS.sandbox.executionRoot=execRoot;
 PROJECTS.gacm.proofRoot=proof;
 const {canonical,frozenDigest}=await import('./batch-coordinator.js');
 const {recipeDigest}=await import('./batch-action-gate.js');
 const {runApprovedBatch,verifyBatchApproval}=await import('./batch-live.js');
 const tranches=[];
 for(let i=1;i<=3;i++){
  const id='T'+i;
  const contract={schema:'GACM_BATCH_VERIFIER_V1',checks:[{
    id:'check-'+id,executable:'npm',args:['run','check-'+id],timeoutSeconds:15}]};
  const verificationContractDigest=sha(canonical(contract));
  await writeFile(path.join(checks,id+'.json'),JSON.stringify(contract));
  const mkRule=(kind:string,tool:string,keys:string[],exact:Record<string,string>,values?:Record<string,number[]>)=>({
    action_kind:kind,tools:[tool],target_patterns:[bare],
    parameter_constraints:{allowed_keys:keys,required_keys:keys,exact,allowed_values:values||{}},
    judgment_slot_id:null});
  const recipe:Recipe={schema:'GACM_EXECUTION_RECIPE_V1',recipe_id:'recipe-'+id,version:'1',
   state:'FROZEN',work_unit_id:id,mutation_policy:'GOVERNED_REFREEZE_REQUIRED',steps:[
    {step_id:'execute',sequence:1,allowed_actions:[mkRule('CODEX_EXECUTE','codex-cli',
      ['tranche','model','effort','attempt'],{tranche:id,model:'gpt-5.6-luna',effort:'medium'},{attempt:[1,2,3]})],
      bounded_judgment_slots:[],acceptable_prior_states:['EXECUTION'],
      expected_result_states:['EXECUTED'],evidence_requirements:['codex-log'],stop_conditions:['auth-drift']},
    {step_id:'verify',sequence:2,allowed_actions:[mkRule('INDEPENDENT_VERIFY','gacm-local-verifier',
      ['tranche','contractDigest','candidateDigest'],{tranche:id,contractDigest:verificationContractDigest})],
      bounded_judgment_slots:[],acceptable_prior_states:['EXECUTION'],
      expected_result_states:['VERIFIED'],evidence_requirements:['verification-log'],stop_conditions:['auth-drift']}
   ]};
  await writeFile(path.join(recipes,id+'.json'),JSON.stringify(recipe));
  tranches.push({id,objective:'Safely implement '+id,verificationContractDigest,executionRecipeDigest:recipeDigest(recipe),
    allowedPaths:['src/**'],forbiddenPaths:['.env'],maxAttempts:3});
 }
 const plan={schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId:'signed-fixture-001',project:'sandbox',
  repository:bare,startSha,approvedBranch:'approved',model:'gpt-5.6-luna',reasoningEffort:'medium',
  maxExecutions:6,maxDurationSeconds:300,maxSessionDurationSeconds:30,maxProviderSpendUsd:0,
  permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,
  tranches,approval:{approverId:'operator',authorityRecord:'batch-approval-fixture',frozenDigest:''}};
 const {qualifySyntheticLivePlan}=await import('./launch-admission-fixture.js');
 await qualifySyntheticLivePlan(plan as any,root,source,execRoot);
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 process.env.GACM_BATCH_APPROVER_PUBLIC_KEY=publicKey.export({type:'spki',format:'pem'}).toString();
 const record={schema:'GACM_SIGNED_BATCH_APPROVAL_V1',status:'APPROVED',
  batchId:plan.batchId,authorityId:plan.approval.authorityRecord,
  approverId:plan.approval.approverId,frozenDigest:plan.approval.frozenDigest,expiresAt:'2099-01-01T00:00:00Z'};
 const signature=sign(null,Buffer.from(canonical(record)),privateKey).toString('base64');
 await writeFile(path.join(approvalDir,plan.approval.authorityRecord+'.json'),JSON.stringify({...record,signature}));
 const shortLived={...record,expiresAt:new Date(Date.now()+60_000).toISOString()};
 const shortSignature=sign(null,Buffer.from(canonical(shortLived)),privateKey).toString('base64');
 await writeFile(path.join(approvalDir,plan.approval.authorityRecord+'.json'),JSON.stringify({...shortLived,signature:shortSignature}));
 assert.equal((await verifyBatchApproval(plan as any,plan.approval.frozenDigest,new Date().toISOString())).status,'HOLD',
  'approval expiring inside the cumulative window must be rejected');
 await writeFile(path.join(approvalDir,plan.approval.authorityRecord+'.json'),JSON.stringify({...record,signature}));
 const state=await runApprovedBatch(plan as any,undefined,{freshOnly:true});
 assert.equal(state.phase,'COMPLETE',state.reason || 'NO_REASON');
 await assert.rejects(runApprovedBatch(plan as any,undefined,{freshOnly:true}),/SCHEDULER_EXISTING_BATCH_PROOF/);
 assert.equal(state.executionCount,4);
 assert.deepEqual(state.accepted.map(x=>x.trancheId),['T1','T2','T3']);
 assert.equal(state.attempts.T1,2);
 assert.equal(new Set(state.accepted.map(x=>x.workspaceId)).size,1);
 const worktree=state.accepted[0].workspaceId;
 for(let i=1;i<=3;i++)assert.equal(await readFile(path.join(worktree,'src','T'+i+'.txt'),'utf8'),'PASS');
 assert.equal(await command(source,'git',['rev-parse','HEAD']),startSha);
 // Simulate an orderly process exit after T2, with its accepted dirty candidate intact.
 // A fresh live-adapter instance must resume T3 without recreating its worktree.
 const checkpoint=structuredClone(state);
 checkpoint.phase='PENDING';
 checkpoint.trancheIndex=2;
 checkpoint.executionCount=3;
 checkpoint.accepted=state.accepted.slice(0,2);
 checkpoint.inFlight=null;
 checkpoint.lastCandidate={workspaceId:worktree,sourceSha:startSha,
   changeDigest:state.accepted[1].changeDigest,changedPaths:['src/T1.txt','src/T2.txt']};
 delete checkpoint.attempts.T3;
 await rm(path.join(worktree,'src','T3.txt'));
 await writeFile(path.join(proof,'BATCH-'+plan.batchId,'state',plan.batchId+'.json'),
   canonical(checkpoint));
 const resumed=await runApprovedBatch(plan as any);
 assert.equal(resumed.phase,'COMPLETE',resumed.reason||'resume must complete');
 assert.equal(resumed.executionCount,4,'resumed batch must not replay accepted T1/T2');
 assert.equal(resumed.accepted[2].workspaceId,worktree,'resumed T3 must use same dirty worktree');
 // Negative: same signed contracts, but executor writes an out-of-scope .env file.
 const negative=structuredClone(plan);
 negative.batchId='signed-fixture-002';
 negative.approval.authorityRecord='batch-approval-negative';
 await qualifySyntheticLivePlan(negative as any,root,source,execRoot);
 const badRecord={...record,batchId:negative.batchId,authorityId:negative.approval.authorityRecord,
   frozenDigest:negative.approval.frozenDigest};
 const badSignature=sign(null,Buffer.from(canonical(badRecord)),privateKey).toString('base64');
 await writeFile(path.join(approvalDir,negative.approval.authorityRecord+'.json'),
   JSON.stringify({...badRecord,signature:badSignature}));
 const stopped=await runApprovedBatch(negative as any);
 assert.equal(stopped.phase,'HOLD');
 assert.equal(stopped.trancheIndex,0);
 assert.match(stopped.reason||'',/TRANCHE_PATH_ESCAPED/);
 // Real child-process timeout must HOLD without consuming a repair attempt.
 const slow=structuredClone(plan);
 slow.batchId='signed-fixture-003';
 slow.approval.authorityRecord='batch-approval-timeout';
 const slowContract={schema:'GACM_BATCH_VERIFIER_V1',checks:[{id:'timeout-T1',executable:'node',args:['-e',"if(require('fs').existsSync('src/T1.txt'))setTimeout(()=>{},10000);else process.exit(1)"],timeoutSeconds:1}]};
 const slowDigest=sha(canonical(slowContract));
 const slowRecipe=JSON.parse(await readFile(path.join(recipes,'T1.json'),'utf8'));
 slowRecipe.steps[1].allowed_actions[0].parameter_constraints.exact.contractDigest=slowDigest;
 await writeFile(path.join(checks,'T1.json'),JSON.stringify(slowContract));
 await writeFile(path.join(recipes,'T1.json'),JSON.stringify(slowRecipe));
 slow.tranches[0].verificationContractDigest=slowDigest;
 slow.tranches[0].executionRecipeDigest=recipeDigest(slowRecipe);
 await qualifySyntheticLivePlan(slow as any,root,source,execRoot);
 const slowRecord={...record,batchId:slow.batchId,authorityId:slow.approval.authorityRecord,frozenDigest:slow.approval.frozenDigest};
 await writeFile(path.join(approvalDir,slow.approval.authorityRecord+'.json'),JSON.stringify({...slowRecord,signature:sign(null,Buffer.from(canonical(slowRecord)),privateKey).toString('base64')}));
 const slowState=await runApprovedBatch(slow as any,undefined,{freshOnly:true});
 assert.equal(slowState.phase,'HOLD',slowState.reason??'NO_REASON');
 assert.equal(slowState.reason,'VERIFIER_INFRASTRUCTURE_UNAVAILABLE:TIMEOUT');
 assert.equal(slowState.executionCount,1);assert.deepEqual(slowState.familyAttempts,{});
 assert.equal(slowState.accepted.length,0);
 }finally{
  for(const key of Object.keys(process.env))if(/^(GACM_|PRYSM_GACM_|GIT_CONFIG_)/i.test(key))delete process.env[key];
  Object.assign(process.env,inherited);
 }
});


test('snapshot preserves legitimate embedded-dot path components and rejects traversal aliases',async()=>{
 const {snapshot,assertSnapshotRelativePath}=await import('./batch-live.js');
 const root=await mkdtemp(path.join(os.tmpdir(),'gacm-snapshot-path-'));
 const names=['src/app/[...slug]/page.tsx','src/app/[[...parts]]/page.tsx','src/release..notes.ts'];
 try{
  await command(root,'git',['init']);
  await command(root,'git',['config','user.name','GACM Sandbox']);
  await command(root,'git',['config','user.email','gacm-fixture@example.invalid']);
  await writeFile(path.join(root,'baseline.txt'),'base');
  await command(root,'git',['add','.']);
  await command(root,'git',['commit','-m','base']);
  const head=await command(root,'git',['rev-parse','HEAD']);
  for(const n of names){await mkdir(path.dirname(path.join(root,n)),{recursive:true});await writeFile(path.join(root,n),n);}
  const a=await snapshot(root,head);
  assert.deepEqual(a.names,[...names].sort());
  assert.equal((await snapshot(root,head)).digest,a.digest);
  for(const n of names)assert.doesNotThrow(()=>assertSnapshotRelativePath(n));
  for(const n of ['../escape','src/../escape','/absolute','C:/absolute','C:relative','src\\..\\escape','src//file','src/./file','src/.. /escape','.git/config','src/.GIT/config','src/.git./config','src/file:stream','src/trailing.','src/trailing '])
   assert.throws(()=>assertSnapshotRelativePath(n),/UNSAFE_PATH/,n);
 }finally{await rm(root,{recursive:true,force:true});}
});
