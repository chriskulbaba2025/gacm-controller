/**
 * Status-first continuation (Charter systemic correction G;
 * omnipressence-memory CHARTER/INCIDENT-20261216-STATUS-FIRST-CONTINUATION.md).
 *
 * Pure decision over CURRENT native state. It never launches, deletes proof,
 * resets attempts or alters signed identities. The native runner keeps its own
 * replay, admission and approval guards; this only refuses to hand back a
 * launcher that the current state shows is consumed, active or unsafe.
 */
import type {BatchState} from './batch-coordinator.js';
import type {BatchLeaseStatus} from './execution-lock.js';
import {executorRecoveryDecision,type ExecutorFailureClass} from './executor-failure.js';

export type ContinuationDisposition=
 'UNSTARTED'|'ACTIVE'|'COMPLETE'|'RESUMABLE'|'INTERRUPTED'|'EXECUTOR_HOLD'|'HOLD'|'FAIL'|'FAIL_CLOSED';

export type ContinuationDecision={
 schema:'GACM_STATUS_FIRST_CONTINUATION_V1';
 disposition:ContinuationDisposition;
 /** True only when the native `run` verb may be invoked now. */
 launcherAllowed:boolean;
 nextAction:string;
 reason:string;
 acceptedCheckpoints:string[];
 executionCount:number;
 executorFailureClass?:ExecutorFailureClass|'LEGACY_UNCLASSIFIED';
 /** For EXECUTOR_HOLD: the exact token an operator must pass to confirm the cause was corrected. */
 requiredConfirmation?:string;
 precondition?:string;
};

export type ContinuationInput={
 planDigest:string;
 proofExists:boolean;
 state:BatchState|null;
 /** Set when the bound state could not be read or failed identity binding. */
 stateError?:string;
 lease:BatchLeaseStatus;
 /** Operator confirmation token, e.g. `USAGE_EXHAUSTED`, supplied after correcting the cause. */
 confirmRecovery?:string;
 /** Set only after the native readiness receipt has been checked at current time. */
 readinessCurrent?:boolean;
};

/** What the operator must have corrected before confirming recovery for each class. */
const PRECONDITION:Record<string,string>={
 USAGE_EXHAUSTED:'Executor account usage capacity has returned (see retryAfter in the classification evidence).',
 PROVIDER_UNAVAILABLE:'Provider availability has been re-checked.',
 AUTHENTICATION_FAILURE:'Executor CLI authentication has been renewed.',
 MCP_AUTHORIZATION_FAILURE:'The refused MCP authorization has been corrected or removed from the executor context.',
 PROCESS_INTERRUPTED:'The interruption cause is understood; the candidate is preserved.',
 EXECUTION_TIMEOUT:'The timeout cause is understood; the execution window remains feasible.',
 ENVIRONMENT_OR_DEPENDENCY:'The missing dependency, input or sandbox permission has been corrected.',
 APPLICATION_DEFECT:'New diagnostic evidence or a material correction exists for this defect.',
 VERIFICATION_INFRASTRUCTURE:'The verifier input or runner has been corrected.',
 UNKNOWN:'The preserved executor evidence has been inspected; a cause or correction is recorded.',
 LEGACY_UNCLASSIFIED:'The preserved executor log was inspected (legacy reason carries no classification).',
};

export function resolveContinuation(i:ContinuationInput):ContinuationDecision{
 const s=i.state;
 const base={schema:'GACM_STATUS_FIRST_CONTINUATION_V1' as const,
  acceptedCheckpoints:s?.accepted.map(a=>a.trancheId)??[],executionCount:s?.executionCount??0};
 const d=(disposition:ContinuationDisposition,launcherAllowed:boolean,nextAction:string,reason:string,extra:Partial<ContinuationDecision>={}):ContinuationDecision=>
  ({...base,disposition,launcherAllowed,nextAction,reason,...extra});

 if(i.stateError)return d('FAIL_CLOSED',false,'DIAGNOSE_STATE',i.stateError);
 if(i.lease.state==='UNREADABLE')return d('FAIL_CLOSED',false,'DIAGNOSE_EXECUTION_LEASE','EXECUTION_LEASE_UNREADABLE:'+(i.lease.detail??''));
 if(i.lease.state==='LIVE')return d('ACTIVE',false,'MONITOR_EXISTING_EXECUTION','LIVE_LEASE:'+i.lease.owner+':'+i.lease.pid);
 if(i.lease.state==='STALE')return d('FAIL_CLOSED',false,'DIAGNOSE_STALE_LEASE','LEASE_PROCESS_GONE:'+i.lease.owner+':'+i.lease.pid);
 if(!s)return i.proofExists?
  d('FAIL_CLOSED',false,'DIAGNOSE_STATE','EXISTING_BATCH_PROOF_WITHOUT_STATE'):
  d('UNSTARTED',true,'QUALIFY_ADMISSION_THEN_LAUNCH','NO_PRIOR_STATE');
 if(s.frozenDigest!==i.planDigest)return d('FAIL_CLOSED',false,'DIAGNOSE_STATE','BATCH_IDENTITY_OR_CONTRACT_DRIFT');
 if(s.phase==='COMPLETE')return d('COMPLETE',false,'CONTINUE_FROM_ACCEPTED_CHECKPOINT','BATCH_COMPLETE_DO_NOT_REPLAY');
 if(s.phase==='FAIL')return d('FAIL',false,'INSPECT_PRESERVED_EVIDENCE',s.reason??'FAIL');
 if(s.phase==='HOLD'){
  if(s.reason==='BLOCKED:READINESS_RECEIPT_INVALID'&&!s.inFlight)
   return d('RESUMABLE',i.readinessCurrent===true,i.readinessCurrent===true?'RECHECK_READINESS_THEN_RESUME':'REFRESH_READINESS_RECEIPT',s.reason,{precondition:'A fresh valid readiness receipt and all native preflight and approval checks must pass before dispatch.'});
  // Charter E: the SAME rule the native coordinator enforces (executorRecoveryDecision).
  // Only EXECUTOR_BLOCKED holds with a preserved in-flight record are natively recoverable.
  const decision=s.inFlight?executorRecoveryDecision(s.reason,s.executorBlocks?.[s.inFlight.trancheId],i.confirmRecovery):null;
  if(!decision)return d('HOLD',false,'INSPECT_PRESERVED_EVIDENCE',s.reason??'HOLD');
  const token=decision.failureClass;
  if(decision.requirement==='REFUSED')
   return d('EXECUTOR_HOLD',false,token==='SECURITY_OR_AUTHORITY'?'OWNER_AUTHORIZATION_REQUIRED':'AMEND_SIGNED_PLAN',s.reason!,{executorFailureClass:token});
  if(decision.requirement==='AUTOMATIC')
   return d('EXECUTOR_HOLD',true,'NATIVE_AUTOMATIC_RECOVERY',s.reason!,{executorFailureClass:token});
  return d('EXECUTOR_HOLD',decision.allowed,decision.allowed?'NATIVE_EXECUTOR_RECOVERY':'CONFIRM_CAUSE_CORRECTED_THEN_RECOVER',s.reason!,
   {executorFailureClass:token,requiredConfirmation:token,
    precondition:(decision.repeated?'Repeated '+token+' block in this tranche; new evidence or a correction is required. ':'')+(PRECONDITION[token]??PRECONDITION.UNKNOWN)});
 }
 // PENDING/EXECUTING/VERIFYING/REPAIRING without a live lease.
 // Charter E: a process interruption (no live lease) is transient. Native reconciliation
 // proves NO_EFFECT before any redispatch, so this is AUTOMATIC bounded recovery,
 // consistent with the native coordinator (no stricter launcher-only rule).
 if(s.inFlight)return d('INTERRUPTED',true,'NATIVE_EFFECT_RECONCILIATION','IN_FLIGHT_WITHOUT_LIVE_LEASE:'+s.inFlight.trancheId);
 return d('RESUMABLE',true,'RESUME_FROM_ACCEPTED_CHECKPOINT',s.reason??'PENDING');
}
