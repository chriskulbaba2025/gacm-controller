/**
 * GACM pre-approved sequential batch coordinator.
 * The existing controller supplies authenticated approval, same-worktree
 * execution, independent verification and deterministic scope checks.
 */
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export type BatchOutcome = 'PASS' | 'FAIL' | 'HOLD';
export type Phase = 'PENDING' | 'EXECUTING' | 'VERIFYING' | 'REPAIRING' | 'COMPLETE' | 'FAIL' | 'HOLD';
export type ExecutionMode = 'INITIAL_BUILD' | 'INDEPENDENT_CHECK_REPAIR' | 'EXECUTOR_RECOVERY';
export type ApprovalResult = { status: BatchOutcome; authorityId: string; digest: string };
export type Candidate = { workspaceId: string; sourceSha: string; changeDigest: string; changedPaths: string[] };
export type ExecutionReceipt = { runId: string; candidate: Candidate; model: string; effort: string; status: 'EXECUTED' | 'BLOCKED'; failureReason?: string; actualSpendUsd?: number; scopeEvidence?: {attempt:number;operationId:string;planDigest:string;recipeDigest:string;contractDigest:string;before:Record<string,string>;logSha256:string;finalSha256:string} };
export type VerificationReceipt = { status: BatchOutcome; issuerRole: string; runId: string; changeDigest: string; contractDigest: string; evidenceRefs: string[]; defectFamily?: string; reason?: string;
  /** Independent verifier's typed recovery recommendation. It never changes the candidate or authorizes Builder execution. */
  failureClass?: 'INFRASTRUCTURE'|'INTERRUPTED'|'PRODUCT_DEFECT'|'VERIFIER_DEFECT'|'SECURITY_SCOPE'|'AUTHORITY'|'BUDGET'|'UNKNOWN';
  recoveryDisposition?: 'RETRY_VERIFICATION'|'NONE';
  objectiveId?: string; receiptObjectiveId?: string; receiptCandidateDigest?: string; criteria?: Record<string,string>;
  authorityCurrent?: boolean; receiptValid?: boolean;
};
export type VerificationRecovery = {schema:'GACM_VERIFICATION_RECOVERY_V1';maxRetries:1|2;eligibleFailures:Array<'INFRASTRUCTURE'|'INTERRUPTED'>;effectScope:'LOCAL_ZERO_SPEND'};
export type FrozenTranche = {
  id: string; objective: string; verificationContractDigest: string; executionRecipeDigest: string;
  allowedPaths: string[]; forbiddenPaths: string[]; maxAttempts: number; verificationRecovery?: VerificationRecovery;
};
export type SignedExistingWorkspace = {workspacePath:string;executionBranch:string;bindingSha256:string;initialCandidateDigest:string};
export type StandingAuthority = {schema:'GACM_STANDING_WORKFLOW_V1';governanceCommit:string;governanceDigest:string;principalId:string};
export type BatchPlan = {
  schema: 'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1';
  batchId: string; project: string; repository: string; startSha: string; approvedBranch: string;
  existingWorkspace?: SignedExistingWorkspace;
  originalObjective?: string; requiredCriteria?: string[];
  projectAttachmentDigest?: string; governanceCommit?: string; governanceDigest?: string;
  businessDispatch?: 'BUSINESS_MCP_V1';
  standingAuthority?: StandingAuthority;
  model: 'gpt-5.6-luna'|'gpt-5.6-terra'; reasoningEffort: 'medium';
  readinessProtocol?: {schema:string;policyDigest:string;receiptPath:string;policyPath:string;minimumIndependentScore:number};
  maxExecutions: number; maxDurationSeconds: number; maxSessionDurationSeconds?: number;
  maxProviderSpendUsd: number; estimatedProviderSpendUsd?: number;
  permitsProductionMutation: false; permitsPushMergeDeployPublish: false; permitsSubagents: false;
  tranches: FrozenTranche[];
  approval: {approverId: string;authorityRecord: string;frozenDigest: string};
};
export type BatchState = {
  schema: 'GACM_SEQUENTIAL_BATCH_STATE_V1'; batchId: string; frozenDigest: string;
  phase: Phase; trancheIndex: number; attempts: Record<string,number>;
  familyAttempts: Record<string,number>; executionCount: number; startedAt: string;
  reservedSpendUsd: number; actualSpendUsd: number;
  inFlight: {trancheId:string;operationId:string;runId?:string;receipt?:ExecutionReceipt;verificationRetries?:number}|null;
  accepted: Array<{trancheId:string;runId:string;workspaceId:string;changeDigest:string;evidenceRefs:string[]}>;
  lastCandidate: Candidate|null;
  intents?: Array<{operationId:string;trancheId:string;kind:'BUILDER'|'VERIFICATION';runId?:string;candidateDigest?:string}>;
  outcomes?: Array<{operationId:string;kind:'BUILDER'|'VERIFICATION';status:string;candidateDigest?:string;evidenceRefs?:string[]}>;
  reason?: string;
};
export interface BatchAdapters {
  verifyApproval(plan:BatchPlan,digest:string,batchStartedAt?:string):Promise<ApprovalResult>;
  preflight(plan:BatchPlan,state:BatchState):Promise<void>;
  execute(plan:BatchPlan,tranche:FrozenTranche,attempt:number,operationId:string,prior:Candidate|null,mode?:ExecutionMode):Promise<ExecutionReceipt>;
  verify(plan:BatchPlan,tranche:FrozenTranche,receipt:ExecutionReceipt):Promise<VerificationReceipt>;
  resumeVerification?(plan:BatchPlan,tranche:FrozenTranche,receipt:ExecutionReceipt):Promise<VerificationReceipt>;
  verifyCandidateScope(plan:BatchPlan,tranche:FrozenTranche,receipt:ExecutionReceipt):Promise<void>;
  revalidateAccepted(plan:BatchPlan,state:BatchState,candidate:Candidate):Promise<{
    status:BatchOutcome;issuerRole:string;candidateChangeDigest:string;acceptedTrancheIds:string[];evidenceRefs:string[];criteria?:Record<string,string>;
  }>;
  /** Reconcile the exact executor boundary before any recovery retry. */
  reconcileExecutionEffect?(plan:BatchPlan,state:BatchState):Promise<'NO_EFFECT'|'RECONCILED'|'UNKNOWN'>;
}
function verifierRecoveryAllowed(tranche:FrozenTranche,result:VerificationReceipt):boolean {
  if(tranche.verificationRecovery?.eligibleFailures.some(x=>result.defectFamily?.startsWith(x+'_FAILURE')))
    return true;
  return result.failureClass !== undefined &&
    (result.failureClass==='INFRASTRUCTURE'||result.failureClass==='INTERRUPTED') &&
    result.recoveryDisposition==='RETRY_VERIFICATION';
}
function persistedVerificationInterruption(state:BatchState):boolean {
  return state.reason?.startsWith('VERIFICATION_INTERRUPTED:')===true;
}
function terminalReliabilityAcceptance(plan:BatchPlan,tranche:FrozenTranche,result:VerificationReceipt,candidate:Candidate,priorCriteria:Record<string,string>):boolean {
 if(tranche.id!==plan.tranches[plan.tranches.length-1]?.id)return true;
 // Previously signed plans without an explicit objective/criteria keep their original signed-check contract.
 if(plan.originalObjective===undefined&&plan.requiredCriteria===undefined)return true;
 if(typeof plan.originalObjective!=="string"||!plan.originalObjective.trim()||
 result.objectiveId!==plan.originalObjective||result.receiptObjectiveId!==plan.originalObjective||
 result.receiptCandidateDigest!==candidate.changeDigest||result.issuerRole!=="INDEPENDENT_VERIFIER"||!result.authorityCurrent||!result.receiptValid)return false;
 if(plan.requiredCriteria===undefined)return true; // historical signed objective; every tranche already independently checked
 const criteria={...priorCriteria,...result.criteria};
 return plan.requiredCriteria.length>0&&plan.requiredCriteria.every(id=>Object.hasOwn(criteria,id)&&criteria[id]==="PASS");
}
export function canonical(value:unknown):string {
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value !== null && typeof value === 'object')return '{'+Object.entries(value as Record<string,unknown>)
    .sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}';
  return JSON.stringify(value);
}
export function frozenDigest(plan:BatchPlan):string {
  const {approval:_approval,...frozen}=plan;
  return createHash('sha256').update(canonical(frozen)).digest('hex');
}
export function assertPlan(plan:BatchPlan):void {
  if(plan.schema!=='GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1'|| !/^[A-Za-z0-9._-]{3,120}$/.test(plan.batchId))
    throw Error('INVALID_BATCH_ID');
  if(!plan.project||!plan.repository||!plan.approvedBranch|| !/^[a-f0-9]{40}$/.test(plan.startSha))
    throw Error('MISSING_FROZEN_REPOSITORY_IDENTITY');
  if(plan.projectAttachmentDigest!==undefined||plan.governanceCommit!==undefined||plan.governanceDigest!==undefined){
    if(!/^[a-f0-9]{64}$/.test(plan.projectAttachmentDigest??"")||
      !/^[a-f0-9]{40}$/.test(plan.governanceCommit??"")||
      !/^[a-f0-9]{64}$/.test(plan.governanceDigest??"")||
      plan.businessDispatch!==undefined||plan.standingAuthority!==undefined)
      throw Error('INVALID_ATTACHED_BATCH_AUTHORITY');
  }
  if(plan.businessDispatch!==undefined&&(plan.businessDispatch!=='BUSINESS_MCP_V1'||plan.project!=='prysm'||!plan.existingWorkspace))
    throw Error('INVALID_BUSINESS_DISPATCH_SCOPE');
  if(plan.existingWorkspace!==undefined){
    const w=plan.existingWorkspace;
    if(!w||Object.keys(w).sort().join(',')!=='bindingSha256,executionBranch,initialCandidateDigest,workspacePath'||
       typeof w.workspacePath!=='string'||!path.isAbsolute(w.workspacePath)||typeof w.executionBranch!=='string'||!w.executionBranch||
       !/^[a-f0-9]{64}$/.test(w.bindingSha256)||!/^[a-f0-9]{64}$/.test(w.initialCandidateDigest))throw Error('INVALID_SIGNED_WORKSPACE_BINDING');
  }
  if(!['gpt-5.6-luna','gpt-5.6-terra'].includes(plan.model)||plan.reasoningEffort!=='medium')throw Error('UNAUTHORIZED_MODEL_OR_EFFORT');
  // Terra is an explicit signed-plan selection, never an escalation from an existing Luna batch.
  // Restrict the opt-in to the currently verified local product admission mechanism.
  if(plan.model==='gpt-5.6-terra'){
    const r=plan.readinessProtocol;
    if(!plan.projectAttachmentDigest||!plan.existingWorkspace||plan.businessDispatch!==undefined||plan.standingAuthority!==undefined||
       plan.project==='charter-maintenance'||/(?:^|[/:])(?:gacm-trial|gacm-controller|gacm-qualification-sandbox)(?:\.git)?$/i.test(plan.repository)||
       plan.maxProviderSpendUsd!==0||(plan.estimatedProviderSpendUsd??0)!==0||
       !r||r.schema!=='GACM_DESIGN_READINESS_PROTOCOL_V1'||!/^[a-f0-9]{64}$/.test(r.policyDigest)||
       r.receiptPath!=='plans/'+plan.batchId+'.readiness.json'||typeof r.policyPath!=='string'||!r.policyPath||
       !Number.isSafeInteger(r.minimumIndependentScore)||r.minimumIndependentScore<97||r.minimumIndependentScore>100||
       typeof plan.originalObjective!=='string'||!plan.originalObjective.trim()||!plan.requiredCriteria?.length)
      throw Error('UNAUTHORIZED_TERRA_SCOPE');
  }
  if(!Number.isFinite(plan.maxProviderSpendUsd)||plan.maxProviderSpendUsd<0||plan.maxProviderSpendUsd>50||
      (plan.estimatedProviderSpendUsd!==undefined&&(!Number.isFinite(plan.estimatedProviderSpendUsd)||plan.estimatedProviderSpendUsd<0||plan.estimatedProviderSpendUsd>plan.maxProviderSpendUsd))||
      plan.permitsProductionMutation!==false||
      plan.permitsPushMergeDeployPublish!==false||plan.permitsSubagents!==false)
    throw Error('UNAUTHORIZED_SIDE_EFFECT_OR_COST');
  if(!Number.isSafeInteger(plan.maxExecutions)||plan.maxExecutions<1||plan.maxExecutions>100||
      !Number.isSafeInteger(plan.maxDurationSeconds)||plan.maxDurationSeconds<1||plan.maxDurationSeconds>28800||
      (plan.maxSessionDurationSeconds!==undefined&&(!Number.isSafeInteger(plan.maxSessionDurationSeconds)||
       plan.maxSessionDurationSeconds<1||plan.maxSessionDurationSeconds>3600||plan.maxSessionDurationSeconds>plan.maxDurationSeconds)))
    throw Error('INVALID_BATCH_BOUNDS');
  if(!Array.isArray(plan.tranches)||plan.tranches.length<2||plan.tranches.length>plan.maxExecutions)
    throw Error('INVALID_BATCH_LENGTH');
  if(!plan.approval||!plan.approval.authorityRecord||!plan.approval.approverId||
      plan.approval.frozenDigest!==frozenDigest(plan))throw Error('INVALID_FROZEN_APPROVAL_DIGEST');
  // The first shared-execution version is deliberately read-only and zero incremental spend.
  if(plan.businessDispatch==='BUSINESS_MCP_V1'&&(plan.maxProviderSpendUsd!==0||(plan.estimatedProviderSpendUsd??0)!==0||
     plan.tranches.some(t=>!Array.isArray(t.forbiddenPaths)||!t.forbiddenPaths.includes('**'))))
    throw Error('BUSINESS_PILOT_READ_ONLY_ZERO_SPEND_REQUIRED');
  if(plan.standingAuthority!==undefined){
    const w=plan.standingAuthority;
    if(!w||Object.keys(w).sort().join(',')!=='governanceCommit,governanceDigest,principalId,schema'||
       w.schema!=='GACM_STANDING_WORKFLOW_V1'||!/^[a-f0-9]{40}$/.test(w.governanceCommit)||
       !/^[a-f0-9]{64}$/.test(w.governanceDigest)||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(w.principalId)||
       plan.businessDispatch!=='BUSINESS_MCP_V1'||plan.project!=='prysm'||!plan.existingWorkspace||
       plan.maxExecutions!==2||plan.tranches.length!==2||plan.tranches.some(t=>t.maxAttempts!==1)||
       plan.maxDurationSeconds>3600||(plan.maxSessionDurationSeconds??900)>600||
       !/^standing-[a-z0-9][a-z0-9-]{1,80}[a-z0-9]$/.test(plan.approval.authorityRecord))
      throw Error('STANDING_WORKFLOW_SCOPE_DENIED');
  }
  if(plan.requiredCriteria!==undefined&&(!Array.isArray(plan.requiredCriteria)||!plan.requiredCriteria.length||
     typeof plan.originalObjective!=="string"||!plan.originalObjective.trim()||
     plan.requiredCriteria.some(x=>typeof x!=="string"||!x.trim())||new Set(plan.requiredCriteria).size!==plan.requiredCriteria.length))
    throw Error('INVALID_FROZEN_OBJECTIVE_CRITERIA');
  const ids=new Set<string>();
  for(const t of plan.tranches){
    if(!t.id||ids.has(t.id)||!t.objective|| !/^[a-f0-9]{64}$/.test(t.verificationContractDigest)|| !/^[a-f0-9]{64}$/.test(t.executionRecipeDigest))
      throw Error('INVALID_TRANCHE');
    ids.add(t.id);
    if(!Number.isSafeInteger(t.maxAttempts)||t.maxAttempts<1||t.maxAttempts>3)throw Error('INVALID_RETRY_BOUND');
    if(!Array.isArray(t.allowedPaths)||!t.allowedPaths.length||!Array.isArray(t.forbiddenPaths))
      throw Error('INVALID_SCOPE');
    if([...t.allowedPaths,...t.forbiddenPaths].some(x=>!x||x.startsWith('/')||x.includes('..')||x.includes('\\'))||
       t.allowedPaths.some(x=>x==='.git'||x.startsWith('.git/')))throw Error('UNSAFE_PATH_PATTERN');
    if(t.verificationRecovery!==undefined){
      const r=t.verificationRecovery;
      if(!r||r.schema!=='GACM_VERIFICATION_RECOVERY_V1'||!Number.isInteger(r.maxRetries)||r.maxRetries<1||r.maxRetries>2||
        r.effectScope!=='LOCAL_ZERO_SPEND'||!Array.isArray(r.eligibleFailures)||!r.eligibleFailures.length||
        r.eligibleFailures.some(x=>x!=='INFRASTRUCTURE'&&x!=='INTERRUPTED')||
        (plan.maxProviderSpendUsd!==0)||plan.businessDispatch!==undefined)
        throw Error('INVALID_VERIFICATION_RECOVERY_OPT_IN');
    }
  }
}
export class JsonBatchStateStore {
  constructor(private readonly directory:string){}
  private filename(batchId:string){return path.join(this.directory,batchId+'.json');}
  async load(batchId:string):Promise<BatchState|null>{
    try{return JSON.parse(await readFile(this.filename(batchId),'utf8')) as BatchState;}
    catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;}
  }
  async save(state:BatchState):Promise<void>{
    await mkdir(this.directory,{recursive:true});
    const target=this.filename(state.batchId);
    const tmp=target+'.tmp-'+process.pid+'-'+createHash('sha256').update(state.inFlight?.operationId||state.phase).digest('hex').slice(0,10);
    // `canonical` is the approval/digest serializer. It intentionally emits
    // deterministic text for every value, but `undefined` is not valid JSON.
    // Persist state through the JSON serializer so optional fields are omitted
    // and the native status reader can always reload terminal state.
    await writeFile(tmp,JSON.stringify(state,null,2)+'\n',{encoding:'utf8',flag:'wx'});
    await rename(tmp,target);
  }
  async withLock<T>(batchId:string,fn:()=>Promise<T>):Promise<T>{
    await mkdir(this.directory,{recursive:true});
    const name=this.filename(batchId)+'.lock';
    const handle=await open(name,'wx');
    try{return await fn();} finally {await handle.close();await rm(name);}
  }
}
export class BatchCoordinator {
  constructor(private readonly adapters:BatchAdapters,private readonly store:JsonBatchStateStore,
    private readonly now:()=>Date=()=>new Date()){}
  private expired(plan:BatchPlan,state:BatchState):boolean{
    return this.now().getTime()-Date.parse(state.startedAt)>=plan.maxDurationSeconds*1000;
  }
  async run(plan:BatchPlan):Promise<BatchState>{
    assertPlan(plan);
    return this.store.withLock(plan.batchId,()=>this.runLocked(plan));
  }
  private async runLocked(plan:BatchPlan):Promise<BatchState>{
    const digest=frozenDigest(plan);
    const prior=await this.store.load(plan.batchId);
    let s:BatchState=prior??{schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:plan.batchId,frozenDigest:digest,
      phase:'PENDING',trancheIndex:0,attempts:{},familyAttempts:{},executionCount:0,startedAt:this.now().toISOString(),
      reservedSpendUsd:0,actualSpendUsd:0,inFlight:null,accepted:[],lastCandidate:null,intents:[],outcomes:[]};
    s.reservedSpendUsd??=0;s.actualSpendUsd??=0;
    s.intents??=[];s.outcomes??=[];
    if(s.schema!=='GACM_SEQUENTIAL_BATCH_STATE_V1'||s.batchId!==plan.batchId||s.frozenDigest!==digest)
      throw Error('BATCH_IDENTITY_OR_CONTRACT_DRIFT');
    const stop=async(reason:string,phase:'HOLD'|'FAIL'='HOLD')=>{
      s.phase=phase;s.reason=reason;await this.store.save(s);return s;
    };
  if(s.phase==='COMPLETE'||s.phase==='FAIL')return s;
  // Normal and restarted verification share the same acceptance boundary.
  const acceptVerified=async(tranche:FrozenTranche,receipt:ExecutionReceipt,result:VerificationReceipt):Promise<string|undefined>=>{
    if(tranche.id!==plan.tranches[s.trancheIndex]?.id||canonical(s.accepted.map(x=>x.trancheId))!==canonical(plan.tranches.slice(0,s.trancheIndex).map(x=>x.id)))return 'ACCEPTED_TRANCHE_SEQUENCE_DRIFT';
    const candidate=receipt.candidate;
    if(result.status!=='PASS'||result.runId!==receipt.runId||result.changeDigest!==candidate.changeDigest||
       result.contractDigest!==tranche.verificationContractDigest||result.issuerRole!=='INDEPENDENT_VERIFIER'||!result.evidenceRefs?.length)
      return 'INVALID_OR_SELF_ISSUED_VERIFICATION';
    if(this.expired(plan,s))return 'BATCH_DURATION_LIMIT';
    let priorCriteria:Record<string,string>={};let refs=[...result.evidenceRefs];
    if(s.accepted.length){
      const cont=await this.adapters.revalidateAccepted(plan,s,candidate);
      if(cont.status!=='PASS'||cont.issuerRole!=='INDEPENDENT_VERIFIER'||cont.candidateChangeDigest!==candidate.changeDigest||
         !cont.evidenceRefs?.length||canonical(cont.acceptedTrancheIds)!==canonical(s.accepted.map(x=>x.trancheId)))
        return 'ACCEPTED_TRANCHE_CURRENTNESS_FAILED';
      priorCriteria=cont.criteria??{};refs=[...new Set([...refs,...cont.evidenceRefs])];
    }
    if(!terminalReliabilityAcceptance(plan,tranche,result,candidate,priorCriteria))return 'TERMINAL_OBJECTIVE_ACCEPTANCE_HOLD';
    const checked=await this.adapters.verifyApproval(plan,digest,s.startedAt);
    if(checked.status!=='PASS'||checked.authorityId!==plan.approval.authorityRecord||checked.digest!==digest)
      return plan.standingAuthority?'STANDING_AUTHORITY_REVOKED_BEFORE_ACCEPTANCE':plan.projectAttachmentDigest?'ATTACHED_AUTHORITY_REVOKED_BEFORE_ACCEPTANCE':'APPROVAL_REVOKED_OR_DRIFT';
    if(this.expired(plan,s))return 'BATCH_DURATION_LIMIT';
    s.lastCandidate=candidate;s.inFlight=null;
    s.accepted.push({trancheId:tranche.id,runId:receipt.runId,workspaceId:candidate.workspaceId,changeDigest:candidate.changeDigest,evidenceRefs:refs});
    s.trancheIndex++;s.phase=s.trancheIndex===plan.tranches.length?'COMPLETE':'PENDING';delete s.reason;
    await this.store.save(s);
  };
  if(s.inFlight?.receipt?.status==='EXECUTED'){
    const tranche=plan.tranches.find(t=>t.id===s.inFlight?.trancheId);
    if(!tranche||(!tranche.verificationRecovery&&!persistedVerificationInterruption(s)))
      return stop('VERIFICATION_RESTART_RECONCILIATION_UNAVAILABLE');
    if(this.expired(plan,s))return stop('BATCH_DURATION_LIMIT');
    const persisted=s.inFlight.receipt;
    if(tranche.id!==plan.tranches[s.trancheIndex]?.id||s.inFlight.runId!==persisted.runId||persisted.model!==plan.model||persisted.effort!==plan.reasoningEffort||
       persisted.candidate.sourceSha!==plan.startSha||!persisted.candidate.workspaceId||! /^[a-f0-9]{64}$/.test(persisted.candidate.changeDigest)||
       (s.lastCandidate&&s.lastCandidate.workspaceId!==persisted.candidate.workspaceId))
      return stop('VERIFICATION_RESTART_RECEIPT_IDENTITY_DRIFT');
    const restartApproval=await this.adapters.verifyApproval(plan,digest,s.startedAt);
    if(restartApproval.status!=='PASS'||restartApproval.digest!==digest||restartApproval.authorityId!==plan.approval.authorityRecord)
      return stop('VERIFICATION_RESTART_APPROVAL_MISSING_STALE_OR_UNTRUSTED');
    // Preflight must inspect the exact in-flight candidate before a verifier
    // restart.  Passing a projected state keeps normal continuation checks
    // fail-closed while allowing the durable executed receipt to be the
    // candidate that preflight reconciles.
    const restartState={...s,lastCandidate:s.inFlight.receipt.candidate};
    try{await this.adapters.preflight(plan,restartState);}catch(error){
      return stop('VERIFICATION_RESTART_PREFLIGHT_FAILED:'+String(error instanceof Error?error.message:error));
    }
    if(this.expired(plan,s))return stop('BATCH_DURATION_LIMIT');
    const resume=this.adapters.resumeVerification?.bind(this.adapters)??this.adapters.verify.bind(this.adapters);
    let result:VerificationReceipt;
    try{
      result=await resume(plan,tranche,persisted);
      while(result.status==='HOLD'&&verifierRecoveryAllowed(tranche,result)){
        if(this.expired(plan,s))return stop('BATCH_DURATION_LIMIT');
        const retries=(s.inFlight.verificationRetries??0)+1;
        if(retries>(tranche.verificationRecovery?.maxRetries??2))break;
        s.inFlight.verificationRetries=retries;s.intents!.push({operationId:s.inFlight.operationId+':verify:'+retries,trancheId:tranche.id,kind:'VERIFICATION',runId:persisted.runId,candidateDigest:persisted.candidate.changeDigest});
        await this.store.save(s);result=await this.adapters.verify(plan,tranche,persisted);
        s.outcomes!.push({operationId:s.inFlight.operationId+':verify:'+retries,kind:'VERIFICATION',status:result.status,candidateDigest:persisted.candidate.changeDigest,evidenceRefs:result.evidenceRefs});
      }
    }catch(error){return stop('VERIFICATION_INTERRUPTED:'+String(error instanceof Error?error.message:error));}
    if(result.status!=='PASS')return stop(result.reason||'VERIFICATION_RESTART_HOLD');
    const failure=await acceptVerified(tranche,persisted,result);
    if(failure){s.lastCandidate=persisted.candidate;s.inFlight=null;return stop(failure);}
    if(s.trancheIndex===plan.tranches.length)return s;
  }
  let recoveringExecutor=false;
  if(s.phase==='HOLD'){
    // A runtime executor can fail before producing any candidate or provider
    // effect.  Reconcile that exact boundary once, then resume the frozen
    // plan without changing its digest or approval.  Any candidate mutation,
    // non-executor hold, or missing in-flight record remains terminal.
    recoveringExecutor=Boolean(s.reason?.startsWith('EXECUTOR_BLOCKED:')&&s.inFlight);
    if(recoveringExecutor){
      if(!this.adapters.reconcileExecutionEffect)
        return stop('EXECUTOR_EFFECT_RECONCILIATION_UNAVAILABLE');
      const recoveryApproval=await this.adapters.verifyApproval(plan,digest,s.startedAt);
      if(recoveryApproval.status!=='PASS'||recoveryApproval.digest!==digest||recoveryApproval.authorityId!==plan.approval.authorityRecord)
        return stop('APPROVAL_MISSING_STALE_OR_UNTRUSTED');
      try{await this.adapters.preflight(plan,s);}catch(error){
        return stop('EXECUTOR_RECOVERY_BINDING_UNAVAILABLE:'+String(error instanceof Error?error.message:error));
      }
      if(await this.adapters.reconcileExecutionEffect(plan,s)==='UNKNOWN')
        return stop('EXECUTOR_EFFECT_RECONCILIATION_UNRESOLVED');
      s.reason='RECOVERY_RECONCILIATION_PENDING';s.phase='PENDING';s.inFlight=null;await this.store.save(s);
    }else return s;
  }
    if(s.inFlight){
      const pending=plan.tranches.find(t=>t.id===s.inFlight?.trancheId);
      if(!pending?.verificationRecovery)return stop('INTERRUPTED_ACTION_REQUIRES_EXACT_EFFECT_RECONCILIATION');
      if(!s.inFlight.receipt){
        if(!this.adapters.reconcileExecutionEffect)return stop('EXECUTOR_EFFECT_RECONCILIATION_UNAVAILABLE');
        const effect=await this.adapters.reconcileExecutionEffect(plan,s);
        if(effect!=='NO_EFFECT')return stop(effect==='UNKNOWN'?'EXECUTOR_EFFECT_RECONCILIATION_UNRESOLVED':'EXECUTOR_EFFECT_ALREADY_RECONCILED');
        s.attempts[pending.id]=Math.max(0,(s.attempts[pending.id]||1)-1);s.executionCount=Math.max(0,s.executionCount-1);
        s.outcomes.push({operationId:s.inFlight.operationId,kind:'BUILDER',status:'NO_EFFECT_RECONCILED'});
        s.inFlight=null;s.phase='PENDING';await this.store.save(s);
      }else if(s.inFlight.receipt.status!=='EXECUTED')return stop('EXECUTOR_EFFECT_RECONCILIATION_UNRESOLVED');
      else s.phase='VERIFYING';
    }
    try{
      const approval=await this.adapters.verifyApproval(plan,digest,s.startedAt);
      if(approval.status!=='PASS'||approval.digest!==digest||approval.authorityId!==plan.approval.authorityRecord)
        return stop('APPROVAL_MISSING_STALE_OR_UNTRUSTED');
      while(s.trancheIndex<plan.tranches.length){
        if(this.expired(plan,s))return stop('BATCH_DURATION_LIMIT');
        if(s.executionCount>=plan.maxExecutions)return stop('BATCH_EXECUTION_BUDGET_EXHAUSTED');
        const tranche=plan.tranches[s.trancheIndex];
        const attempt=(s.attempts[tranche.id]||0)+1;
        if(attempt>tranche.maxAttempts)return stop('TRANCHE_REPAIR_BOUND_EXHAUSTED');
        const estimate=plan.estimatedProviderSpendUsd??0;
        if(s.reservedSpendUsd+estimate>plan.maxProviderSpendUsd)return stop('CUMULATIVE_EXPENDITURE_CEILING');
        const checked=await this.adapters.verifyApproval(plan,digest,s.startedAt);
        if(checked.status!=='PASS'||checked.digest!==digest||checked.authorityId!==plan.approval.authorityRecord)
          return stop('APPROVAL_REVOKED_OR_DRIFT');
        await this.adapters.preflight(plan,s);
        if(this.expired(plan,s))return stop('BATCH_DURATION_LIMIT');
        if(plan.standingAuthority||plan.projectAttachmentDigest){
          const rechecked=await this.adapters.verifyApproval(plan,digest,s.startedAt);
          if(rechecked.status!=='PASS'||rechecked.authorityId!==plan.approval.authorityRecord||rechecked.digest!==digest)
            return stop(plan.standingAuthority?'STANDING_AUTHORITY_REVOKED_BEFORE_ACTION':'ATTACHED_AUTHORITY_REVOKED_BEFORE_ACTION');
        }
        if(this.expired(plan,s))return stop('BATCH_DURATION_LIMIT');
        s.phase=attempt===1?'EXECUTING':'REPAIRING';
        const opId=createHash('sha256').update(digest+':'+tranche.id+':'+attempt).digest('hex');
        s.inFlight={trancheId:tranche.id,operationId:opId,verificationRetries:0};
        s.intents.push({operationId:opId,trancheId:tranche.id,kind:'BUILDER'});
        s.attempts[tranche.id]=attempt;s.executionCount++;s.reservedSpendUsd+=estimate;
        await this.store.save(s);
        const mode:ExecutionMode=recoveringExecutor&&attempt>1?'EXECUTOR_RECOVERY':
          attempt>1?'INDEPENDENT_CHECK_REPAIR':'INITIAL_BUILD';
        const receipt=await this.adapters.execute(plan,tranche,attempt,opId,s.lastCandidate,mode);
        // Recovery is a one-dispatch context. A later retry, if required by
        // an independent check, must be classified as independent repair.
        if(recoveringExecutor){s.reason=undefined;recoveringExecutor=false;}
        s.inFlight.runId=receipt.runId;s.inFlight.receipt=receipt;await this.store.save(s);
        if(receipt.actualSpendUsd!==undefined){
          if(!Number.isFinite(receipt.actualSpendUsd)||receipt.actualSpendUsd<0||s.actualSpendUsd+receipt.actualSpendUsd>plan.maxProviderSpendUsd)
            return stop('ACTUAL_EXPENDITURE_CEILING');
          s.actualSpendUsd+=receipt.actualSpendUsd;
        } else if(estimate>0)return stop('COST_RECEIPT_UNAVAILABLE');
        if(receipt.model!==plan.model||receipt.effort!==plan.reasoningEffort)return stop('EXECUTOR_MODEL_DRIFT');
        if(receipt.candidate.sourceSha!==plan.startSha||!receipt.candidate.workspaceId||
           !/^[a-f0-9]{64}$/.test(receipt.candidate.changeDigest)||
           (s.lastCandidate&&s.lastCandidate.workspaceId!==receipt.candidate.workspaceId))
          return stop('WORKSPACE_OR_CANDIDATE_IDENTITY_DRIFT');
        if(receipt.status!=='EXECUTED')return stop('EXECUTOR_BLOCKED:'+(receipt.failureReason||'UNKNOWN'));
        if(this.expired(plan,s))return stop('BATCH_DURATION_LIMIT');
        if(plan.standingAuthority||plan.projectAttachmentDigest){
          const rechecked=await this.adapters.verifyApproval(plan,digest,s.startedAt);
          if(rechecked.status!=='PASS'||rechecked.authorityId!==plan.approval.authorityRecord||rechecked.digest!==digest)
            return stop(plan.standingAuthority?'STANDING_AUTHORITY_REVOKED_BEFORE_VERIFICATION':'ATTACHED_AUTHORITY_REVOKED_BEFORE_VERIFICATION');
        }
        await this.adapters.verifyCandidateScope(plan,tranche,receipt);
        if(this.expired(plan,s))return stop('BATCH_DURATION_LIMIT');
        s.phase='VERIFYING';await this.store.save(s);
        let result:VerificationReceipt;
        try{result=await this.adapters.verify(plan,tranche,receipt);}
        catch(error){return stop('VERIFICATION_INTERRUPTED:'+String(error instanceof Error?error.message:error));}
        s.outcomes.push({operationId:opId,kind:'BUILDER',status:result.status,candidateDigest:receipt.candidate.changeDigest,evidenceRefs:result.evidenceRefs});
        while(result.status==='HOLD'&&verifierRecoveryAllowed(tranche,result)){
          const retries=(s.inFlight.verificationRetries??0)+1;
          const maxRetries=tranche.verificationRecovery?.maxRetries??2;
          if(retries>maxRetries)break;
          s.inFlight.verificationRetries=retries;
          s.intents.push({operationId:opId+':verify:'+retries,trancheId:tranche.id,kind:'VERIFICATION',runId:receipt.runId,candidateDigest:receipt.candidate.changeDigest});
          await this.store.save(s);
          try{result=await this.adapters.verify(plan,tranche,receipt);}
          catch(error){return stop('VERIFICATION_INTERRUPTED:'+String(error instanceof Error?error.message:error));}
          s.outcomes.push({operationId:opId+':verify:'+retries,kind:'VERIFICATION',status:result.status,candidateDigest:receipt.candidate.changeDigest,evidenceRefs:result.evidenceRefs});
        }
        if(result.runId!==receipt.runId||result.changeDigest!==receipt.candidate.changeDigest||
           result.contractDigest!==tranche.verificationContractDigest||
           result.issuerRole!=='INDEPENDENT_VERIFIER'||!result.evidenceRefs?.length)
          return stop('INVALID_OR_SELF_ISSUED_VERIFICATION');
        s.lastCandidate=receipt.candidate;
        s.inFlight=null;
        if(result.status==='PASS'){
          const failure=await acceptVerified(tranche,receipt,result);
          if(failure)return stop(failure);
          continue;
        }
        if(result.status==='HOLD')return stop(result.reason||'INDEPENDENT_VERIFICATION_HOLD');
        if(result.status!=='FAIL')return stop('UNKNOWN_VERIFICATION_RESULT');
        const family=result.defectFamily||'UNCLASSIFIED_VERIFICATION_FAILURE';
        s.familyAttempts[family]=(s.familyAttempts[family]||0)+1;
        await this.store.save(s);
        if(s.familyAttempts[family]>=3)return stop('THREE_FAILED_REPAIRS_RESET_DIAGNOSIS_REQUIRED');
        if(attempt>=tranche.maxAttempts)return stop('TRANCHE_REPAIR_BOUND_EXHAUSTED');
      }
      return s;
    }catch(e){return stop('BLOCKED:'+(e instanceof Error?e.message:String(e)));}
  }
}
