import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync,execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,writeFile,readdir,rm,realpath} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {canonical,frozenDigest,type BatchPlan} from './batch-coordinator.js';
import {objectiveFamilyId} from './objective-budget.js';
import {stageNativePreparation,assertNativePreparation} from './plan-preparation.js';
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
  await t.test('same logical verifier with CRLF byte drift is refused before review',async()=>{
   const c=structuredClone(contract);
   await refuse('crlf-drift',c,/TRANSITIVE_VERIFIER_INPUT_BASELINE_DRIFT/,
    ()=>writeFile(path.join(workspace,'check.mjs'),verifierBytes.replace(/\n/g,'\r\n')),
    ()=>writeFile(path.join(workspace,'check.mjs'),verifierBytes),true);
  });
  await t.test('candidate-authored verifier without Git baseline is refused before review',async()=>{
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
 }finally{await rm(temporary,{recursive:true,force:true});}
});
