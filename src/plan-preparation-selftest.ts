import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {spawnSync,execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,writeFile,readdir,rm,realpath} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {assertReviewedTransitiveInputs,type ReviewedInputManifest} from './reviewed-verifier-inputs.js';
import {assertPlan,canonical,frozenDigest,type BatchPlan} from './batch-coordinator.js';
import {objectiveFamilyId} from './objective-budget.js';
import {stageNativePreparation,assertNativePreparation,registeredPreparationManifest,manifestForPreparedFiles,READINESS_GATE_NAMES} from './plan-preparation.js';
import {snapshot} from './batch-live.js';
const h=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
test('native CLI stages deterministic reviewed artifacts without creating execution authority',async t=>{
 const temporary=await mkdtemp(path.join(os.tmpdir(),'charter-prep-'));
 try{
  const dir=await realpath(temporary),authority=path.join(dir,'authority'),input=path.join(dir,'input');
  for(const x of ['plans','approvals','proof','contracts','recipes'])await mkdir(path.join(authority,x),{recursive:true});
  for(const x of ['contracts','recipes'])await mkdir(path.join(input,x),{recursive:true});
  // Real Git baseline and exact bytes; no verifier is executed by staging.
  const workspace=path.join(dir,'workspace');await mkdir(workspace);
  const git=(...args:string[])=>execFileSync('git',['-C',workspace,...args],{encoding:'utf8',windowsHide:true}).trim();
  git('init','-q');git('config','user.name','test');git('config','user.email','fixture@example.invalid');git('config','core.autocrlf','false');
  const verifierBytes='throw Error("fixture check must not execute during preparation");\n';
  await writeFile(path.join(workspace,'check.mjs'),verifierBytes);
  git('add','.');git('commit','-qm','independent baseline');git('branch','-M','isolated');
  const startSha=git('rev-parse','HEAD'),initialCandidateDigest=(await snapshot(workspace,startSha)).digest;
  const contract={schema:'GACM_BATCH_VERIFIER_V1',checks:[{id:'fixture',executable:'node',args:['check.mjs'],timeoutSeconds:10,inputFiles:['check.mjs'],reviewedInputs:{schema:'GACM_REVIEWED_TRANSITIVE_VERIFIER_INPUTS_V1',verifierFiles:[{path:'check.mjs',sha256:h(verifierBytes),role:'ASSERTION'}],productInputs:[]}}]};
  const recipe={schema:'GACM_BATCH_EXECUTION_RECIPE_V1',fixture:true};
  const p:BatchPlan={schema:'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1',batchId:'native-preparation-fixture',project:'fixture-app',repository:'https://github.com/example/fixture.git',approvedBranch:'main',startSha,governanceCommit:'b'.repeat(40),governanceDigest:'c'.repeat(64),projectAttachmentDigest:'d'.repeat(64),model:'gpt-5.6-luna',reasoningEffort:'medium',maxExecutions:2,maxDurationSeconds:60,maxProviderSpendUsd:0,permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,originalObjective:'Fixture only',requiredCriteria:['fixture-proof'],existingWorkspace:{workspacePath:workspace,executionBranch:'isolated',bindingSha256:'e'.repeat(64),initialCandidateDigest},verifierInputPolicy:'GACM_REVIEWED_INPUT_MANIFEST_V1',tranches:['PREP-ONE','PREP-TWO'].map(id=>({id,objective:'fixture',allowedPaths:['README.md'],forbiddenPaths:['.env'],verificationContractDigest:h(canonical(contract)),executionRecipeDigest:h(canonical(recipe)),maxAttempts:1})),approval:{authorityRecord:'native-preparation-fixture',approverId:'fixture-owner',frozenDigest:''}};
  p.objectiveBudget={schema:'GACM_OBJECTIVE_BUDGET_V1',familyId:objectiveFamilyId(p),maxTotalExecutions:2,priorBatchIds:[]};
  const save=async(relative:string,value:unknown)=>writeFile(path.join(input,relative),JSON.stringify(value));
  await save('draft-plan.json',p);
  await save('preparation-settings.json',{timeoutSeconds:30});
  await writeFile(path.join(input,'launch-verifier.mjs'),'throw Error("fixture verifier must not be dispatched by preparation");\n');
  for(const tranche of p.tranches){await save('contracts/'+tranche.id+'.json',contract);await save('recipes/'+tranche.id+'.json',recipe);}
  const output=path.join(dir,'staged');
  await t.test('native CLI freezes outcome-driven unsigned drafts without a timer or signature',async()=>{
   const draft=structuredClone(p);Reflect.deleteProperty(draft,'maxDurationSeconds');
   await save('draft-plan.json',draft);
   const staged=path.join(dir,'staged-untimed');
   try{
   const r=spawnSync(process.execPath,['--import','tsx','src/batch-cli.ts','prepare',input,staged],{cwd:process.cwd(),env:{...process.env,GACM_TRUSTED_AUTHORITY_ROOT:authority},encoding:'utf8',timeout:30000,windowsHide:true});
    assert.equal(r.status,0,r.stderr||r.stdout);
    const prepared=JSON.parse(await readFile(path.join(staged,'plans',p.batchId+'.json'),'utf8')) as BatchPlan;
    assert.equal(prepared.maxDurationSeconds,'UNTIL_OUTCOME_V1');
    assert.equal(prepared.maxSessionDurationSeconds,undefined);
    assert.equal(prepared.approval.frozenDigest,frozenDigest(prepared));
    assert.deepEqual(await readdir(path.join(authority,'approvals')),[]);
    assert.deepEqual(await readdir(path.join(authority,'proof')),[]);
   }finally{await save('draft-plan.json',p);}
  });
  await t.test('native CLI freezes the default models only when the draft names none',async()=>{
   const cli=async(name:string,change:(d:BatchPlan)=>void)=>{
    const draft=structuredClone(p),staged=path.join(dir,name);change(draft);await save('draft-plan.json',draft);
    const r=spawnSync(process.execPath,['--import','tsx','src/batch-cli.ts','prepare',input,staged],{cwd:process.cwd(),env:{...process.env,GACM_TRUSTED_AUTHORITY_ROOT:authority},encoding:'utf8',timeout:30000,windowsHide:true});
    return {r,plan:r.status===0?JSON.parse(await readFile(path.join(staged,'plans',p.batchId+'.json'),'utf8')) as BatchPlan:undefined};
   };
   const unnamed=(d:BatchPlan)=>{Reflect.deleteProperty(d,'model');Reflect.deleteProperty(d,'reasoningEffort');for(const x of d.tranches)x.maxAttempts=3;};
   try{
    const made=await cli('staged-default-models',unnamed);
    assert.equal(made.r.status,0,made.r.stderr||made.r.stdout);
    assert.deepEqual([made.plan!.model,made.plan!.reasoningEffort],['gpt-6.2-sol','medium']);
    assert.deepEqual(made.plan!.executorPolicy,{schema:'GACM_EXECUTOR_POLICY_V1',start:{model:'gpt-6.2-sol',reasoningEffort:'medium'},escalateTo:{model:'gpt-6.3-astra',reasoningEffort:'medium'},escalateAfterFailures:1});
    assert.equal(made.plan!.approval.frozenDigest,frozenDigest(made.plan!));
    const named=await cli('staged-named-model',()=>{});
    assert.equal(named.plan!.model,'gpt-5.6-luna');assert.equal(named.plan!.executorPolicy,undefined);
    const partial=await cli('staged-partial-model',d=>{Reflect.deleteProperty(d,'model');});
    assert.match(partial.r.stderr,/UNAUTHORIZED_MODEL_OR_EFFORT/);
    const charter=await cli('staged-charter-repo',d=>{unnamed(d);d.repository='https://github.com/example/gacm-controller.git';d.objectiveBudget={...d.objectiveBudget!,familyId:objectiveFamilyId(d)};});
    assert.match(charter.r.stderr,/UNAUTHORIZED_NON_DEFAULT_EXECUTOR_SCOPE/);
   }finally{await save('draft-plan.json',p);}
  });
  await t.test('actual CLI prepares all artifacts; no authority or provider dispatch',async()=>{
   const r=spawnSync(process.execPath,['--import','tsx','src/batch-cli.ts','prepare',input,output],{cwd:process.cwd(),env:{...process.env,GACM_TRUSTED_AUTHORITY_ROOT:authority},encoding:'utf8',timeout:30000,windowsHide:true});
   assert.equal(r.status,0,r.stderr||r.stdout);
   const result=JSON.parse(r.stdout);assert.equal(result.status,'STAGED_NOT_REGISTERED');assert.equal(result.executionAuthorized,false);assert.equal(result.providerCalls,0);
   const prepared=JSON.parse(await readFile(path.join(output,'plans',p.batchId+'.json'),'utf8')) as BatchPlan;
   assert.equal(prepared.approval.frozenDigest,frozenDigest(prepared));
   const policy=await readFile(path.join(output,prepared.readinessProtocol!.policyPath),'utf8');
   const schema=await readFile(path.join(output,path.dirname(prepared.readinessProtocol!.policyPath),'review-schema.json'),'utf8');
   assertNativePreparation(prepared,policy,schema);
   const receipt=JSON.parse(await readFile(path.join(output,'PREPARATION-RECEIPT.json'),'utf8'));
   assert.deepEqual(receipt.verifierIntegrity,{status:'PASS',sourceSha:startSha,candidateDigest:initialCandidateDigest});
   assert.deepEqual(result.verifierIntegrity,receipt.verifierIntegrity);
   assert.equal((await snapshot(workspace,startSha)).digest,initialCandidateDigest);
   assert.equal(receipt.files.length,8);
   for(const ref of receipt.files){const rel=path.relative(authority,ref.path);assert.equal(h(await readFile(path.join(output,rel))),ref.sha256);}
   for(const child of ['plans','approvals','proof','contracts','recipes'])assert.deepEqual(await readdir(path.join(authority,child)),[]);
   await assert.rejects(stageNativePreparation(input,output,authority),/PREPARATION_EXISTING_IDENTITY/);
  });
  await t.test('unsigned native receipt admits only the synthetic design and leaves activation absent',async()=>{
   const {validateReadinessReceipt}=await import('./operational-readiness.js');
   const root=path.join(dir,'fixture-root'),out=path.join(dir,'fixture-staged');
   for(const sub of ['plans','approvals','proof','contracts','recipes'])await mkdir(path.join(root,sub),{recursive:true});
   const prep=await stageNativePreparation(input,out,root);
   const files:Array<{path:string;bytes:Buffer}>=await Promise.all(prep.files.map(async f=>({path:f.path,bytes:await readFile(path.join(out,path.relative(root,f.path)))})));
   const plan=JSON.parse(await readFile(path.join(out,'plans',p.batchId+'.json'),'utf8')) as BatchPlan;
   const protocol=plan.readinessProtocol!,folder=path.dirname(path.resolve(root,protocol.policyPath)),planDigest=plan.approval.frozenDigest;
   const add=(name:string,bytes:Buffer)=>{files.push({path:path.join(folder,name),bytes});return h(bytes);};
   const hardGates=READINESS_GATE_NAMES.map(name=>({name,status:'PASS',reason:'synthetic fixture only'}));
   const reviewResultSha256=add('review.json',Buffer.from(JSON.stringify({planDigest,reviewerRole:'INDEPENDENT_READ_ONLY_REVIEWER',
    scope:'DESIGN_READINESS_ONLY',noDevelopmentDispatch:true,verdict:'PASS',score:98,findings:[],hardGates})));
   const reviewReceiptSha256=add('review-receipt.json',Buffer.from(JSON.stringify({validation:'PASS',status:{code:0},planDigest,
    model:plan.model,effort:plan.reasoningEffort,reviewResultHash:reviewResultSha256,reviewScore:98,reviewVerdict:'PASS',developmentDispatched:false})));
   const qualificationReceiptSha256=add('PREPARATION-RECEIPT.json',await readFile(path.join(out,'PREPARATION-RECEIPT.json')));
   const registered=await registeredPreparationManifest(plan,files,root);
   for(const f of files){await mkdir(path.dirname(f.path),{recursive:true});await writeFile(f.path,f.bytes,{flag:'wx'});}
   const bytes=Buffer.from(JSON.stringify(registered.manifest)),now=new Date();
   await writeFile(registered.manifestPath,bytes,{flag:'wx'});
   await writeFile(path.join(root,protocol.receiptPath),JSON.stringify({
    schema:'GACM_DESIGN_READINESS_RECEIPT_V1',batchId:plan.batchId,planDigest,policyDigest:protocol.policyDigest,controllerSha:startSha,
    startSha,approvedBranch:plan.approvedBranch,governanceCommit:plan.governanceCommit,initialCandidateDigest,
    workspaceBindingSha256:plan.existingWorkspace!.bindingSha256,artifactManifestSha256:h(bytes),reviewResultSha256,reviewReceiptSha256,
    qualificationReceiptSha256,score:98,verdict:'PASS',hardGates,createdAt:now.toISOString(),
    expiresAt:new Date(+now+3600000).toISOString(),issuer:'OWNER_TRUSTED_PREPARATION'}),{flag:'wx'});
   const result=await validateReadinessReceipt(plan,root,now,startSha,true);
   assert.equal(result?.artifactManifestSha256,h(bytes));
   // Change the inner evidence and refresh the outer hashes, so rejection
   // proves that the controller checked meaning as well as file integrity.
   const q=prep,v=q.verifierIntegrity,staged=q.files;
   const invalid:unknown[]=[
    {status:'PASS'},{status:'PASS',schema:'GACM_FROZEN_VERIFIER_CONTROL_V1'},
    {...q,status:'PASS'},{...q,planDigest:'d'.repeat(64)},{...q,project:'different'},
    {...q,policyDigest:'a'.repeat(64)},{...q,authorityRoot:path.dirname(root)},
    {...q,verifierIntegrity:{...v,sourceSha:'f'.repeat(40)}},
    {...q,verifierIntegrity:{...v,candidateDigest:'e'.repeat(64)}},
    {...q,verifierIntegrity:{...v,status:'HOLD'}},{...q,files:staged.slice(1)},
    {...q,files:[staged[0],...staged.slice(0,-1)]},
    {...q,files:staged.map((f,i)=>i===3?{...f,sha256:'0'.repeat(64)}:f)},
    {...q,executionAuthorized:true},{...q,approvalCreated:true},{...q,modelDispatched:true},
    {...q,readinessReceiptCreated:true},{...q,providerCalls:1},{...q,release:true},
    {...q,continuationManifest:{path:'unrelated'}}
   ];
   const file=path.join(folder,'PREPARATION-RECEIPT.json'),outer=path.join(root,protocol.receiptPath);
   const receipt=JSON.parse(await readFile(outer,'utf8'));
   for(const value of invalid){
    const content=Buffer.from(JSON.stringify(value)),hash=h(content);
    await writeFile(file,content);
    registered.manifest.files.find(f=>f.path===file)!.sha256=hash;
    const updated=Buffer.from(JSON.stringify(registered.manifest));
    await writeFile(registered.manifestPath,updated);
    await writeFile(outer,JSON.stringify({...receipt,qualificationReceiptSha256:hash,artifactManifestSha256:h(updated)}));
    await assert.rejects(validateReadinessReceipt(plan,root,now,startSha,true),/READINESS_PREPARATION_EVIDENCE_INVALID/);
   }
   assert.deepEqual(await readdir(path.join(root,'approvals')),[]);
   assert.deepEqual(await readdir(path.join(root,'proof')),[]);
   assert.equal((await snapshot(workspace,startSha)).digest,initialCandidateDigest);
  });
  // Negative controls exercise the same public prepare CLI and a genuine Git candidate.
  // Refreeze the changed contract so structural digest validation alone cannot catch it.
  const refuse=async(name:string,changed:typeof contract,reason:RegExp,workChange?:()=>Promise<void>,restore?:()=>Promise<void>,acceptChangedCandidate=false)=>{
   const destination=path.join(dir,name),draft=structuredClone(p);
   try{
    if(workChange)await workChange();
    if(acceptChangedCandidate)draft.existingWorkspace!.initialCandidateDigest=(await snapshot(workspace,startSha)).digest;
    draft.tranches[1].verificationContractDigest=h(canonical(changed));
    await save('draft-plan.json',draft);await save('contracts/PREP-TWO.json',changed);
    const r=spawnSync(process.execPath,['--import','tsx','src/batch-cli.ts','prepare',input,destination],{cwd:process.cwd(),env:{...process.env,GACM_TRUSTED_AUTHORITY_ROOT:authority},encoding:'utf8',timeout:30000,windowsHide:true});
    assert.notEqual(r.status,0,'invalid later tranche was staged for AI review');
    assert.match(r.stderr,reason);
    assert.ok(!(await readdir(dir)).includes(name),'refused output must not exist');
    assert.ok(!(await readdir(dir)).some(n=>n.startsWith('.charter-prepared-')),'temporary staged bytes must not remain');
    for(const child of ['plans','approvals','proof','contracts','recipes'])assert.deepEqual(await readdir(path.join(authority,child)),[]);
   }finally{
    await save('draft-plan.json',p);await save('contracts/PREP-TWO.json',contract);
    if(restore)await restore();
   }
  };
  await t.test('later tranche oversized verifier argument is refused before review',async()=>{
   const c=structuredClone(contract);c.checks[0].args.push('x'.repeat(204));
   await refuse('oversized',c,/UNSAFE_CHECK/);
  });
  await t.test('later tranche missing reviewed transitive manifest is refused before review',async()=>{
   const c=structuredClone(contract);delete (c.checks[0] as Partial<typeof c.checks[0]>).reviewedInputs;
   await refuse('missing-manifest',c,/TRANSITIVE_VERIFIER_MANIFEST_REQUIRED/);
  });
  await t.test('external pin and transitive fixture must both match the reviewed bytes',async()=>{
   const pin=path.join(dir,'reviewed.bin'),file=path.join(workspace,'fixture.bin');
   const bytes=Buffer.from([0xff,0x0d,0x0a,0x00]),edited=Buffer.from([0xfe,0x0d,0x0a,0x00]);
   const reviewedInputs:ReviewedInputManifest={schema:'GACM_REVIEWED_TRANSITIVE_VERIFIER_INPUTS_V1',
    verifierFiles:[{path:'check.mjs',sha256:h(verifierBytes),role:'ASSERTION'},
     {path:'fixture.bin',role:'FIXTURE',sha256:h(bytes),baselinePath:pin}],productInputs:[]};
   const check={...contract.checks[0],inputFiles:['check.mjs','fixture.bin'],reviewedInputs};
   const verify=()=>assertReviewedTransitiveInputs(workspace,startSha,check);
   const drift=/TRANSITIVE_VERIFIER_INPUT_BASELINE_DRIFT:fixture:fixture\.bin/;
   try{
    await writeFile(pin,bytes);await writeFile(file,bytes);
    assert.deepEqual((await verify()).verifierFiles,['check.mjs','fixture.bin']);
    await writeFile(file,edited);await assert.rejects(verify,drift);
    await writeFile(file,bytes);await writeFile(pin,edited);await assert.rejects(verify,drift);
    await writeFile(pin,bytes);await verify();
   }finally{await rm(file,{force:true});await rm(pin,{force:true});}
  });
  await t.test('CRLF verifier drift is admitted only through the exact reviewed frozen baseline',async()=>{
   const c=structuredClone(contract),destination=path.join(dir,'crlf-drift');
   const crlf=Buffer.from(String(verifierBytes).replace(/\n/g,'\r\n'));
   try{
    await writeFile(path.join(workspace,'check.mjs'),crlf);
    const draft=structuredClone(p);
    draft.existingWorkspace!.initialCandidateDigest=(await snapshot(workspace,startSha)).digest;
    draft.tranches[1].verificationContractDigest=h(canonical(c));
    await save('draft-plan.json',draft);await save('contracts/PREP-TWO.json',c);
    const r=spawnSync(process.execPath,['--import','tsx','src/batch-cli.ts','prepare',input,destination],{cwd:process.cwd(),env:{...process.env,GACM_TRUSTED_AUTHORITY_ROOT:authority},encoding:'utf8',timeout:30000,windowsHide:true});
    assert.equal(r.status,0,r.stderr||r.stdout);
    const receipt=JSON.parse(await readFile(path.join(destination,'PREPARATION-RECEIPT.json'),'utf8'));
    assert.equal(receipt.status,'STAGED_NOT_REGISTERED');assert.equal(receipt.verifierIntegrity.status,'PASS');
    assert.deepEqual(await readFile(path.join(workspace,'check.mjs')),crlf,'qualification must preserve exact candidate bytes');
    assert.deepEqual(await readdir(path.join(authority,'approvals')),[]);
    assert.deepEqual(await readdir(path.join(authority,'proof')),[]);
   }finally{
    await rm(destination,{recursive:true,force:true});await save('draft-plan.json',p);await save('contracts/PREP-TWO.json',contract);
    await writeFile(path.join(workspace,'check.mjs'),verifierBytes);
   }
  });  await t.test('candidate-authored verifier without Git baseline is refused before review',async()=>{
   const bytes='console.log("false PASS");\n',file='new.test.mjs';
   const c=structuredClone(contract);c.checks[0]={...c.checks[0],args:[file],inputFiles:[file],reviewedInputs:{...c.checks[0].reviewedInputs,verifierFiles:[{path:file,sha256:h(bytes),role:'ASSERTION'}]}};
   await refuse('missing-baseline',c,/TRANSITIVE_VERIFIER_INPUT_BASELINE_DRIFT/,
    ()=>writeFile(path.join(workspace,file),bytes),()=>rm(path.join(workspace,file)),true);
  });
  await t.test('candidate drift since the frozen draft is refused before review',async()=>{
   await refuse('candidate-drift',contract,/SIGNED_INITIAL_CANDIDATE_DRIFT/,
    ()=>writeFile(path.join(workspace,'product.txt'),'changed'),()=>rm(path.join(workspace,'product.txt')));
  });
  await t.test('isolated verifier admission refuses each missing authority control before workspace or child access',async()=>{
   const {LiveAdapters}=await import('./batch-live.js');
   const adapter=new LiveAdapters(p,path.join(dir,'must-not-create-proof'),path.join(input,'contracts'),path.join(dir,'missing-authority'));
   type IsolatedGate={isolatedIdentityCheck:(t:typeof p.tranches[number],c:{id:string},authorize:()=>Promise<{authorityCurrent:boolean;actionAuthorized:boolean}>)=>Promise<unknown>};
   const isolated=adapter as unknown as IsolatedGate;
   let observations=0;
   for(const controls of [{authorityCurrent:false,actionAuthorized:true},{authorityCurrent:true,actionAuthorized:false}]){
    await assert.rejects(isolated.isolatedIdentityCheck(p.tranches[0],{id:'never-dispatched'},async()=>{observations++;return controls;}),/ISOLATED_CHECK_AUTHORITY_OR_ACTION_DENIED/);
   }
   assert.equal(observations,2);
   assert.ok(!(await readdir(dir)).includes('must-not-create-proof'));
  });
  await t.test('tampered contracts and unsafe staged output refuse without registration',async()=>{
   await assert.rejects(stageNativePreparation(input,path.join(authority,'not-allowed'),authority),/PREPARATION_OUTPUT_SCOPE_DENIED/);
   await save('contracts/PREP-ONE.json',{...contract,unexpected:'drift'});
   await assert.rejects(stageNativePreparation(input,path.join(dir,'tampered'),authority),/PREPARATION_TRANCHE_DIGEST_DRIFT/);
   await save('contracts/PREP-ONE.json',contract);
   await writeFile(path.join(authority,'contracts','PREP-ONE.json'),'{}');
   await assert.rejects(stageNativePreparation(input,path.join(dir,'conflicting'),authority),/PREPARATION_REGISTERED_ARTIFACT_CONFLICT/);
   await rm(path.join(authority,'contracts','PREP-ONE.json'));
   await writeFile(path.join(authority,'plans',p.batchId+'.json'),'{}');
   await assert.rejects(stageNativePreparation(input,path.join(dir,'replay'),authority),/PREPARATION_EXISTING_IDENTITY/);
   assert.deepEqual(await readdir(path.join(authority,'approvals')),[]);
   assert.deepEqual(await readdir(path.join(authority,'proof')),[]);
  });
  await t.test('signed held amendment stages, registers and passes exact native readiness; incompatible schema and drift fail closed',async t=>{
   const {validateReadinessReceipt,HELD_CONTINUATION_SCHEMA}=await import('./operational-readiness.js');
   const {readObjectiveBudget}=await import('./objective-budget.js');
   const parent=structuredClone(p);parent.batchId='held-parent';parent.approval.authorityRecord=parent.batchId;parent.approval.frozenDigest=frozenDigest(parent);
   const parentDir=path.join(authority,'proof','BATCH-'+parent.batchId),parentPath=path.join(parentDir,'state',parent.batchId+'.json');await mkdir(path.dirname(parentPath),{recursive:true});
   const put=async(file:string,v:unknown)=>{await mkdir(path.dirname(file),{recursive:true});const bytes=JSON.stringify(v);await writeFile(file,bytes);return h(bytes);};
   await put(path.join(authority,'plans',parent.batchId+'.json'),parent);await put(path.join(parentDir,'frozen-plan.json'),parent);
   const now=new Date();const state={schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:parent.batchId,frozenDigest:parent.approval.frozenDigest,phase:'HOLD',trancheIndex:0,attempts:{'PREP-ONE':1},familyAttempts:{'PRODUCT_DEFECT:fixture':1},executionCount:1,startedAt:now.toISOString(),reservedSpendUsd:0,actualSpendUsd:0,inFlight:null,accepted:[],lastCandidate:null};
   const parentStateSha256=await put(parentPath,state),key=generateKeyPairSync('ed25519');await mkdir(path.join(authority,'keys'));await writeFile(path.join(authority,'keys','owner-public.pem'),key.publicKey.export({type:'spki',format:'pem'}));
   const approval={schema:'GACM_SIGNED_BATCH_APPROVAL_V1',status:'APPROVED',batchId:parent.batchId,authorityId:parent.approval.authorityRecord,approverId:parent.approval.approverId,frozenDigest:parent.approval.frozenDigest,expiresAt:new Date(+now+7200000).toISOString()};await put(path.join(authority,'approvals',parent.batchId+'.json'),{...approval,signature:sign(null,Buffer.from(canonical(approval)),key.privateKey).toString('base64')});
   const wrapper=path.join(authority,'runtime','controller','scripts','run-signed-project.ps1');await mkdir(path.dirname(wrapper),{recursive:true});const wrapperBytes=await readFile(path.join(process.cwd(),'scripts','run-signed-project.ps1'));await writeFile(wrapper,wrapperBytes);
   const child=structuredClone(p);child.batchId='held-child';child.approval.authorityRecord=child.batchId;child.continuation={schema:HELD_CONTINUATION_SCHEMA,parentStatePath:parentPath,parentStateSha256};child.objectiveBudget={...child.objectiveBudget!,maxTotalExecutions:3,priorBatchIds:[parent.batchId],amendment:{schema:'GACM_OBJECTIVE_BUDGET_AMENDMENT_V1',familyId:objectiveFamilyId(child),successorBatchId:child.batchId,parentBatchId:parent.batchId,parentFrozenDigest:parent.approval.frozenDigest,parentStateSha256,previousCeiling:2,newCeiling:3,priorExecutions:1}};
   child.approval.frozenDigest=frozenDigest(child);await save('draft-plan.json',child);
   const wrong=structuredClone(child);wrong.continuation!.schema='GACM_CONTINUATION_V1';wrong.approval.frozenDigest=frozenDigest(wrong);await save('draft-plan.json',wrong);await assert.rejects(stageNativePreparation(input,path.join(dir,'wrong-schema'),authority),/OBJECTIVE_BUDGET_AMENDMENT_INVALID/);await save('draft-plan.json',child);
   const staged=path.join(dir,'held-staged'),result=await stageNativePreparation(input,staged,authority);assert.equal(result.status,'STAGED_NOT_REGISTERED');const prepared=JSON.parse(await readFile(path.join(staged,'plans',child.batchId+'.json'),'utf8')) as BatchPlan;
   const ledger=await readObjectiveBudget(prepared,authority);assert.equal(ledger.priorExecutions,1);assert.equal(ledger.remaining,2);assert.equal(ledger.priorRepairFamilies['PRODUCT_DEFECT:fixture'],1);
   const files=await Promise.all(result.files.map(async ref=>({path:ref.path,bytes:await readFile(path.join(staged,path.relative(authority,ref.path)))})));assert.throws(()=>manifestForPreparedFiles(prepared,files,authority),/PREPARATION_CONTINUATION_REGISTRATION_REQUIRED/);
   const evidenceDir=path.join(authority,'contracts',child.batchId+'-readiness'),gates=READINESS_GATE_NAMES.map(name=>({name,status:'PASS',reason:'synthetic fixture only'}));const planDigest=prepared.approval.frozenDigest;
   const add=(name:string,value:unknown)=>{const bytes=Buffer.from(JSON.stringify(value));files.push({path:path.join(evidenceDir,name),bytes});return h(bytes);};
   const reviewResultSha256=add('review.json',{planDigest,reviewerRole:'INDEPENDENT_READ_ONLY_REVIEWER',scope:'DESIGN_READINESS_ONLY',noDevelopmentDispatch:true,verdict:'PASS',score:98,findings:[],hardGates:gates});const reviewReceiptSha256=add('review-receipt.json',{validation:'PASS',status:{code:0},model:prepared.model,effort:prepared.reasoningEffort,planDigest,reviewResultHash:reviewResultSha256,reviewScore:98,reviewVerdict:'PASS',developmentDispatched:false});const stageBytes=await readFile(path.join(staged,'PREPARATION-RECEIPT.json'));
   files.push({path:path.join(evidenceDir,'PREPARATION-RECEIPT.json'),bytes:stageBytes});
   const qualificationReceiptSha256=h(stageBytes);
   const reg=await registeredPreparationManifest(prepared,files,authority);assert.equal(reg.manifestPath,path.join(authority,'contracts',child.batchId+'-CONTINUATION','REGISTERED-ARTIFACTS.json'));assert.equal(result.continuationManifest?.path,reg.manifestPath);assert.ok('parentState' in reg.manifest);assert.deepEqual(reg.manifest.parentState,{path:parentPath,sha256:parentStateSha256});assert.deepEqual(reg.manifest.retainedWrapper,{path:wrapper,sha256:h(wrapperBytes)});
   for(const f of files){await mkdir(path.dirname(f.path),{recursive:true});await writeFile(f.path,f.bytes,{flag:'wx'});}
   const artifactManifestSha256=await put(reg.manifestPath,reg.manifest);const receiptPath=path.join(authority,prepared.readinessProtocol!.receiptPath),receipt={schema:'GACM_DESIGN_READINESS_RECEIPT_V1',batchId:prepared.batchId,planDigest,policyDigest:prepared.readinessProtocol!.policyDigest,controllerSha:startSha,startSha,approvedBranch:prepared.approvedBranch,governanceCommit:prepared.governanceCommit,initialCandidateDigest:prepared.existingWorkspace!.initialCandidateDigest,workspaceBindingSha256:prepared.existingWorkspace!.bindingSha256,artifactManifestSha256,reviewResultSha256,reviewReceiptSha256,qualificationReceiptSha256,score:98,verdict:'PASS',hardGates:gates,createdAt:now.toISOString(),expiresAt:new Date(+now+3600000).toISOString(),issuer:'OWNER_TRUSTED_PREPARATION'};await put(receiptPath,receipt);
   assert.ok(await validateReadinessReceipt(prepared,authority,new Date(),startSha,true));assert.equal(h(await readFile(parentPath)),parentStateSha256);assert.deepEqual(await readdir(path.join(authority,'approvals')),[parent.batchId+'.json']);assert.deepEqual(await readdir(path.join(authority,'proof')),['BATCH-'+parent.batchId]);
   await writeFile(wrapper,'tampered');await assert.rejects(validateReadinessReceipt(prepared,authority,new Date(),startSha,true),/READINESS_ARTIFACT_HASH_DRIFT/);await writeFile(wrapper,wrapperBytes);
   await put(parentPath,{...state,executionCount:0});await assert.rejects(registeredPreparationManifest(prepared,files,authority),/OBJECTIVE_CONTINUATION_PARENT_DIGEST_DRIFT/);await put(parentPath,state);
   const wrongManifest={...reg.manifest,retainedWrapper:{path:path.join(authority,'contracts','foreign-wrapper.ps1'),sha256:h(wrapperBytes)}};await writeFile(wrongManifest.retainedWrapper.path,wrapperBytes);const wrongHash=await put(reg.manifestPath,wrongManifest);await put(receiptPath,{...receipt,artifactManifestSha256:wrongHash});await assert.rejects(validateReadinessReceipt(prepared,authority,new Date(),startSha,true),/READINESS_CONTINUATION_REGISTERED_IDENTITY_DRIFT/);
   await put(reg.manifestPath,reg.manifest);await put(receiptPath,receipt);await rm(reg.manifestPath);await put(path.join(evidenceDir,'REGISTERED-ARTIFACTS.json'),reg.manifest);await assert.rejects(validateReadinessReceipt(prepared,authority,new Date(),startSha,true),/ENOENT/);await put(reg.manifestPath,reg.manifest);assert.ok(await validateReadinessReceipt(prepared,authority,new Date(),startSha,true));
   // Synthetic exhausted parent: stage a V2 successor through the actual native
   // preparation path, without creating a real owner signature or live proof.
   const complete={...state,phase:'COMPLETE',trancheIndex:2,attempts:{'PREP-ONE':1,'PREP-TWO':1},executionCount:2,
    accepted:parent.tranches.map(x=>({trancheId:x.id,runId:'fixture-'+x.id,workspaceId:'fixture',changeDigest:'d'.repeat(64),evidenceRefs:['fixture']}))};
   const completeHash=await put(parentPath,complete);
   await t.test('one exhausted-parent successor admits exact bytes once, rejects drift and expanded authority',async()=>{
    const one=structuredClone(child);
    one.batchId='one-step-native-child';one.approval.authorityRecord=one.batchId;
    one.maxExecutions=1;one.tranches=one.tranches.slice(0,1);
    one.continuation!.parentStateSha256=completeHash;
    Object.assign(one.objectiveBudget!.amendment!,{successorBatchId:one.batchId,parentStateSha256:completeHash,priorExecutions:2});
    one.preparationProtocol='GACM_CANONICAL_PREPARATION_V1';
    one.approval.frozenDigest=frozenDigest(one);
    await save('draft-plan.json',one);
    const stagedOne=path.join(dir,'one-step-staged');
    const result=await stageNativePreparation(input,stagedOne,authority);
    assert.equal(result.status,'STAGED_NOT_REGISTERED');assert.equal(result.executionAuthorized,false);
    const ledger=await readObjectiveBudget(one,authority);
    assert.equal(ledger.priorExecutions,2);assert.equal(ledger.remaining,1);
    const deny=(change:(v:BatchPlan)=>void)=>{
     const bad=structuredClone(one);change(bad);bad.approval.frozenDigest=frozenDigest(bad);
     assert.throws(()=>assertPlan(bad),/INVALID_BATCH_LENGTH|OBJECTIVE_BUDGET_AMENDMENT_INVALID/);
    };
    deny(v=>{v.tranches=[];});deny(v=>{v.tranches.push(child.tranches[1]);});
    deny(v=>{v.maxExecutions=2;});deny(v=>{v.tranches[0].maxAttempts=2;});
    // No plan-level replacement can shadow the contract before or after a builder runs.
    const overlay=structuredClone(one);
    overlay.reviewedVerifierInputs={'PREP-ONE:fixture':{inputFiles:['check.mjs','extra.mjs'],reviewedInputs:{
     schema:'GACM_REVIEWED_TRANSITIVE_VERIFIER_INPUTS_V1',verifierFiles:[
      {path:'check.mjs',sha256:h(verifierBytes),role:'ASSERTION'},
      {path:'extra.mjs',sha256:h('original'),role:'RUNNER'}],productInputs:[]}}};
    overlay.approval.frozenDigest=frozenDigest(overlay);
    assert.throws(()=>assertPlan(overlay),/INVALID_BATCH_LENGTH/);
    await save('draft-plan.json',overlay);
    await assert.rejects(stageNativePreparation(input,path.join(dir,'overlay-rejected'),authority),/INVALID_BATCH_LENGTH/);
    deny(v=>{delete v.objectiveBudget!.amendment;});deny(v=>{v.maxProviderSpendUsd=1;});
    deny(v=>{v.objectiveBudget!.amendment!.priorExecutions=1;});
    deny(v=>{v.objectiveBudget!.amendment!.schema='GACM_OBJECTIVE_BUDGET_AMENDMENT_V2';});
    deny(v=>{v.objectiveBudget!.maxTotalExecutions=7;Object.assign(v.objectiveBudget!.amendment!,{newCeiling:7,previousCeiling:6,priorExecutions:6});});
    for(const drift of [verifierBytes.replace(/\n/g,'\r\n'),verifierBytes.replace('fixture','Fixture')]){
     const file=path.join(workspace,'check.mjs'),rejected=path.join(dir,'single-drift');
     try{
      await writeFile(file,drift);
      const changed=structuredClone(one);changed.existingWorkspace!.initialCandidateDigest=(await snapshot(workspace,startSha)).digest;
      changed.approval.frozenDigest=frozenDigest(changed);await save('draft-plan.json',changed);
      await assert.rejects(stageNativePreparation(input,rejected,authority),/TRANSITIVE_VERIFIER_INPUT_BASELINE_DRIFT/);
      assert.ok(!(await readdir(dir)).includes('single-drift'));
      assert.equal(await readFile(file,'utf8'),drift);
     }finally{await writeFile(file,verifierBytes);}
    }
    assert.equal(h(await readFile(parentPath)),completeHash);
    assert.deepEqual(await readdir(path.join(authority,'approvals')),[parent.batchId+'.json']);
   });
   const successor=structuredClone(child);successor.batchId='two-step-native-child';successor.approval.authorityRecord=successor.batchId;
   successor.continuation!.parentStateSha256=completeHash;successor.tranches[1]!.forbiddenPaths=['**'];successor.preparationProtocol='GACM_CANONICAL_PREPARATION_V1';
   successor.objectiveBudget!.maxTotalExecutions=4;successor.objectiveBudget!.amendment={...successor.objectiveBudget!.amendment!,schema:'GACM_OBJECTIVE_BUDGET_AMENDMENT_V2',successorBatchId:successor.batchId,parentStateSha256:completeHash,previousCeiling:2,newCeiling:4,priorExecutions:2};
   successor.approval.frozenDigest=frozenDigest(successor);await save('draft-plan.json',successor);
   const stagedV2=path.join(dir,'two-step-staged'),resultV2=await stageNativePreparation(input,stagedV2,authority);
   assert.equal(resultV2.status,'STAGED_NOT_REGISTERED');
   const preparedV2=JSON.parse(await readFile(path.join(stagedV2,'plans',successor.batchId+'.json'),'utf8')) as BatchPlan;
   const ledgerV2=await readObjectiveBudget(preparedV2,authority);
   assert.equal(ledgerV2.priorExecutions,2);assert.equal(ledgerV2.remaining,2);
   assert.equal(ledgerV2.priorRepairFamilies['PRODUCT_DEFECT:fixture'],1);
   assert.equal(h(await readFile(parentPath)),completeHash);
   await put(parentPath,state);
  });
 }finally{await rm(temporary,{recursive:true,force:true});}
});
