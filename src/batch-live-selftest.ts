/** Actual live-adapter sandbox integration with simulated, zero-provider Codex. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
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
 // Simulated sandbox (Charter C probe): runs the command directly, no restriction.
 // Probe script: report a sandbox with child processes allowed; network inconclusive (no real connection in tests).
 "if(a[0]==='sandbox'&&a.some(x=>x.includes('GACM_SANDBOX_PROBE'))){console.log('GACM_SANDBOX_PROBE '+JSON.stringify({piped:'OK',ignored:'OK',network:'ERROR:SIMULATED'}));process.exit(0)}"+
 "if(a[0]==='sandbox'){const i=a.indexOf('--'),r=require('node:child_process').spawnSync(a[i+1],a.slice(i+2),{encoding:'utf8'});"+
 "process.stdout.write(r.stdout||'');process.stderr.write(r.stderr||'');process.exit(r.status??1)}"+
 // Simulated catalog (Charter F model verification).
 "if(a[0]==='debug'&&a[1]==='models'){console.log(JSON.stringify({models:[{slug:'gpt-5.6-luna',visibility:'list',supported_reasoning_levels:[{effort:'low'},{effort:'medium'},{effort:'high'}]},{slug:'gpt-5.6-terra',visibility:'hide',supported_reasoning_levels:[{effort:'medium'}]}]}));process.exit(0)}"+
 "if(a[0]!=='exec')process.exit(2);"+
 // A builder that could start helper agents would run models the owner did not sign for.
 "if(a[a.indexOf('agents.enabled=false')-1]!=='-c')process.exit(5);"+
 // Identity header as printed by the real Codex CLI (checked for every executor).
 "{const em=(a.find(x=>x.startsWith('model_reasoning_effort='))||'').match(/\"([a-z]+)\"/);"+
 "process.stderr.write('OpenAI Codex v0.0.0-fake\\n--------\\nworkdir: x\\nmodel: '+a[a.indexOf('-m')+1]+'\\nprovider: openai\\nreasoning effort: '+(em?em[1]:'?')+'\\n--------\\n');}"+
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
 const {PROJECTS,CODEX_CLI_JS}=await import('./config.js');
 assert.equal(CODEX_CLI_JS,fake,'SYNTHETIC_FIXTURE_EXECUTOR_IDENTITY_MISMATCH: refusing any real Codex dispatch');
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
 // Exercise the actual live verifier through the coordinator with a constructed
 // gate and synthetic builder receipt; no model or provider is called.
 const {LiveAdapters,snapshot,readCanonicalAuthority}=await import('./batch-live.js');
 const {ActionGate}=await import('./batch-action-gate.js');
 const {BatchCoordinator,JsonBatchStateStore}=await import('./batch-coordinator.js');
 const realAuthority=await readCanonicalAuthority(path.join(root,'authority','CANONICAL-AUTHORITY.md'));
 const sourceSnapshot=await snapshot(source,startSha);
 const heldProof=path.join(root,'authority-hold-tests');await mkdir(heldProof);
 for(const kind of ['authority','action'])for(let iteration=0;iteration<2;iteration++){
  const live=new LiveAdapters(plan as any,heldProof,checks,path.join(root,'authority','CANONICAL-AUTHORITY.md')) as any;
  live.worktree=source;live.batchStartedAt=new Date().toISOString();
  live.authority=kind==='authority'?{...realAuthority,digest:'0'.repeat(64)}:realAuthority;
  const recipe=JSON.parse(await readFile(path.join(recipes,'T1.json'),'utf8'));
  if(kind==='action')recipe.steps[1].allowed_actions[0].tools=['denied-verifier'];
  const gate=new ActionGate(recipe,'T1');
  gate.authorize({action_id:'builder',step_id:'execute',action_kind:'CODEX_EXECUTE',tool:'codex-cli',target:bare,
   parameters:{tranche:'T1',model:'gpt-5.6-luna',effort:'medium',attempt:1}});
  gate.recordResult('builder','EXECUTED',['fixture-builder']);live.gates.set('same-run',gate);
  const cand={workspaceId:source,sourceSha:startSha,changeDigest:sourceSnapshot.digest,changedPaths:[]};
  const adapters:any={verifyApproval:async(p:any,d:string)=>({status:'PASS',authorityId:p.approval.authorityRecord,digest:d}),
   preflight:async()=>{},execute:async()=>({runId:'same-run',candidate:cand,model:plan.model,effort:plan.reasoningEffort,status:'EXECUTED'}),
   verifyCandidateScope:async()=>{},verify:(p:any,t:any,r:any)=>live.verify(p,t,r)};
  const state=await new BatchCoordinator(adapters,new JsonBatchStateStore(await mkdtemp(path.join(root,'hold-state-')))).run(plan as any);
  assert.equal(state.reason,kind==='authority'?'VERIFIER_AUTHORITY_NOT_CURRENT':'VERIFIER_ACTION_NOT_AUTHORIZED');
  assert.equal(state.phase,'HOLD');assert.equal(state.accepted.length,0);assert.equal(state.outcomes?.[0]?.evidenceRefs?.length,1);
  await live.closeDependencyCache();
 }
 assert.equal((await readdir(heldProof)).filter(x=>x.startsWith('verifier-authority-hold-')).length,4);
 const {createOwnerApprovalExpiry,SIGNED_BATCH_EXPIRY_BUFFER_SECONDS,SIGNED_BATCH_HANDOFF_MARGIN_SECONDS,approvalCoversBatchWindow}=await import('./batch-live.js');
 const fixedNow=Date.now(),windowSeconds=plan.maxDurationSeconds;
 const buffered=createOwnerApprovalExpiry(windowSeconds,fixedNow,SIGNED_BATCH_EXPIRY_BUFFER_SECONDS);
 assert.ok(Date.parse(buffered)>fixedNow+(windowSeconds+SIGNED_BATCH_EXPIRY_BUFFER_SECONDS)*1000,
  'computed approval must outlive full execution duration plus 30-minute signing/startup buffer');
 assert.equal(approvalCoversBatchWindow(windowSeconds,buffered,new Date(fixedNow+SIGNED_BATCH_HANDOFF_MARGIN_SECONDS*1000).toISOString()),true,'computed handoff margin tolerates actual delayed launch');
 assert.equal(approvalCoversBatchWindow(windowSeconds,buffered,new Date(fixedNow+SIGNED_BATCH_HANDOFF_MARGIN_SECONDS*1000+1000).toISOString()),false,'mandatory expiry boundary remains strict');
 assert.equal(approvalCoversBatchWindow(windowSeconds,buffered,'bad-time'),false);
 assert.throws(()=>createOwnerApprovalExpiry(windowSeconds,fixedNow,SIGNED_BATCH_EXPIRY_BUFFER_SECONDS-1),
  /OWNER_APPROVAL_EXPIRY_BUFFER_TOO_SHORT/);
 assert.throws(()=>createOwnerApprovalExpiry(windowSeconds,fixedNow,undefined,
  new Date(fixedNow+(windowSeconds+SIGNED_BATCH_EXPIRY_BUFFER_SECONDS)*1000).toISOString()),
  /OWNER_APPROVAL_EXPIRY_MUST_COVER_BATCH_WINDOW_AND_STARTUP_BUFFER/);
 assert.doesNotThrow(()=>createOwnerApprovalExpiry(windowSeconds,fixedNow,undefined,
  new Date(fixedNow+(windowSeconds+SIGNED_BATCH_EXPIRY_BUFFER_SECONDS)*1000+1000).toISOString()));
 // A signed approval can cover admission and still be expired at resume.
 const priorStart=new Date(Date.now()-86400000).toISOString();
 const elapsedRecord={...record,expiresAt:new Date(Date.now()-1000).toISOString()};
 const elapsedSignature=sign(null,Buffer.from(canonical(elapsedRecord)),privateKey).toString('base64');
 await writeFile(path.join(approvalDir,plan.approval.authorityRecord+'.json'),JSON.stringify({...elapsedRecord,signature:elapsedSignature}));
 assert.equal(approvalCoversBatchWindow(plan.maxDurationSeconds,elapsedRecord.expiresAt,priorStart),true);
 assert.equal((await verifyBatchApproval(plan as any,plan.approval.frozenDigest,priorStart)).status,'HOLD');
 const shortLived={...record,expiresAt:new Date(Date.now()+60_000).toISOString()};
 const shortSignature=sign(null,Buffer.from(canonical(shortLived)),privateKey).toString('base64');
 await writeFile(path.join(approvalDir,plan.approval.authorityRecord+'.json'),JSON.stringify({...shortLived,signature:shortSignature}));
 assert.equal((await verifyBatchApproval(plan as any,plan.approval.frozenDigest,new Date().toISOString())).status,'HOLD',
  'approval expiring inside the cumulative window must be rejected');
 await assert.rejects(runApprovedBatch(plan as any),/FRESH_BATCH_APPROVAL_MISSING_STALE_OR_UNTRUSTED_NO_PROOF/);
 await assert.rejects(readFile(path.join(proof,'BATCH-'+plan.batchId,'frozen-plan.json')), {code:'ENOENT'});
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
 // Exercise the real readiness validator and live adapter on an already-started batch.
 const readinessFile=path.join(root,(plan as any).readinessProtocol.receiptPath);
 const freshReadiness=await readFile(readinessFile,'utf8');
 const expiredReadiness=JSON.parse(freshReadiness);
 expiredReadiness.createdAt=new Date(Date.now()-120000).toISOString();
 expiredReadiness.expiresAt=new Date(Date.now()-60000).toISOString();
 await writeFile(readinessFile,JSON.stringify(expiredReadiness));
 const blocked=await runApprovedBatch(plan as any);
 assert.equal(blocked.reason,'BLOCKED:READINESS_RECEIPT_INVALID');
 assert.equal(blocked.executionCount,3);assert.deepEqual(blocked.accepted.map(x=>x.trancheId),['T1','T2']);
 const {continuationReadinessCurrent}=await import('./batch-live.js');
 assert.equal(await continuationReadinessCurrent(plan as any),false);
 await writeFile(readinessFile,freshReadiness);
 assert.equal(await continuationReadinessCurrent(plan as any),true);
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
 const timeoutPrefix='VERIFIER_INFRASTRUCTURE_UNAVAILABLE:timeout-T1:TIMEOUT:Independent verifier receipt: ';
 assert.ok(slowState.reason?.startsWith(timeoutPrefix),slowState.reason??'NO_REASON');
 const timeoutRef=slowState.reason!.slice(timeoutPrefix.length).split('\n')[0];
 assert.equal(path.dirname(path.resolve(timeoutRef)),path.resolve(proof,'BATCH-'+slow.batchId));
 const timeoutEvidence=JSON.parse(await readFile(timeoutRef,'utf8'));
 assert.equal(timeoutEvidence.schema,'GACM_RELIABILITY_EVIDENCE_V1');
 assert.deepEqual(timeoutEvidence.check,slowContract.checks[0]);
 assert.equal(timeoutEvidence.termination,'TIMEOUT');assert.equal(timeoutEvidence.code,-1);
 assert.equal(timeoutEvidence.contract,slowDigest);assert.equal(timeoutEvidence.candidate,timeoutEvidence.after);
 assert.equal(slowState.executionCount,1);assert.deepEqual(slowState.familyAttempts,{});
 assert.equal(slowState.accepted.length,0);
 // Every run above left its errors behind. A repeat refuses fresh work both before signing and at dispatch.
 const {identifyError,repeatErrorDirectory,repeatedErrors}=await import('./repeat-errors.js');
 const {beginOwnerLaunchChecklist}=await import('./batch-live.js');
 const memory=repeatErrorDirectory(proof,'sandbox');
 const seen=await Promise.all((await readdir(memory)).map(async f=>JSON.parse(await readFile(path.join(memory,f),'utf8'))));
 assert.ok(seen.some(e=>e.runId===plan.batchId+'-T1-1'),'repaired T1 failure must be recorded');
 for(const id of [plan.batchId,negative.batchId,slow.batchId])assert.ok(seen.some(e=>e.batchId===id),id);
 assert.deepEqual(await repeatedErrors(proof,'sandbox'),[]);
 const next=structuredClone(slow);next.batchId='signed-fixture-004';next.approval.authorityRecord='batch-approval-repeat';
 await qualifySyntheticLivePlan(next as any,root,source,execRoot);
 const again={...seen.find(e=>e.batchId===negative.batchId),batchId:'signed-fixture-earlier'};
 await writeFile(path.join(memory,sha(identifyError('sandbox',again).occurrence)+'.json'),JSON.stringify(again));
 // The fixture commit is not a Charter commit, so its ledger is unavailable and the gate must fail closed.
 await assert.rejects(beginOwnerLaunchChecklist(next as any,root),/REPEAT_ERROR_LEDGER_UNAVAILABLE/);
 const nextRecord={...record,batchId:next.batchId,authorityId:next.approval.authorityRecord,frozenDigest:next.approval.frozenDigest};
 await writeFile(path.join(approvalDir,next.approval.authorityRecord+'.json'),JSON.stringify({...nextRecord,signature:sign(null,Buffer.from(canonical(nextRecord)),privateKey).toString('base64')}));
 await assert.rejects(runApprovedBatch(next as any),/REPEAT_ERROR_LEDGER_UNAVAILABLE/);
 await assert.rejects(readdir(path.join(proof,'BATCH-'+next.batchId)),{code:'ENOENT'});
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

test('C3.1 binds proof across restart, suppresses Node warnings and rejects other stderr in a real Git fixture',async()=>{
 const {controlFor,oracleLoader,recordBefore,readBefore,afterVerdict,expectedBefore}=await import('./cp03-control.js');
 const {canonical,frozenDigest}=await import('./batch-coordinator.js');
 const {snapshot,cp03VerifierEnvironment}=await import('./batch-live.js');
 const {spawnSync}=await import('node:child_process');
 const root=await mkdtemp(path.join(os.tmpdir(),'cp03-course-'));
 try{
  const w=path.join(root,'work'),proof=path.join(root,'proof'),file=path.join(root,'oracle.mjs');
  await mkdir(w);await mkdir(proof);
  await command(w,'git',['init','-q']);await command(w,'git',['config','user.email','fixture@example.invalid']);
  await command(w,'git',['config','user.name','fixture']);await writeFile(path.join(w,'value'),'red');
  await command(w,'git',['add','value']);await command(w,'git',['commit','-qm','start']);
  const startSha=await command(w,'git',['rev-parse','HEAD']);
  const source=[
   "import {readFileSync} from 'node:fs';const pass=readFileSync('value','utf8')==='green';",
   "process.emitWarning('CP03 fixture warning', 'DeprecationWarning');",
   "if(readFileSync('value','utf8')==='diagnostic') console.error('unexpected oracle diagnostic');",
   "const row={text:'expected',evidenceRefs:[]};const historical=['2.0.0','3.0.0','4.0.0'].flatMap(version=>['actual','reordered-decisions','no-commercial-decisions','multiple-opportunities'].map(control=>({version,control,same:true})));",
   "console.log(JSON.stringify({id:process.argv[2],pass,detail:{history:{pass:true,code:0,logHash:'0'.repeat(64)},historical,newVersion:pass?'5.0.0':'4.0.0',original:row,current:row,reversed:row,absent:row}}));process.exitCode=pass?0:1;"
  ].join('\n');
  await writeFile(file,source);
  const args=['--input-type=module','-e',oracleLoader,file,sha(source),'C3.1'];
  const run=async(env=cp03VerifierEnvironment())=>{const r=spawnSync(process.execPath,args,{cwd:w,env,encoding:'utf8',timeout:10000});
   return {code:r.status!,stdout:r.stdout,stderr:r.stderr};};
  const digest=async()=>(await snapshot(w,startSha)).digest;
  const warningsEnabled={...cp03VerifierEnvironment(),NODE_NO_WARNINGS:'0'};
  const red=await run();assert.equal(red.code,1,red.stderr);assert.equal(red.stderr,'');
  const c={id:'C3.1',executable:'node',args,timeoutSeconds:10,externalInputs:[{path:file,sha256:sha(source)}],
   expectedFailureSha256:sha(canonical(JSON.parse(red.stdout)))};
  const t={id:'correction',maxAttempts:1,verificationContractDigest:sha(canonical({checks:[c]})),executionRecipeDigest:sha('recipe')};
  const p:any={batchId:'cp03',project:'production-prysm',startSha,existingWorkspace:{bindingSha256:sha('workspace'),initialCandidateDigest:await digest()},
   projectAttachmentDigest:sha('attachment'),tranches:[t],readinessProtocol:{},maxProviderSpendUsd:0};
  assert.equal(controlFor(p,t as any,[c],root),c);
  assert.throws(()=>controlFor(p,t as any,[{...c,args:['-e','process.exit(1)']}],root),/CONTRACT_REQUIRED/);
  const b={p,t:t as any,c,proof};
  const rehearsal=await recordBefore(b,'QUALIFICATION',digest,run);
  await assert.rejects(readBefore(b,rehearsal.sha256),/BINDING_DRIFT/);
  const result=await recordBefore(b,'DISPATCH',digest,run);
  const restored=JSON.parse(JSON.stringify(b));assert.equal(await readBefore(restored,result.sha256),result.file);
  await assert.rejects(readBefore(restored),/MISSING/);
  const wrong=structuredClone(b);wrong.p.batchId='different';
  assert.notEqual(frozenDigest(wrong.p),frozenDigest(p));await assert.rejects(readBefore(wrong,result.sha256),/BINDING_DRIFT/);
  const altered=JSON.parse(red.stdout);altered.detail.history.pass=false;
  for(const r of [{...red,stdout:JSON.stringify(altered)},{...red,code:0},{...red,stderr:'SyntaxError'},{...red,stdout:'{"id":"C3.1","pass":false}'},{...red,termination:'TIMEOUT' as const}]){
   assert.equal(expectedBefore(c,r),false);assert.equal(afterVerdict(r),'HOLD');
  }
  assert.equal(afterVerdict(red),'FAIL');
  await writeFile(path.join(w,'value'),'green');
  const warned=await run(warningsEnabled);
  assert.equal(warned.code,0);assert.match(warned.stderr,/CP03 fixture warning/);
  assert.equal(afterVerdict(warned),'HOLD');
  const green=await run();assert.equal(green.stderr,'');assert.equal(afterVerdict(green),'PASS');assert.equal(expectedBefore(c,green),false);
  await writeFile(path.join(w,'value'),'diagnostic');
  const diagnostic=await run();assert.match(diagnostic.stderr,/unexpected oracle diagnostic/);
  assert.equal(afterVerdict(diagnostic),'HOLD');assert.equal(expectedBefore(c,diagnostic),false);
  await assert.rejects(recordBefore(b,'DISPATCH',digest,run),/CANDIDATE_DRIFT/);
  await writeFile(result.file,'{}');await assert.rejects(readBefore(b,result.sha256),/DIGEST_DRIFT/);
  await writeFile(file,source+'\n');await assert.rejects(recordBefore(b,'DISPATCH',digest,run),/EXTERNAL_INPUT_DRIFT/);
 }finally{await rm(root,{recursive:true,force:true});}
});

// Keep the pure receipt test after the fixture that binds the inert CLI; importing the adapter caches its config.
test('usage receipt re-entry is idempotent only for the exact durable operation',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'gacm-usage-receipt-'));
 try{
  const {writeUsageReceiptOnce}=await import('./batch-live.js');
  const file=path.join(root,'receipt.json');
  const receipt={schema:'GACM_CODEX_USAGE_V1' as const,planDigest:'a'.repeat(64),runId:'batch-T1-1',operationId:'b'.repeat(64),model:'gpt-5.6-luna',effort:'medium',dispatchAttempted:true as const,reportedTokens:null,tokenSource:'CLI_REPORTED_NOT_SUBSCRIPTION_BILLING' as const,maxExternalProviderSpendUsd:0};
  await writeUsageReceiptOnce(file,receipt);
  await writeUsageReceiptOnce(file,receipt);
  await writeFile(file,JSON.stringify({...receipt,operationId:'c'.repeat(64)}));
  await assert.rejects(writeUsageReceiptOnce(file,receipt),/USAGE_RECEIPT_IDENTITY_CONFLICT/);
 }finally{await rm(root,{recursive:true,force:true});}
});
