import { createHash } from "node:crypto";
import { lstat, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export type ExecutorVerdict = "PASS" | "READY_FOR_INDEPENDENT_VERIFICATION" | "HOLD" | "BLOCKED" | "FAIL" | "UNKNOWN";

export interface OperationalReadinessOptions {
  workspaceRoot: string;
  proofRoot: string;
  dependencyStage?: string;
  env?: NodeJS.ProcessEnv;
}

export interface OperationalReadinessReport {
  dependency: "NOT_REQUIRED" | "OFFLINE_STAGED";
  proof: "WRITABLE";
  optionalMcp: "NOT_CONFIGURED" | "OPTIONAL_IDENTITY_UNAVAILABLE" | "AVAILABLE";
}

const sha256 = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const comparable=(v:string)=>process.platform==="win32"?path.normalize(v).toLowerCase():path.normalize(v);
const samePath=(a:string,b:string)=>comparable(a)===comparable(b);
const denied=()=>new Error("OPERATIONAL_READINESS_SYMLINK_DENIED");

import {matchesIndependentReviewer} from './reviewer-binding.js';
export type ReadinessPlan = {
  executionKind?:'DETERMINISTIC_IDENTITY_V1';
  independentReviewer?:{model:'gpt-6.2-sol';effort:'medium'};

  schema: string; batchId: string; startSha: string; approvedBranch: string;
  project: string; repository: string; originalObjective?: string; requiredCriteria?: string[]; governanceCommit?: string; continuation?: { schema:string; parentStatePath:string; parentStateSha256:string; priorContinuation?: {statePath:string;stateSha256:string}; verifiedHandoff?:unknown };
  preparationProtocol?:'GACM_CANONICAL_PREPARATION_V1';
  model: string; reasoningEffort: string; maxExecutions: number;
  maxDurationSeconds: import('./execution-timing.js').BatchDuration; maxProviderSpendUsd: number;
  permitsProductionMutation: false; permitsPushMergeDeployPublish: false; permitsSubagents: false;
  tranches: Array<{id:string; verificationContractDigest:string; executionRecipeDigest:string; maxAttempts:number; allowedPaths:string[]; forbiddenPaths:string[]}>;
  approval: { authorityRecord:string; approverId:string; frozenDigest:string };
  existingWorkspace?: {workspacePath:string; executionBranch:string; bindingSha256:string; initialCandidateDigest:string};
  readinessProtocol?: {schema:string; policyDigest:string; receiptPath:string; policyPath:string; minimumIndependentScore:number};
};

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.entries(value as Record<string, unknown>).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>`${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  return JSON.stringify(value);
}

export function readinessPlanDigest(plan: ReadinessPlan): string {
  const { approval: _approval, ...frozen } = plan;
  return sha256(stable(frozen));
}

async function exactPhysicalFile(file: string): Promise<Buffer> {
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || !samePath(await realpath(file), file) || !samePath(await physicalReadinessPath(file),file)) throw denied();
  return readFile(file);
}

function under(root: string, file: string): boolean {
  const r = comparable(root), f = comparable(file);
  return f.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

/** Exact registered admission, shared by the native owner signer and runtime. */
const requiredReadinessGates = [
 "exact source authority","immutable independent verifier","no privileged candidate regression",
 "adequate real integration acceptance coverage","bounded safe recovery","feasible execution budget",
 "unchanged authorizations","separate genuine native post-candidate qualification before activation"
].sort();
const digestPattern=/^[a-f0-9]{64}$/;
type ArtifactReference={path:string;sha256:string};
export const HELD_CONTINUATION_SCHEMA="GACM_HELD_BATCH_CONTINUATION_V1" as const;
/** Single native manifest address for preparation, registration and admission. */
export function registeredReadinessManifestPath(plan:ReadinessPlan,authorityRoot:string){
 if(!plan.readinessProtocol||!/^[A-Za-z0-9._-]{3,120}$/.test(plan.batchId))throw Error("READINESS_PROTOCOL_REQUIRED");
 if(plan.continuation&&plan.continuation.schema!==HELD_CONTINUATION_SCHEMA)throw Error("READINESS_CONTINUATION_IDENTITY_INVALID");
 return plan.continuation?path.join(authorityRoot,"contracts",plan.batchId+"-CONTINUATION","REGISTERED-ARTIFACTS.json"):path.join(path.dirname(path.resolve(authorityRoot,plan.readinessProtocol.policyPath)),"REGISTERED-ARTIFACTS.json");
}
export const LAUNCH_PROBES=["baseline-execution","verifier-positive-control","verifier-negative-control","integration-inputs","preserved-evidence","recovery-contract"] as const;
export type ExecutableLaunchChecklist={schema:"GACM_EXECUTABLE_LAUNCH_CHECKLIST_V1";verifier:ArtifactReference;timeoutSeconds:number;requiredProbes:string[]};
export type RegisteredLaunchChecklist={checklist:ExecutableLaunchChecklist;readinessExpiresAt:string;artifactManifestSha256:string};
export function assertExecutableLaunchChecklist(value:unknown):asserts value is ExecutableLaunchChecklist {
 const x=value as ExecutableLaunchChecklist;if(!x||Object.keys(x).sort().join(",")!=="requiredProbes,schema,timeoutSeconds,verifier"||x.schema!=="GACM_EXECUTABLE_LAUNCH_CHECKLIST_V1"||!x.verifier||Object.keys(x.verifier).sort().join(",")!=="path,sha256"||typeof x.verifier.path!=="string"||!path.isAbsolute(x.verifier.path)||!/[.]mjs$/i.test(x.verifier.path)||!digestPattern.test(x.verifier.sha256)||!Number.isSafeInteger(x.timeoutSeconds)||x.timeoutSeconds<1||x.timeoutSeconds>600||!Array.isArray(x.requiredProbes)||stable([...x.requiredProbes].sort())!==stable([...LAUNCH_PROBES].sort()))throw Error("EXECUTABLE_LAUNCH_CHECKLIST_REQUIRED");
}
export function assertLaunchProbeResult(value:unknown,expected:{planDigest:string;sourceSha:string;candidateDigest:string}):void {
 const x=value as any;if(!x||Object.keys(x).sort().join(",")!=="candidateDigest,checks,modelDispatched,planDigest,productionMutation,providerCalls,schema,sourceSha,status"||x.schema!=="GACM_LAUNCH_PROBE_RESULT_V1"||x.status!=="PASS"||x.planDigest!==expected.planDigest||x.sourceSha!==expected.sourceSha||x.candidateDigest!==expected.candidateDigest||x.modelDispatched!==false||x.providerCalls!==0||x.productionMutation!==false||!Array.isArray(x.checks)||x.checks.some((c:any)=>!c||Object.keys(c).sort().join(",")!=="evidenceDigest,id,status"||c.status!=="PASS"||!digestPattern.test(c.evidenceDigest))||stable(x.checks.map((c:any)=>c.id).sort())!==stable([...LAUNCH_PROBES].sort()))throw Error("EXECUTABLE_LAUNCH_PROBE_NOT_QUALIFIED");
}
export async function validateReadinessReceipt(plan: ReadinessPlan, authorityRoot: string, now = new Date(), expectedControllerSha?:string, requireExecutable=false): Promise<RegisteredLaunchChecklist|undefined> {
 const protocol=plan.readinessProtocol,root=path.resolve(authorityRoot);
 if(plan.schema!=="GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1"||!/^[A-Za-z0-9._-]{3,120}$/.test(plan.batchId)||plan.approval.frozenDigest!==readinessPlanDigest(plan))throw Error("READINESS_PLAN_IDENTITY_INVALID");
 if(!protocol||protocol.schema!=="GACM_DESIGN_READINESS_PROTOCOL_V1"||!digestPattern.test(protocol.policyDigest)||!Number.isSafeInteger(protocol.minimumIndependentScore)||protocol.minimumIndependentScore<97||protocol.minimumIndependentScore>100)throw Error("READINESS_PROTOCOL_REQUIRED");
 const receipt=path.resolve(root,protocol.receiptPath),policy=path.resolve(root,protocol.policyPath),registeredPlan=path.join(root,"plans",plan.batchId+".json");
 if(!path.isAbsolute(authorityRoot)||!under(root,policy)||!samePath(receipt,path.join(root,"plans",plan.batchId+".readiness.json"))||!samePath(await physicalReadinessPath(root),root))throw Error("READINESS_PATH_INVALID");
 const [receiptBytes,policyBytes,planBytes]=await Promise.all([exactPhysicalFile(receipt),exactPhysicalFile(policy),exactPhysicalFile(registeredPlan)]);
 const r=JSON.parse(receiptBytes.toString("utf8")),rule=JSON.parse(policyBytes.toString("utf8"));
 const created=Date.parse(r.createdAt),expires=Date.parse(r.expiresAt),at=now.getTime();
 if(stable(JSON.parse(planBytes.toString("utf8")))!==stable(plan)||rule.schema!==protocol.schema||sha256(policyBytes)!==protocol.policyDigest||
 r.schema!=="GACM_DESIGN_READINESS_RECEIPT_V1"||r.batchId!==plan.batchId||r.planDigest!==plan.approval.frozenDigest||r.policyDigest!==protocol.policyDigest||
 r.verdict!=="PASS"||!Number.isSafeInteger(r.score)||r.score<protocol.minimumIndependentScore||r.score>100||r.issuer!=="OWNER_TRUSTED_PREPARATION"||
 !Array.isArray(r.hardGates)||r.hardGates.some((g:any)=>!g||typeof g.name!=="string"||g.status!=="PASS")||
 stable(r.hardGates.map((g:any)=>g.name).sort())!==stable(requiredReadinessGates)||
 ![created,expires,at].every(Number.isFinite)||created>at||expires<=at||expires<=created||expires-created>86400000||
 r.startSha!==plan.startSha||r.approvedBranch!==plan.approvedBranch||!/^[a-f0-9]{40}$/.test(r.controllerSha)||
 (expectedControllerSha!==undefined&&r.controllerSha!==expectedControllerSha)||
 (plan.governanceCommit!==undefined&&r.governanceCommit!==plan.governanceCommit)||
 (plan.existingWorkspace&&(r.initialCandidateDigest!==plan.existingWorkspace.initialCandidateDigest||r.workspaceBindingSha256!==plan.existingWorkspace.bindingSha256))||
 ![r.artifactManifestSha256,r.reviewResultSha256,r.reviewReceiptSha256,r.qualificationReceiptSha256].every(x=>typeof x==="string"&&digestPattern.test(x)))
 throw Error("READINESS_RECEIPT_INVALID");
 // A continuation shares policy bytes, never the original batch's manifest.
 const manifest=registeredReadinessManifestPath(plan,root);
 const manifestBytes=await exactPhysicalFile(manifest);
 if(sha256(manifestBytes)!==r.artifactManifestSha256)throw Error("READINESS_ARTIFACT_MANIFEST_DRIFT");
 const m=JSON.parse(manifestBytes.toString("utf8"));
 if(m.schema!=="GACM_REGISTERED_READINESS_ARTIFACTS_V1"||m.batchId!==plan.batchId||m.planDigest!==plan.approval.frozenDigest||!Array.isArray(m.files)||!m.files.length)throw Error("READINESS_ARTIFACT_MANIFEST_IDENTITY");
 const files=new Map<string,{sha256:string;bytes:Buffer}>();
 async function readReference(ref:ArtifactReference){
  if(!ref||typeof ref.path!=="string"||!path.isAbsolute(ref.path)||!under(root,path.resolve(ref.path))||!digestPattern.test(ref.sha256))throw Error("READINESS_ARTIFACT_PATH_DENIED");
  const f=path.resolve(ref.path),k=comparable(f);if(files.has(k))throw Error("READINESS_ARTIFACT_DUPLICATE");
  const bytes=await exactPhysicalFile(f);if(sha256(bytes)!==ref.sha256)throw Error("READINESS_ARTIFACT_HASH_DRIFT");
  files.set(k,{sha256:ref.sha256,bytes});
 }
 for(const ref of m.files)await readReference(ref);
 if(m.retainedWrapper)await readReference(m.retainedWrapper);
 if(m.parentState)await readReference(m.parentState);
 if(m.parentStates){if(!Array.isArray(m.parentStates))throw Error("READINESS_PARENT_STATE_INVALID");for(const ref of m.parentStates)await readReference(ref);}
 const get=(f:string)=>{const x=files.get(comparable(path.resolve(f)));if(!x)throw Error("READINESS_REGISTERED_ARTIFACT_MISSING");return x;};
 if(get(registeredPlan).sha256!==sha256(planBytes))throw Error("READINESS_REGISTERED_PLAN_DRIFT");
 for(const tranche of plan.tranches){
  if(!/^[A-Za-z0-9._-]{1,120}$/.test(tranche.id))throw Error("READINESS_TRANCHE_IDENTITY_INVALID");
  for(const [folder,want] of [["contracts",tranche.verificationContractDigest],["recipes",tranche.executionRecipeDigest]]){
   const x=get(path.join(root,folder,tranche.id+".json"));
   if(sha256(stable(JSON.parse(x.bytes.toString("utf8"))))!==want)throw Error("READINESS_FROZEN_ARTIFACT_DIGEST_DRIFT");
  }
 }
 if(plan.preparationProtocol==='GACM_CANONICAL_PREPARATION_V1'){
  const schema=get(path.join(path.dirname(policy),'review-schema.json'));
  const {assertNativePreparation}=await import('./plan-preparation.js');
  assertNativePreparation(plan as import('./batch-coordinator.js').BatchPlan,policyBytes.toString('utf8'),schema.bytes.toString('utf8'));
 }
 if(plan.continuation){
  if(get(plan.continuation.parentStatePath).sha256!==plan.continuation.parentStateSha256)throw Error("READINESS_PARENT_STATE_DRIFT");
  const previous=plan.continuation.priorContinuation;if(previous&&get(previous.statePath).sha256!==previous.stateSha256)throw Error("READINESS_PARENT_STATE_DRIFT");
  if(plan.continuation.verifiedHandoff!==undefined&&stable(m.verifiedHandoff)!==stable(plan.continuation.verifiedHandoff))throw Error("READINESS_HANDOFF_DRIFT");
  if(!m.retainedWrapper)throw Error("READINESS_WRAPPER_MISSING");
  if(plan.preparationProtocol==="GACM_CANONICAL_PREPARATION_V1"&&(!samePath(path.resolve(m.retainedWrapper.path),path.join(root,"runtime","controller","scripts","run-signed-project.ps1"))||!m.parentState||!samePath(path.resolve(m.parentState.path),path.resolve(plan.continuation.parentStatePath))||m.parentState.sha256!==plan.continuation.parentStateSha256))throw Error("READINESS_CONTINUATION_REGISTERED_IDENTITY_DRIFT");
 }
 const byHash=(h:string)=>{const matches=[...files.values()].filter(x=>x.sha256===h);if(matches.length!==1)throw Error("READINESS_REFERENCED_EVIDENCE_MISSING");return JSON.parse(matches[0].bytes.toString("utf8"));};
 const review=byHash(r.reviewResultSha256),reviewReceipt=byHash(r.reviewReceiptSha256),qualification=byHash(r.qualificationReceiptSha256);
 if(review.planDigest!==r.planDigest||review.reviewerRole!=="INDEPENDENT_READ_ONLY_REVIEWER"||review.scope!=="DESIGN_READINESS_ONLY"||
 review.noDevelopmentDispatch!==true||review.verdict!=="PASS"||review.score!==r.score||stable(review.hardGates)!==stable(r.hardGates)||
 !Array.isArray(review.findings)||review.findings.some((x:any)=>x.severity==="CRITICAL"||x.severity==="HIGH")||
 reviewReceipt.validation!=="PASS"||reviewReceipt.status?.code!==0||reviewReceipt.planDigest!==r.planDigest||
 !matchesIndependentReviewer(plan,reviewReceipt)||reviewReceipt.reviewResultHash!==r.reviewResultSha256||
 reviewReceipt.reviewScore!==r.score||reviewReceipt.reviewVerdict!=="PASS"||reviewReceipt.developmentDispatched!==false)
 throw Error("READINESS_INDEPENDENT_EVIDENCE_INVALID");
 // Select the evidence contract from the frozen plan, never from the
 // supplied evidence. A malformed canonical receipt cannot fall back.
 if(plan.preparationProtocol===undefined){
  // Historical plans predate native staging. Retain their existing reviewed,
  // hash-bound design check and the original executable checks below.
  if(qualification?.status!=="PASS"||['GACM_FROZEN_VERIFIER_CONTROL_V1','GACM_EXECUTABLE_LAUNCH_RECEIPT_V1',
     'GACM_UNSIGNED_PREPARATION_STAGE_V1'].includes(qualification?.schema))
   throw Error("READINESS_INDEPENDENT_EVIDENCE_INVALID");
 }else if(plan.preparationProtocol==='GACM_CANONICAL_PREPARATION_V1'){
  // The registered qualification input is the unsigned preparation receipt,
  // never a free-standing PASS flag or a result from a later candidate.
  const workspace=plan.existingWorkspace;
  if(!workspace||!digestPattern.test(workspace.initialCandidateDigest)||!digestPattern.test(workspace.bindingSha256))
   throw Error("READINESS_PREPARATION_WORKSPACE_REQUIRED");
  assertExecutableLaunchChecklist(rule.launchChecklist);
  const verifier=rule.launchChecklist.verifier;
  if(!under(path.join(root,'contracts'),path.resolve(verifier.path))||get(verifier.path).sha256!==verifier.sha256)
   throw Error("LAUNCH_VERIFIER_NOT_REGISTERED");
  const preparedPaths=[registeredPlan,policy,path.join(path.dirname(policy),'review-schema.json'),verifier.path];
  for(const t of plan.tranches)for(const folder of ['contracts','recipes'])
   preparedPaths.push(path.join(root,folder,t.id+'.json'));
  const prepared=preparedPaths.map(f=>({path:f,sha256:get(f).sha256}));
  // Only registered files count. Parent states and retained wrappers belong
  // to the separate continuation binding, never to the prepared file set.
  const listed=new Set<string>(m.files.map((f:ArtifactReference)=>comparable(f.path)));
  if(new Set(preparedPaths.map(comparable)).size!==prepared.length||
     prepared.some(f=>!listed.has(comparable(f.path)))||
     !m.files.some((f:ArtifactReference)=>f.sha256===r.qualificationReceiptSha256))
   throw Error("READINESS_PREPARATION_FILES_INVALID");
  const expected={
   schema:'GACM_UNSIGNED_PREPARATION_STAGE_V1',status:'STAGED_NOT_REGISTERED',
   batchId:plan.batchId,project:plan.project,planDigest:plan.approval.frozenDigest,
   policyDigest:protocol.policyDigest,authorityRoot:root,files:prepared,
   ...(plan.continuation?{continuationManifest:{
    path:manifest,schema:m.schema,batchId:m.batchId,planDigest:m.planDigest,files:prepared,
    parentState:m.parentState,retainedWrapper:m.retainedWrapper,
    ...(m.parentStates!==undefined?{parentStates:m.parentStates}:{}),
    ...(m.verifiedHandoff!==undefined?{verifiedHandoff:m.verifiedHandoff}:{})
   }}:{}),
   verifierIntegrity:{status:'PASS',sourceSha:plan.startSha,candidateDigest:workspace.initialCandidateDigest},
   approvalCreated:false,readinessReceiptCreated:false,executionAuthorized:false,modelDispatched:false,providerCalls:0
  };
  if(stable(qualification)!==stable(expected))throw Error("READINESS_PREPARATION_EVIDENCE_INVALID");
 }else throw Error("READINESS_PREPARATION_PROTOCOL_INVALID");
 if(!requireExecutable)return undefined;
 const checklist=rule.launchChecklist;assertExecutableLaunchChecklist(checklist);
 if(!under(path.join(root,"contracts"),path.resolve(checklist.verifier.path))||get(checklist.verifier.path).sha256!==checklist.verifier.sha256)throw Error("LAUNCH_VERIFIER_NOT_REGISTERED");
 if(plan.existingWorkspace===undefined)throw Error("LAUNCH_EXACT_WORKSPACE_REQUIRED");
 return {checklist,readinessExpiresAt:r.expiresAt,artifactManifestSha256:r.artifactManifestSha256};
}

/** Resolve only physical path components. Windows 8.3 names are aliases, not links.
 * A changed spelling must stay in the same physical parent and identify the same
 * file on the same volume. Never accept a junction or symlink at any depth. */
export async function physicalReadinessPath(value:string):Promise<string>{
  const resolved=path.resolve(value),root=path.parse(resolved).root;
  let parent=await realpath(root);
  if(!samePath(root,parent)||(await lstat(root)).isSymbolicLink())throw denied();
  for(const part of resolved.slice(root.length).split(path.sep).filter(Boolean)){
    const input=path.join(parent,part),info=await lstat(input,{bigint:true});
    if(info.isSymbolicLink())throw denied();
    const actual=await realpath(input);
    if(!samePath(input,actual)){
      if(process.platform!=="win32"||!samePath(path.dirname(actual),parent)||
         !/^[A-Za-z0-9!#$%&'()@^_{}~-]{1,8}(?:[.][A-Za-z0-9!#$%&'()@^_{}~-]{1,3})?$/.test(part))
        throw denied();
      const target=await lstat(actual,{bigint:true});
      if(target.isSymbolicLink()||info.ino===0n||info.dev!==target.dev||info.ino!==target.ino)
        throw denied();
    }
    parent=actual;
  }
  return parent;
}
const physical=physicalReadinessPath;

export function classifyOptionalMcpStartup(error: unknown, requiredExternalIdentity = false): "OPTIONAL_IDENTITY_UNAVAILABLE" | "REQUIRED_EXTERNAL_IDENTITY_UNAVAILABLE" | "AVAILABLE" {
  if (!error) return "AVAILABLE";
  return requiredExternalIdentity ? "REQUIRED_EXTERNAL_IDENTITY_UNAVAILABLE" : "OPTIONAL_IDENTITY_UNAVAILABLE";
}

export function parseExecutorVerdict(text: string): ExecutorVerdict {
  // The handoff format permits either `RESULT: PASS` or the canonical
  // report layout `RESULT:\nPASS`.  Parse only the exact field, so prose
  // mentioning HOLD/PASS cannot change the executor state.
  if((text.match(/^RESULT:/gm)??[]).length!==1)return "UNKNOWN";
  // A separated annotation is explanatory only; the exact enumerated field
  // remains the sole verdict. Ambiguous fields and nonzero exits fail closed.
  // Blank lines between `RESULT:` and the value are layout only (observed in
  // historical executor final messages, e.g. `RESULT:\n\nPASS`); the value must still
  // be the first token of its own line and the only RESULT field.
  const match = text.match(/^RESULT:[ \t]*(?:\r?\n[ \t]*)*([A-Z_]+)(?:[ \t]+[—–-][ \t]+([^\r\n]+))?[ \t]*\r?$/m);
  if (!match || (match[2] && /\bRESULT:/i.test(match[2]))) return "UNKNOWN";
  const value = match[1];
  return ["PASS", "READY_FOR_INDEPENDENT_VERIFICATION", "HOLD", "BLOCKED", "FAIL"].includes(value)
    ? value as ExecutorVerdict : "UNKNOWN";
}

export function executorBlocked(exitCode: number, finalText: string): boolean {
  return exitCode !== 0 || ["HOLD", "BLOCKED", "FAIL", "UNKNOWN"].includes(parseExecutorVerdict(finalText));
}

export type ReliabilityAdmissionInput = {
  repositoryMatches: boolean; workspaceMatches: boolean; authorityCurrent: boolean; signatureValid: boolean;
  paths: Array<{ role: string; exists: boolean; physical: boolean; authorized: boolean }>;
  checks: Array<{ executableAvailable: boolean; argsValid: boolean; cwdValid: boolean; inputPresent: boolean; required: boolean; applicable: boolean }>;
  permissionsVerified: boolean; dependenciesVerified: boolean;
  availableSeconds: number; requiredSeconds: number;
};

/** Apply the frozen pre-dispatch admission order without inspecting or mutating candidate state. */
export function evaluateReliabilityAdmission(input: ReliabilityAdmissionInput):
  "IDENTITY_OR_AUTHORITY" | "PATH" | "COMMAND" | "GATE" | "PERMISSION" | "DEPENDENCY" | "BUDGET" | "READY" {
  if (!input.repositoryMatches || !input.workspaceMatches || !input.authorityCurrent || !input.signatureValid)
    return "IDENTITY_OR_AUTHORITY";
  if (input.paths.some(p => !p.physical || !p.authorized || (p.role === "INPUT" && !p.exists))) return "PATH";
  if (input.checks.some(c => !c.executableAvailable || !c.argsValid || !c.cwdValid || !c.inputPresent)) return "COMMAND";
  if (input.checks.some(c => c.required !== c.applicable)) return "GATE";
  if (!input.permissionsVerified) return "PERMISSION";
  if (!input.dependenciesVerified) return "DEPENDENCY";
  if (input.availableSeconds < input.requiredSeconds) return "BUDGET";
  return "READY";
}

async function assertWritable(root: string): Promise<void> {
  const canonical=await physical(root);
  const probe = path.join(canonical, `.gacm-readiness-${process.pid}-${Date.now()}.tmp`);
  await writeFile(probe, "readiness\n", { flag: "wx" });
  await rm(probe, { force: true });
}

async function assertOfflineStage(workspaceRoot: string, stage: string): Promise<void> {
  const workspace = await physical(workspaceRoot);
  const staged = await physical(stage);
  const w=comparable(workspace),s=comparable(staged);
  const inside=(child:string,base:string)=>child.startsWith(base.endsWith(path.sep)?base:base+path.sep);
  if (s===w || inside(s,w) || inside(w,s))
    throw new Error("OFFLINE_DEPENDENCY_STAGE_MUST_BE_ISOLATED");
  const lockfile = path.join(workspace, "package-lock.json");
  const lockDigest = sha256(await readFile(lockfile));
  const marker = path.join(staged, "lockfile.sha256");
  const recorded = (await readFile(await physical(marker), "utf8")).trim();
  if (recorded !== lockDigest) throw new Error("OFFLINE_DEPENDENCY_LOCKFILE_MISMATCH");
  await physical(path.join(staged, "node_modules"));
}

type Manifest = {dependencies?:Record<string,string>;devDependencies?:Record<string,string>;optionalDependencies?:Record<string,string>;peerDependencies?:Record<string,string>;workspaces?:unknown};
type LockEntry = {version?:string;integrity?:string;link?:boolean};
type Lock = {lockfileVersion?:number;packages?:Record<string,LockEntry>};
async function existsPhysical(p:string):Promise<boolean>{
  try{await lstat(p);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return false;throw e;}
  await physical(p);return true;
}
async function assertWorkspaceDependencies(workspaceRoot:string,stage?:string):Promise<OperationalReadinessReport["dependency"]>{
  const workspace=await physical(workspaceRoot);
  const manifestPath=path.join(workspace,'package.json'),lockPath=path.join(workspace,'package-lock.json');
  const hasManifest=await existsPhysical(manifestPath),hasLock=await existsPhysical(lockPath);
  if(!hasManifest&&!hasLock){if(stage)throw Error('OFFLINE_DEPENDENCY_STAGE_WITHOUT_MANIFEST');return 'NOT_REQUIRED';}
  if(!hasManifest)throw Error('REQUIRED_DEPENDENCY_MANIFEST_UNAVAILABLE');
  const pkg=JSON.parse(await readFile(manifestPath,'utf8')) as Manifest;
  if(!pkg||typeof pkg!=='object'||Array.isArray(pkg))throw Error('REQUIRED_DEPENDENCY_MANIFEST_INVALID');
  if(pkg.workspaces)throw Error('WORKSPACE_DEPENDENCY_LAYOUT_REQUIRES_EXPLICIT_VERIFICATION');
  const required={...(pkg.dependencies??{}),...(pkg.devDependencies??{}),...(pkg.optionalDependencies??{}),...(pkg.peerDependencies??{})};
  const names=Object.keys(required);
  if(!hasLock){if(names.length||stage)throw Error('REQUIRED_DEPENDENCY_LOCKFILE_UNAVAILABLE');return 'NOT_REQUIRED';}
  const lock=JSON.parse(await readFile(lockPath,'utf8')) as Lock;
  if(!lock||!lock.packages||!Number.isInteger(lock.lockfileVersion)||!Object.hasOwn(lock.packages,''))throw Error('REQUIRED_DEPENDENCY_LOCKFILE_INVALID');
  if(stage)await assertOfflineStage(workspace,stage);
  if(!names.length&&Object.keys(lock.packages).length===1&&!stage)return 'NOT_REQUIRED';
  const modules=path.join(workspace,'node_modules');
  if(!await existsPhysical(modules))throw Error('REQUIRED_DEPENDENCY_WORKSPACE_UNAVAILABLE');
  const installedLockPath=path.join(modules,'.package-lock.json');
  if(!await existsPhysical(installedLockPath))throw Error('REQUIRED_DEPENDENCY_WORKSPACE_UNAVAILABLE');
  const installedLock=JSON.parse(await readFile(installedLockPath,'utf8')) as Lock;
  if(!installedLock.packages||!Number.isInteger(installedLock.lockfileVersion))throw Error('REQUIRED_DEPENDENCY_INSTALLED_LOCKFILE_INVALID');
  for(const name of names){
    if(!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name)||name.split('/').some(x=>x==='.'||x==='..'))throw Error('INVALID_DEPENDENCY_NAME');
    const key='node_modules/'+name,entry=lock.packages[key],record=installedLock.packages[key];
    const manifest=path.join(modules,...name.split('/'),'package.json');
    if(!await existsPhysical(manifest))throw Error('REQUIRED_DEPENDENCY_WORKSPACE_UNAVAILABLE:'+name);
    const installed=JSON.parse(await readFile(manifest,'utf8')) as {name?:string;version?:string};
    if(entry?.link||record?.link||installed.name!==name||!installed.version||installed.version!==entry?.version||installed.version!==record?.version||(entry.integrity!==undefined&&record.integrity!==entry.integrity))throw Error('REQUIRED_DEPENDENCY_IDENTITY_MISMATCH:'+name);
  }
  return 'OFFLINE_STAGED';
}

export async function assertOperationalReadiness(options: OperationalReadinessOptions): Promise<OperationalReadinessReport> {
  const env = options.env ?? process.env;
  await assertWritable(options.proofRoot);
  const dependency=await assertWorkspaceDependencies(options.workspaceRoot,options.dependencyStage);
  // No native trusted external-identity receipt is provided by this local adapter.
  // Absence of a startup error is not authentication evidence.
  if(env.GACM_REQUIRED_EXTERNAL_IDENTITY==='1')throw Error('REQUIRED_EXTERNAL_IDENTITY_UNAVAILABLE');
  const mcp=env.GACM_OPTIONAL_MCP_STARTUP_ERROR?'OPTIONAL_IDENTITY_UNAVAILABLE':'NOT_CONFIGURED';
  return { dependency, proof: "WRITABLE", optionalMcp: mcp };
}
