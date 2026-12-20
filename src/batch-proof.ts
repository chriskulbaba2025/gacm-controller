/** Common trusted proof-root selection and project-bound read-only batch status. */
import path from 'node:path';
import {trustedProofRoot} from './trusted-storage.js';
import {readFile} from 'node:fs/promises';
import {PROJECTS,batchProjectConfig} from './config.js';
import {assertBatchStateConsistency,canonical,frozenDigest,JsonBatchStateStore,type BatchPlan,type BatchState} from './batch-coordinator.js';

export type ReliabilityTerminalAcceptanceInput = {
 objectiveId:string; requiredCriteria:string[]; candidateDigest:string;
 authorityCurrent:boolean; receiptValid:boolean; issuerRole:string;
 receiptObjectiveId:string; receiptCandidateDigest:string; criteria:Record<string,string>;
};
export function evaluateReliabilityTerminalAcceptance(input:ReliabilityTerminalAcceptanceInput):'PASS'|'HOLD'{
 if(!input.authorityCurrent||!input.receiptValid||input.issuerRole!=='INDEPENDENT_VERIFIER')return 'HOLD';
 if(input.objectiveId!==input.receiptObjectiveId||input.candidateDigest!==input.receiptCandidateDigest)return 'HOLD';
 if(!input.requiredCriteria.length)return 'HOLD';
 return input.requiredCriteria.every(id=>input.criteria[id]==='PASS')?'PASS':'HOLD';
}
export type ReliabilityStatusInput = {
 batchId:string; originalObjective:string; phase:string; totalCheckpoints:number;
 acceptedCheckpointIds:string[]; currentCheckpointId:string|null; candidateDigest:string;
 executionCount:number; maxExecutions:number; currentAttempts:number; maxAttempts:number;
 reasonClass:string; reason:string; nextAllowedAction:string; deadline:string|null; evidenceRefs:string[];
};
export type ReliabilityStatus = {
 batchId:string; originalObjective:string; phase:string; totalCheckpoints:number; acceptedCount:number;
 currentCheckpointId:string|null; candidateDigest:string; executions:number; executionsRemaining:number;
 attemptsRemaining:number; reasonClass:string; reason:string; nextAllowedAction:string; deadline:string|null;
 evidenceRefs:string[];
};
export function buildReliabilityStatus(input:ReliabilityStatusInput):ReliabilityStatus{
 return {batchId:input.batchId,originalObjective:input.originalObjective,phase:input.phase,
  totalCheckpoints:input.totalCheckpoints,acceptedCount:input.acceptedCheckpointIds.length,
  currentCheckpointId:input.currentCheckpointId,candidateDigest:input.candidateDigest,
  executions:input.executionCount,executionsRemaining:input.maxExecutions-input.executionCount,
  attemptsRemaining:input.maxAttempts-input.currentAttempts,reasonClass:input.reasonClass,
  reason:input.reason,nextAllowedAction:input.nextAllowedAction,deadline:input.deadline,
  evidenceRefs:input.evidenceRefs};
}

export type ReliabilityEvidenceReuseInput = {
 receiptValid:boolean; authorityCurrent:boolean; dependencyClosureKnown:boolean; affectedByChangedDependency:boolean;
 priorContract:unknown; currentContract:unknown; priorVerifier:unknown; currentVerifier:unknown;
 priorEnvironment:unknown; currentEnvironment:unknown; priorInputs:Record<string,string>; currentInputs:Record<string,string>;
};
function sortedEntries(inputs:Record<string,string>):string[]{
 return Object.entries(inputs).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,digest])=>JSON.stringify([key,digest]));
}
/** Decide reuse only from a complete, validated dependency closure. */
export function evaluateReliabilityEvidenceReuse(input:ReliabilityEvidenceReuseInput):'REUSE'|'REVERIFY'{
 if(!input.receiptValid||!input.authorityCurrent||!input.dependencyClosureKnown||input.affectedByChangedDependency)return 'REVERIFY';
 if(canonical(input.priorContract)!==canonical(input.currentContract)||canonical(input.priorVerifier)!==canonical(input.currentVerifier)||
    canonical(input.priorEnvironment)!==canonical(input.currentEnvironment))return 'REVERIFY';
 if(sortedEntries(input.priorInputs).join('\n')!==sortedEntries(input.currentInputs).join('\n'))return 'REVERIFY';
 return 'REUSE';
}

export function batchProofLocation(project:string,batchId:string){
 if(!/^[A-Za-z0-9._-]{3,120}$/.test(batchId))
  throw Error('INVALID_BATCH_STATUS_IDENTITY');
 const cfg=batchProjectConfig(project);
 const root=Object.hasOwn(PROJECTS,project)?(process.env.GACM_AUTONOMOUS_PROOF_ROOT||trustedProofRoot()||cfg.proofRoot):cfg.proofRoot;
 const proofDirectory=path.join(root,'BATCH-'+batchId);
 return {root,proofDirectory,stateDirectory:path.join(proofDirectory,'state')};
}

export async function loadBoundBatchState(project:string,batchId:string):Promise<BatchState|null>{
 const {proofDirectory,stateDirectory}=batchProofLocation(project,batchId);
 let state:BatchState|null;
 try{state=await new JsonBatchStateStore(stateDirectory).load(batchId);}
 catch{throw Error('BATCH_STATUS_STATE_UNREADABLE');}
 if(state===null)return null;
 try{
  const plan=JSON.parse(await readFile(path.join(proofDirectory,'frozen-plan.json'),'utf8')) as BatchPlan;
  if(plan.schema!=='GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1'||plan.project!==project||plan.batchId!==batchId||
     state.schema!=='GACM_SEQUENTIAL_BATCH_STATE_V1'||state.batchId!==batchId||
     plan.approval?.frozenDigest!==state.frozenDigest||frozenDigest(plan)!==state.frozenDigest)
   throw Error('BATCH_STATUS_SCOPE_OR_IDENTITY_DENIED');
  batchProjectConfig(project,plan);
  assertBatchStateConsistency(plan,state);
  return state;
 }catch(e){if(e instanceof Error&&e.message.startsWith('BATCH_STATE_'))throw e;throw Error('BATCH_STATUS_SCOPE_OR_IDENTITY_DENIED');}
}
