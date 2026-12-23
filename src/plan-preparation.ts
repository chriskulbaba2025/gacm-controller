/** Deterministic preparation primitives for the existing native readiness format.
 * These functions create no review, approval or provider receipt and never
 * register anything under the protected root. The signer still validates the
 * actual reviewed, registered evidence before any prompt. */
import {createHash} from 'node:crypto';
import {UNTIL_OUTCOME} from './execution-timing.js';
import {preparedExecutorPolicy} from './executor-policy.js';
import path from 'node:path';
import {canonical,frozenDigest,assertPlan,type BatchPlan} from './batch-coordinator.js';
import {assertExecutableLaunchChecklist,LAUNCH_PROBES,registeredReadinessManifestPath,physicalReadinessPath,type ExecutableLaunchChecklist} from './operational-readiness.js';
export const READINESS_GATE_NAMES=['exact source authority','immutable independent verifier','no privileged candidate regression','adequate real integration acceptance coverage','bounded safe recovery','feasible execution budget','unchanged authorizations','separate genuine native post-candidate qualification before activation'] as const;
const h=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
const json=(v:unknown)=>JSON.stringify(v,null,2)+'\n';
const safePreparationId=(id:string,min:number)=>typeof id==='string'&&id.length>=min&&id.length<=120&&/^[A-Za-z0-9_-](?:[A-Za-z0-9._-]*[A-Za-z0-9_-])?$/.test(id)&&!/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(id);
const string={type:'string'};
const choices=(...v:string[])=>({type:'string',enum:v});
const object=(properties:Record<string,unknown>)=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)});
export function buildReviewOutputSchema(plan:BatchPlan){
 const digest=frozenDigest(plan);if(plan.approval.frozenDigest!==digest)throw Error('PREPARATION_PLAN_DIGEST_MISMATCH');
 return object({planDigest:choices(digest),reviewerRole:choices('INDEPENDENT_READ_ONLY_REVIEWER'),scope:choices('DESIGN_READINESS_ONLY'),noDevelopmentDispatch:{type:'boolean',enum:[true]},verdict:choices('PASS','HOLD','FAIL'),score:{type:'integer',minimum:0,maximum:100},hardGates:{type:'array',items:object({name:choices(...READINESS_GATE_NAMES),status:choices('PASS','HOLD','FAIL'),reason:string})},findings:{type:'array',items:object({severity:choices('CRITICAL','HIGH','MEDIUM','LOW','INFO'),finding:string,evidence:string})}});
}
export function buildNativePreparation(draft:BatchPlan,verifier:ExecutableLaunchChecklist['verifier'],timeoutSeconds:number){
 const launchChecklist:ExecutableLaunchChecklist={schema:'GACM_EXECUTABLE_LAUNCH_CHECKLIST_V1',verifier,timeoutSeconds,requiredProbes:[...LAUNCH_PROBES]};
 assertExecutableLaunchChecklist(launchChecklist);
 const minimumScore=draft.readinessProtocol?.minimumIndependentScore??97;
 if(!Number.isSafeInteger(minimumScore)||minimumScore<97||minimumScore>100)throw Error('PREPARATION_SCORE_INVALID');
 const policy={schema:'GACM_DESIGN_READINESS_PROTOCOL_V1',launchChecklist};
 const policyBytes=json(policy);
 const plan:BatchPlan=structuredClone(draft);
 // Only an unsigned draft can acquire a default. Never coerce a signed grant or mixed bounds.
 if(plan.maxDurationSeconds===undefined&&plan.maxSessionDurationSeconds===undefined&&
    !plan.executionKind&&plan.projectAttachmentDigest&&!plan.businessDispatch&&!plan.standingAuthority&&
    plan.maxProviderSpendUsd===0&&!plan.approval.frozenDigest)plan.maxDurationSeconds=UNTIL_OUTCOME;
 // Same rule for the models: fill them only when the draft names none. assertPlan below still
 // refuses non-default executors for Charter's own repositories and any other restricted scope.
 if(plan.model===undefined&&plan.reasoningEffort===undefined&&plan.executorPolicy===undefined&&
    !plan.executionKind&&!plan.approval.frozenDigest){
  plan.executorPolicy=preparedExecutorPolicy((plan.tranches??[]).map(t=>t.maxAttempts));
  ({model:plan.model,reasoningEffort:plan.reasoningEffort}=plan.executorPolicy.start);
 }
 plan.preparationProtocol='GACM_CANONICAL_PREPARATION_V1';
 if(!/^[A-Za-z0-9._-]{3,120}$/.test(plan.batchId))throw Error('PREPARATION_BATCH_ID_INVALID');
 if(plan.approval.authorityRecord!==plan.batchId)throw Error('PREPARATION_APPROVAL_IDENTITY_MISMATCH');
 plan.readinessProtocol={schema:policy.schema,policyDigest:h(policyBytes),policyPath:'contracts/'+plan.batchId+'-readiness/policy.json',receiptPath:'plans/'+plan.batchId+'.readiness.json',minimumIndependentScore:minimumScore};
 plan.approval.frozenDigest=frozenDigest(plan);assertPlan(plan);
 const schema=buildReviewOutputSchema(plan);
 return {plan,planBytes:json(plan),policyBytes,reviewSchemaBytes:json(schema),planDigest:plan.approval.frozenDigest,policyDigest:plan.readinessProtocol.policyDigest};
}
export function assertNativePreparation(plan:BatchPlan,policyBytes:string,reviewSchemaBytes:string){
 assertPlan(plan);
 if(!plan.readinessProtocol||h(policyBytes)!==plan.readinessProtocol.policyDigest)throw Error('PREPARATION_POLICY_DRIFT');
 const policy=JSON.parse(policyBytes);if(policy.schema!==plan.readinessProtocol.schema)throw Error('PREPARATION_POLICY_SCHEMA_DRIFT');assertExecutableLaunchChecklist(policy.launchChecklist);
 if(canonical(JSON.parse(reviewSchemaBytes))!==canonical(buildReviewOutputSchema(plan)))throw Error('PREPARATION_REVIEW_SCHEMA_DRIFT');
}
function baseManifestForPreparedFiles(plan:BatchPlan,files:ReadonlyArray<{path:string;bytes:Buffer|string}>,authorityRoot:string){
 assertPlan(plan);
 if(!path.isAbsolute(authorityRoot))throw Error('PREPARATION_ROOT_NOT_ABSOLUTE');
 const root=path.resolve(authorityRoot),seen=new Set<string>(),refs:Array<{path:string;sha256:string}>=[];
 for(const f of files){const absolute=path.resolve(f.path),rel=path.relative(root,absolute),key=process.platform==='win32'?absolute.toLowerCase():absolute;if(!path.isAbsolute(f.path)||!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||seen.has(key))throw Error('PREPARATION_FILE_SCOPE_DENIED');seen.add(key);refs.push({path:absolute,sha256:h(f.bytes)});}
 const need=(p:string)=>{const rootPath=path.resolve(root,p);const ref=refs.find(r=>r.path===rootPath);if(!ref)throw Error('PREPARATION_REQUIRED_FILE_MISSING:'+p);return ref;};
 const planRef=need('plans/'+plan.batchId+'.json');const source=files.find(f=>path.resolve(f.path)===planRef.path)!;
 if(canonical(JSON.parse(source.bytes.toString()))!==canonical(plan))throw Error('PREPARATION_REGISTERED_PLAN_DRIFT');
 const policy=need(plan.readinessProtocol!.policyPath);if(policy.sha256!==plan.readinessProtocol!.policyDigest)throw Error('PREPARATION_POLICY_DRIFT');
 const schema=need(path.join(path.dirname(plan.readinessProtocol!.policyPath),'review-schema.json'));
 assertNativePreparation(plan,files.find(f=>path.resolve(f.path)===policy.path)!.bytes.toString(),files.find(f=>path.resolve(f.path)===schema.path)!.bytes.toString());
 for(const t of plan.tranches)for(const [folder,want] of [['contracts',t.verificationContractDigest],['recipes',t.executionRecipeDigest]]){const ref=need(folder+'/'+t.id+'.json');const raw=files.find(f=>path.resolve(f.path)===ref.path)!.bytes;if(h(canonical(JSON.parse(raw.toString())))!==want)throw Error('PREPARATION_TRANCHE_DIGEST_DRIFT:'+t.id);}
 return {schema:'GACM_REGISTERED_READINESS_ARTIFACTS_V1',batchId:plan.batchId,planDigest:frozenDigest(plan),files:refs};
}


/** Legacy non-continuation registration callers cannot accidentally create a
 * normal readiness manifest for a held successor. */
export function manifestForPreparedFiles(plan:BatchPlan,files:ReadonlyArray<{path:string;bytes:Buffer|string}>,authorityRoot:string){
 if(plan.continuation)throw Error('PREPARATION_CONTINUATION_REGISTRATION_REQUIRED');
 return baseManifestForPreparedFiles(plan,files,authorityRoot);
}
/** Deterministically bind exact historical authority and the retained native
 * launcher. Called both by unsigned staging and final reviewed registration.
 * Never creates an approval, review result, or protected artifact. */
export async function registeredPreparationManifest(plan:BatchPlan,files:ReadonlyArray<{path:string;bytes:Buffer|string}>,authorityRoot:string){
 if(!path.isAbsolute(authorityRoot))throw Error("PREPARATION_ROOT_NOT_ABSOLUTE");
 const root=path.resolve(authorityRoot),manifestPath=registeredReadinessManifestPath(plan,root);
 const manifest=baseManifestForPreparedFiles(plan,files,root);
 if(!plan.continuation)return {manifestPath,manifest};
 const {readObjectiveBudget}=await import('./objective-budget.js');
 const {readFile,lstat}=await import('node:fs/promises');
 await readObjectiveBudget(plan,root);
 const key=(v:string)=>process.platform==='win32'?path.resolve(v).toLowerCase():path.resolve(v);
 const reference=async(f:string,expected?:string)=>{
  if(!path.isAbsolute(f)||!key(f).startsWith(key(root)+path.sep)||key(await physicalReadinessPath(f))!==key(f))throw Error('PREPARATION_CONTINUATION_REFERENCE_DENIED');
  const st=await lstat(f);if(!st.isFile()||st.isSymbolicLink())throw Error('PREPARATION_CONTINUATION_REFERENCE_DENIED');
  const sha256=h(await readFile(f));if(expected!==undefined&&sha256!==expected)throw Error('PREPARATION_CONTINUATION_REFERENCE_DRIFT');
  if(manifest.files.some(x=>key(x.path)===key(f)))throw Error('PREPARATION_CONTINUATION_REFERENCE_DUPLICATE');
  return {path:path.resolve(f),sha256};
 };
 const c=plan.continuation;
 const parentState=await reference(c.parentStatePath,c.parentStateSha256);
 const parentStates=c.priorContinuation?[await reference(c.priorContinuation.statePath,c.priorContinuation.stateSha256)]:[];
 if(parentStates.some(x=>key(x.path)===key(parentState.path)))throw Error('PREPARATION_CONTINUATION_REFERENCE_DUPLICATE');
 const retainedWrapper=await reference(path.join(root,'runtime','controller','scripts','run-signed-project.ps1'));
 return {manifestPath,manifest:{...manifest,parentState,...(parentStates.length?{parentStates}:{}),retainedWrapper,...(c.verifiedHandoff===undefined?{}:{verifiedHandoff:c.verifiedHandoff})}};
}

/** Stage strictly unsigned preparation artifacts for the existing protected registration
 * boundary. No authority, approval, readiness receipt, model, or runtime state is written. */
export async function stageNativePreparation(inputDirectory:string,outputDirectory:string,authorityRoot:string){
 const {lstat,mkdtemp,mkdir,readFile,rename,rm,writeFile}=await import('node:fs/promises');
 const {assertObjectiveBudget}=await import('./objective-budget.js');
 const {assertLaunchVerifierIntegrity,assertSignedWorkspaceBaseline}=await import('./batch-live.js');
 const key=(v:string)=>process.platform==='win32'?path.resolve(v).toLowerCase():path.resolve(v);
 const contains=(a:string,b:string)=>key(a)===key(b)||key(b).startsWith(key(a)+path.sep);
 const exact=async(v:string,kind:'file'|'directory')=>{
  if(!path.isAbsolute(v)||key(await physicalReadinessPath(v))!==key(v))throw Error('PREPARATION_PHYSICAL_PATH_DENIED');
  const s=await lstat(v);if(s.isSymbolicLink()||(kind==='file'?!s.isFile():!s.isDirectory()))throw Error('PREPARATION_PHYSICAL_PATH_DENIED');
  return v;
 };
 const absent=async(v:string)=>{try{await lstat(v);throw Error('PREPARATION_EXISTING_IDENTITY:'+path.basename(v));}catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}};
 const root=await exact(authorityRoot,'directory'),input=await exact(inputDirectory,'directory');
 for(const rel of ['plans','approvals','proof','contracts','recipes'])await exact(path.join(root,rel),'directory');
 if(!path.isAbsolute(outputDirectory))throw Error('PREPARATION_OUTPUT_PATH_NOT_ABSOLUTE');
 const output=path.resolve(outputDirectory),parent=await exact(path.dirname(output),'directory');
 if(contains(root,output)||contains(output,root)||contains(input,output)||contains(output,input))throw Error('PREPARATION_OUTPUT_SCOPE_DENIED');
 await absent(output);
 const read=async(rel:string)=>readFile(await exact(path.join(input,rel),'file'));
 const draft=JSON.parse((await read('draft-plan.json')).toString('utf8')) as BatchPlan;
 if(!draft.projectAttachmentDigest||draft.standingAuthority||draft.businessDispatch||!draft.existingWorkspace||!draft.originalObjective?.trim()||!draft.requiredCriteria?.length||draft.verifierInputPolicy!=='GACM_REVIEWED_INPUT_MANIFEST_V1')throw Error('CANONICAL_PREPARATION_ATTACHED_SCOPE_REQUIRED');
 assertObjectiveBudget(draft);
 if(!safePreparationId(draft.batchId,3))throw Error('PREPARATION_BATCH_ID_INVALID');
 for(const rel of ['plans/'+draft.batchId+'.json','plans/'+draft.batchId+'.readiness.json','plans/'+draft.batchId+'.launch-checklist.json','approvals/'+draft.batchId+'.json','proof/BATCH-'+draft.batchId])await absent(path.join(root,rel));
 const settings=JSON.parse((await read('preparation-settings.json')).toString('utf8'));
 if(!settings||Object.keys(settings).sort().join(',')!=='timeoutSeconds')throw Error('PREPARATION_SETTINGS_INVALID');
 const verifierRel='contracts/'+draft.batchId+'-readiness/launch-verifier.mjs';
 const verifierBytes=await read('launch-verifier.mjs');
 const prepared=buildNativePreparation(draft,{path:path.join(root,verifierRel),sha256:h(verifierBytes)},settings.timeoutSeconds);
 const files=new Map<string,Buffer|string>([
  ['plans/'+prepared.plan.batchId+'.json',prepared.planBytes],
  [prepared.plan.readinessProtocol!.policyPath,prepared.policyBytes],
  ['contracts/'+prepared.plan.batchId+'-readiness/review-schema.json',prepared.reviewSchemaBytes],
  [verifierRel,verifierBytes]
 ]);
 for(const t of prepared.plan.tranches){
  if(!safePreparationId(t.id,1))throw Error('PREPARATION_TRANCHE_IDENTITY_INVALID');
  for(const folder of ['contracts','recipes']){
   const rel=folder+'/'+t.id+'.json',bytes=await read(rel);
   if(files.has(rel))throw Error('PREPARATION_ARTIFACT_COLLISION');
   if(folder==='contracts'){
    const c=JSON.parse(bytes.toString('utf8'));
    if(c.schema!=='GACM_BATCH_VERIFIER_V1'||!Array.isArray(c.checks)||!c.checks.length)throw Error('PREPARATION_REVIEWED_VERIFIER_INPUTS_REQUIRED');
   }
   files.set(rel,bytes);
  }
 }
 for(const [rel,bytes] of files){
  const target=path.join(root,rel);
  try{
   await lstat(target);
   const existing=await readFile(await exact(target,'file'));
   if(h(existing)!==h(bytes))throw Error('PREPARATION_REGISTERED_ARTIFACT_CONFLICT:'+rel);
  }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
 }
 const {manifestPath,manifest}=await registeredPreparationManifest(prepared.plan,[...files].map(([rel,bytes])=>({path:path.join(root,rel),bytes})),root);
 await absent(manifestPath);
 const workspace=await exact(prepared.plan.existingWorkspace!.workspacePath,'directory');
 const temporary=await mkdtemp(path.join(parent,'.charter-prepared-'));
 try{
  for(const [rel,bytes] of files){const target=path.join(temporary,rel);await mkdir(path.dirname(target),{recursive:true});await writeFile(target,bytes,{flag:'wx'});}
  // Gate the exact staged contract bytes against the frozen candidate before publishing
  // review artifacts. Reuse native admission; do not run the launch verifier or AI.
  const initial=await assertSignedWorkspaceBaseline(prepared.plan,{lastCandidate:null},workspace);
  await assertLaunchVerifierIntegrity(prepared.plan,path.join(temporary,'contracts'),workspace);
  await assertSignedWorkspaceBaseline(prepared.plan,{lastCandidate:null},workspace);
  const receipt={schema:'GACM_UNSIGNED_PREPARATION_STAGE_V1',status:'STAGED_NOT_REGISTERED',batchId:prepared.plan.batchId,project:prepared.plan.project,planDigest:prepared.planDigest,policyDigest:prepared.policyDigest,authorityRoot:root,files:manifest.files,...(prepared.plan.continuation?{continuationManifest:{path:manifestPath,...manifest}}:{}),verifierIntegrity:{status:'PASS',sourceSha:prepared.plan.startSha,candidateDigest:initial.digest},approvalCreated:false,readinessReceiptCreated:false,executionAuthorized:false,modelDispatched:false,providerCalls:0};
  await writeFile(path.join(temporary,'PREPARATION-RECEIPT.json'),json(receipt),{flag:'wx'});
  await absent(output);await rename(temporary,output);
  return receipt;
 }catch(e){await rm(temporary,{recursive:true,force:true});throw e;}
}
