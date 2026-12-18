/** Deterministic preparation primitives for the existing native readiness format.
 * These functions create no review, approval or provider receipt and never
 * register anything under the protected root. The signer still validates the
 * actual reviewed, registered evidence before any prompt. */
import {createHash} from 'node:crypto';
import path from 'node:path';
import {canonical,frozenDigest,assertPlan,type BatchPlan} from './batch-coordinator.js';
import {assertExecutableLaunchChecklist,LAUNCH_PROBES,type ExecutableLaunchChecklist} from './operational-readiness.js';
export const READINESS_GATE_NAMES=['exact source authority','immutable independent verifier','no privileged candidate regression','adequate real integration acceptance coverage','bounded safe recovery','feasible execution budget','unchanged authorizations','separate genuine native post-candidate qualification before activation'] as const;
const h=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
const json=(v:unknown)=>JSON.stringify(v,null,2)+'\n';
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
 const policy={schema:'GACM_DESIGN_READINESS_PROTOCOL_V1',launchChecklist};
 const policyBytes=json(policy);
 const plan:BatchPlan=structuredClone(draft);
 plan.preparationProtocol='GACM_CANONICAL_PREPARATION_V1';
 if(!/^[A-Za-z0-9._-]{3,120}$/.test(plan.batchId))throw Error('PREPARATION_BATCH_ID_INVALID');
 if(plan.approval.authorityRecord!==plan.batchId)throw Error('PREPARATION_APPROVAL_IDENTITY_MISMATCH');
 plan.readinessProtocol={schema:policy.schema,policyDigest:h(policyBytes),policyPath:'contracts/'+plan.batchId+'-readiness/policy.json',receiptPath:'plans/'+plan.batchId+'.readiness.json',minimumIndependentScore:97};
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
export function manifestForPreparedFiles(plan:BatchPlan,files:ReadonlyArray<{path:string;bytes:Buffer|string}>,authorityRoot:string){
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
