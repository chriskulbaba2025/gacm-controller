import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, readFile, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readinessPlanDigest, validateReadinessReceipt, type ReadinessPlan } from "./operational-readiness.js";
const sha=(v:Buffer|string)=>createHash("sha256").update(v).digest("hex");
function stable(v:any):string{return Array.isArray(v)?'['+v.map(stable).join(',')+']':v!==null&&typeof v==='object'?'{'+Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>JSON.stringify(k)+':'+stable(x)).join(',')+'}':JSON.stringify(v);}
const gateNames=["exact source authority","immutable independent verifier","no privileged candidate regression","adequate real integration acceptance coverage","bounded safe recovery","feasible execution budget","unchanged authorizations","separate genuine native post-candidate qualification before activation"];
async function fixture(continuation=false){
 const root=await mkdtemp(path.join(os.tmpdir(),"gacm-release-admission-")),id="release-admission-fixture",refs:Array<{path:string;sha256:string}>=[];
 async function put(rel:string,v:unknown,listed=true){const f=path.join(root,rel),bytes=JSON.stringify(v);await mkdir(path.dirname(f),{recursive:true});await writeFile(f,bytes);if(listed)refs.push({path:f,sha256:sha(bytes)});return sha(bytes);}
 const policyRel="contracts/shared/V6-READINESS-PROTOCOL.json",policyDigest=await put(policyRel,{schema:"GACM_DESIGN_READINESS_PROTOCOL_V1"});
 const tranches=[];for(const id of ["T1","T2"]){
  const contract={schema:"GACM_BATCH_VERIFIER_V1",checks:[{id:id+"-check",executable:"node",args:["-e","process.exit(0)"],timeoutSeconds:30}]};
  const recipe={schema:"GACM_EXECUTION_RECIPE_V1",recipe_id:id+"-recipe",version:"1",state:"FROZEN",work_unit_id:id,mutation_policy:"GOVERNED_REFREEZE_REQUIRED",steps:[]};
  await put("contracts/"+id+".json",contract);await put("recipes/"+id+".json",recipe);
  tranches.push({id,objective:"fixture "+id,verificationContractDigest:sha(stable(contract)),executionRecipeDigest:sha(stable(recipe)),maxAttempts:1,allowedPaths:["src/**"],forbiddenPaths:[".env"]});
 }
 const p:ReadinessPlan={schema:"GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1",batchId:id,project:"fixture",repository:"https://github.com/example/fixture.git",startSha:"a".repeat(40),approvedBranch:"main",originalObjective:"frozen fixture objective",requiredCriteria:["T1","T2"],model:"gpt-5.6-luna",reasoningEffort:"medium",maxExecutions:2,maxDurationSeconds:60,maxProviderSpendUsd:0,permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,tranches,approval:{authorityRecord:"fixture-owner",approverId:"owner",frozenDigest:""},readinessProtocol:{schema:"GACM_DESIGN_READINESS_PROTOCOL_V1",policyDigest,receiptPath:"plans/"+id+".readiness.json",policyPath:policyRel,minimumIndependentScore:97}};
 let parentState:any,retainedWrapper:any;
 if(continuation){
  const parentRel="proof/BATCH-parent/state/parent.json",h=await put(parentRel,{phase:"HOLD",accepted:[{trancheId:"accepted",changeDigest:"e".repeat(64)}]},false);parentState={path:path.join(root,parentRel),sha256:h};
  const wrapperRel="contracts/shared/wrapper.json",wh=await put(wrapperRel,{fixture:true},false);retainedWrapper={path:path.join(root,wrapperRel),sha256:wh};
  p.continuation={schema:"GACM_HELD_BATCH_CONTINUATION_V1",parentStatePath:parentState.path,parentStateSha256:h};
 }
 p.approval.frozenDigest=readinessPlanDigest(p);await put("plans/"+id+".json",p);
 const hardGates=gateNames.map(name=>({name,status:"PASS",reason:"controlled fixture"}));
 const review={planDigest:p.approval.frozenDigest,reviewerRole:"INDEPENDENT_READ_ONLY_REVIEWER",scope:"DESIGN_READINESS_ONLY",noDevelopmentDispatch:true,score:98,verdict:"PASS",findings:[],hardGates};
 const reviewResultSha256=await put("contracts/review.json",review),reviewReceiptSha256=await put("contracts/review-receipt.json",{validation:"PASS",status:{code:0},model:p.model,effort:p.reasoningEffort,planDigest:p.approval.frozenDigest,reviewResultHash:reviewResultSha256,reviewScore:98,reviewVerdict:"PASS",developmentDispatched:false}),qualificationReceiptSha256=await put("contracts/qualification.json",{status:"PASS"});
 const manifest={schema:"GACM_REGISTERED_READINESS_ARTIFACTS_V1",batchId:id,planDigest:p.approval.frozenDigest,files:refs,...(continuation?{parentState,retainedWrapper}:{})};
 const manifestRel=continuation?"contracts/"+id+"-CONTINUATION/REGISTERED-ARTIFACTS.json":"contracts/shared/REGISTERED-ARTIFACTS.json";
 const artifactManifestSha256=await put(manifestRel,manifest,false);
 // A continuation must never accidentally consume the original shared-policy manifest.
 if(continuation)await put("contracts/shared/REGISTERED-ARTIFACTS.json",{schema:manifest.schema,batchId:"parent"},false);
 const now=new Date(),receipt={schema:"GACM_DESIGN_READINESS_RECEIPT_V1",batchId:id,planDigest:p.approval.frozenDigest,policyDigest,controllerSha:p.startSha,approvedBranch:p.approvedBranch,startSha:p.startSha,reviewResultSha256,reviewReceiptSha256,qualificationReceiptSha256,artifactManifestSha256,score:98,verdict:"PASS",hardGates,createdAt:new Date(now.getTime()-1000).toISOString(),expiresAt:new Date(now.getTime()+60000).toISOString(),issuer:"OWNER_TRUSTED_PREPARATION"};
 const receiptRel=p.readinessProtocol!.receiptPath;await put(receiptRel,receipt,false);
 return {root,p,receipt,now,put,manifest,manifestRel,receiptRel};
}
test("registered original and continuation share policy but resolve their exact batch manifest",async()=>{
 for(const continuation of [false,true]){const f=await fixture(continuation);try{await validateReadinessReceipt(f.p,f.root,f.now,f.p.startSha);}finally{await rm(f.root,{recursive:true,force:true});}}
});
test("readiness rejects changed objective, missing gate, invalid or expired timestamp, wrong controller and altered artifact",async()=>{
 const f=await fixture(true);
 try{
  await assert.rejects(()=>validateReadinessReceipt({...f.p,originalObjective:"changed"},f.root,f.now),/READINESS_PLAN_IDENTITY_INVALID/);
  await assert.rejects(()=>validateReadinessReceipt(f.p,f.root,f.now,"b".repeat(40)),/READINESS_RECEIPT_INVALID/);
  for(const patch of [{hardGates:[]},{hardGates:f.receipt.hardGates.slice(1)},{createdAt:"not-a-date"},{expiresAt:new Date(f.now.getTime()-1).toISOString()},{score:101}]){
   await f.put(f.receiptRel,{...f.receipt,...patch},false);await assert.rejects(()=>validateReadinessReceipt(f.p,f.root,f.now),/READINESS_RECEIPT_INVALID/);
  }
  await f.put(f.receiptRel,f.receipt,false);
  await f.put("contracts/T1.json",{tampered:true},false);await assert.rejects(()=>validateReadinessReceipt(f.p,f.root,f.now),/READINESS_ARTIFACT_HASH_DRIFT/);
 }finally{await rm(f.root,{recursive:true,force:true});}
});
test("readiness rejects wrong continuation manifest rather than falling back to shared policy manifest",async()=>{
 const f=await fixture(true);
 try{await f.put(f.manifestRel,{...f.manifest,batchId:"wrong"},false);await assert.rejects(()=>validateReadinessReceipt(f.p,f.root,f.now),/READINESS_ARTIFACT_MANIFEST_DRIFT/);}
 finally{await rm(f.root,{recursive:true,force:true});}
});
test('continuation receipt that expires before resume is rejected',async()=>{
 const f=await fixture(true);try{await validateReadinessReceipt(f.p,f.root,f.now);await assert.rejects(()=>validateReadinessReceipt(f.p,f.root,new Date(Date.parse(f.receipt.expiresAt)+1)),/READINESS_RECEIPT_INVALID/);}finally{await rm(f.root,{recursive:true,force:true});}
});
test('continuation accepts a refreshed valid readiness receipt',async()=>{
 const f=await fixture(true);try{const resume=new Date(Date.parse(f.receipt.expiresAt)+1000);const refreshed={...f.receipt,createdAt:new Date(resume.getTime()-1000).toISOString(),expiresAt:new Date(resume.getTime()+60000).toISOString()};await f.put(f.receiptRel,refreshed,false);await validateReadinessReceipt(f.p,f.root,resume);}finally{await rm(f.root,{recursive:true,force:true});}
});

test('historical status-only records retain their reviewed path and prior checkpoints',async()=>{
 for(const continuation of [false,true]){
  const f=await fixture(continuation);
  try{
   const parent=f.manifest.parentState;
   assert.equal(f.p.preparationProtocol,undefined);
   assert.equal(f.p.existingWorkspace,undefined);
   await validateReadinessReceipt(f.p,f.root,f.now,f.p.startSha);
   await assert.rejects(validateReadinessReceipt(f.p,f.root,f.now,f.p.startSha,true),/EXECUTABLE_LAUNCH_CHECKLIST_REQUIRED/);
   for(const value of [{status:'HOLD'},{status:'PASS',schema:'GACM_FROZEN_VERIFIER_CONTROL_V1'}]){
    const digest=await f.put('contracts/qualification.json',value,false);
    f.manifest.files.find(x=>x.path===path.join(f.root,'contracts/qualification.json'))!.sha256=digest;
    const manifest=await f.put(f.manifestRel,f.manifest,false);
    await f.put(f.receiptRel,{...f.receipt,qualificationReceiptSha256:digest,artifactManifestSha256:manifest},false);
    await assert.rejects(validateReadinessReceipt(f.p,f.root,f.now),/READINESS_INDEPENDENT_EVIDENCE_INVALID/);
   }
   if(continuation)assert.equal(sha(await readFile(parent.path)),parent.sha256);
  }finally{await rm(f.root,{recursive:true,force:true});}
 }
});

test('the independent native control belongs to the exact check and candidate',async()=>{
 const {assertFrozenQualification}=await import('./batch-live.js');
 const check={id:'verify',executable:'node' as const,args:['check.mjs'],timeoutSeconds:60};
 const source='a'.repeat(40),candidate='b'.repeat(64);
 const control={schema:'GACM_FROZEN_VERIFIER_CONTROL_V1',trancheId:'T1',check,baselineSha:source,candidate,
  status:'PASS',code:0,termination:null,restored:true,isolated:true,dependencyChanged:false};
 const verify=(x:unknown)=>assertFrozenQualification(x,'T1',check,source,candidate);
 verify(control);
 for(const patch of [{schema:'GACM_UNSIGNED_PREPARATION_STAGE_V1'},{schema:'GACM_EXECUTABLE_LAUNCH_RECEIPT_V1'},
  {status:'HOLD'},{trancheId:'T2'},{check:{...check,args:[]}},{candidate:'c'.repeat(64)},
  {baselineSha:'f'.repeat(40)},{code:1},{termination:'TIMEOUT'},{restored:false},{isolated:false},{dependencyChanged:true}])
  assert.throws(()=>verify({...control,...patch}),/FROZEN_QUALIFICATION_EVIDENCE_INVALID/);
});

test('terminal acceptance needs current independent evidence for every frozen criterion',async()=>{
 const {terminalReliabilityAcceptance:accept}=await import('./batch-coordinator.js');
 const f=await fixture();
 try{
  const p={...f.p,preparationProtocol:'GACM_CANONICAL_PREPARATION_V1'} as import('./batch-coordinator.js').BatchPlan;
  const t=p.tranches.at(-1)!,candidate={workspaceId:'fixture',sourceSha:p.startSha,changeDigest:'e'.repeat(64),changedPaths:['src/test']};
  const v:import('./batch-coordinator.js').VerificationReceipt={
   issuerRole:'INDEPENDENT_VERIFIER',status:'PASS',authorityCurrent:true,receiptValid:true,runId:'run-2',
   changeDigest:candidate.changeDigest,receiptCandidateDigest:candidate.changeDigest,contractDigest:t.verificationContractDigest,
   receiptObjectiveId:p.originalObjective,objectiveId:p.originalObjective,evidenceRefs:['synthetic-control'],criteria:{T2:'PASS'}};
  const prior={T1:'PASS'};
  assert.equal(accept(p,t,v,candidate,prior),true);
  assert.equal(accept(p,t,v,candidate,{}),false);
  assert.equal(accept(p,t,v,candidate,{T1:'FAIL'}),false);
  assert.equal(accept(p,t,v,candidate,{...prior,T2:'FAIL'}),false);
  assert.equal(accept(p,t,v,{...candidate,sourceSha:'f'.repeat(40)},prior),false);
  for(const patch of [{status:'HOLD' as const},{receiptValid:false},{authorityCurrent:false},{evidenceRefs:[]},{evidenceRefs:['']},
   {issuerRole:'BUILDER'},{receiptObjectiveId:'old'},{receiptCandidateDigest:'c'.repeat(64)},
   {changeDigest:'a'.repeat(64)},{contractDigest:'b'.repeat(64)},{criteria:{T2:'FAIL'}}])
   assert.equal(accept(p,t,{...v,...patch},candidate,prior),false);
  await assert.rejects(access(path.join(f.root,'approvals')));
  await assert.rejects(access(path.join(f.root,'proof')));
 }finally{await rm(f.root,{recursive:true,force:true});}
});
