/** Reconcile one already-dispatched local builder. Never grant a new attempt. */
import {createHash} from 'node:crypto';
import {lstat,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {BatchPlan,BatchState,ExecutionReceipt} from './batch-coordinator.js';
import {canonical,frozenDigest,assertBatchStateConsistency} from './batch-coordinator.js';
import {allowed} from './batch-scope-policy.js';
import {isPolicyExecutor} from './executor-policy.js';

const hash=(b:string|Buffer)=>createHash('sha256').update(b).digest('hex');
const bad=(label:string):never=>{throw Error('PRESERVED_'+label);};
const failure='ENVIRONMENT_OR_DEPENDENCY:EXECUTOR_REQUIRED_TOOL_UNAVAILABLE';
export function stateDigest(s:BatchState){return hash(JSON.stringify(s,null,2)+'\n');}
export function eligiblePreserved(p:BatchPlan,s:BatchState,expected:string){
 assertBatchStateConsistency(p,s);
 const f=s.inFlight,t=p.tranches[0],r=f?.receipt,d=frozenDigest(p);
 if(!/^[a-f0-9]{64}$/.test(expected)||stateDigest(s)!==expected||p.approval.frozenDigest!==d)
   return bad('STATE_DRIFT');
 if(!p.projectAttachmentDigest||!p.existingWorkspace||!p.readinessProtocol||!p.objectiveBudget||
    p.preparationProtocol!=='GACM_CANONICAL_PREPARATION_V1'||p.businessDispatch||p.standingAuthority||
    p.executionKind||p.continuation||p.maxProviderSpendUsd!==0||(p.estimatedProviderSpendUsd??0)!==0||
    p.permitsPushMergeDeployPublish||p.permitsSubagents||p.permitsProductionMutation||
    s.actualSpendUsd!==0||s.reservedSpendUsd!==0||s.trancheIndex!==0||s.executionCount!==1||
    s.phase!=='HOLD'||s.reason!=='EXECUTOR_BLOCKED:'+failure||s.lastCandidate!==null||
    !f||!r||r.status!=='BLOCKED'||r.failureReason!==failure||r.failureClass!=='ENVIRONMENT_OR_DEPENDENCY'||
    r.executionKind||r.modelDispatched===false||(r.actualSpendUsd??0)!==0||!r.failureEvidence||
    f.verificationRetries!==0||s.attempts[t.id]!==1||s.outcomes?.length!==0||
    canonical(s.executorBlocks)!==canonical({[t.id]:['ENVIRONMENT_OR_DEPENDENCY']})||
    t.allowedPaths.length!==1||t.maxAttempts!==1||!p.requiredCriteria?.includes(t.id))
   return bad('NOT_ELIGIBLE');
 const op=hash(d+':'+t.id+':1'),run=p.batchId+'-'+t.id+'-1';
 const intent=s.intents?.[0];
 if(s.intents?.length!==1||!intent||intent.operationId!==op||intent.trancheId!==t.id||intent.kind!=='BUILDER'||
    f.operationId!==op||f.trancheId!==t.id||f.runId!==run||r.runId!==run||!/^[A-Za-z0-9._-]{1,400}$/.test(run)||
    r.model!==f.model||r.effort!==f.effort||intent.model!==r.model||intent.effort!==r.effort||
    !isPolicyExecutor(p,r.model,r.effort)||r.model!==p.model||r.effort!==p.reasoningEffort||
    r.candidate.workspaceId!==p.existingWorkspace.workspacePath||r.candidate.sourceSha!==p.startSha||
    !/^[a-f0-9]{64}$/.test(r.candidate.changeDigest)||r.candidate.changeDigest===p.existingWorkspace.initialCandidateDigest)
   return bad('INTENT_DRIFT');
 return {receipt:r,run,op,t,baseline:p.existingWorkspace.initialCandidateDigest,classification:r.failureEvidence};
}
async function exact(file:string){
 const st=await lstat(file);
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)return bad('NONREGULAR_EVIDENCE');
 return readFile(file);
}
export type PreservedSnapshot={names:string[];hashes:Record<string,string>;digest:string};
export async function bindPreserved(p:BatchPlan,s:BatchState,expected:string,proof:string,snap:PreservedSnapshot){
 const {receipt:r,run,op,t,baseline,classification}=eligiblePreserved(p,s,expected);
 const name=t.allowedPaths[0],before={...snap.hashes};
 if(!allowed(t,name)||!Object.hasOwn(before,name)||!/^[a-f0-9]{64}$/.test(before[name])||
    hash(canonical(before))!==snap.digest||snap.digest!==r.candidate.changeDigest||
    canonical(snap.names)!==canonical(r.candidate.changedPaths))return bad('CANDIDATE_DRIFT');
 // Only one new path. No inferred preimage for a changed or deleted file.
 delete before[name];
 if(hash(canonical(before))!==baseline)return bad('BASELINE_DRIFT');
 const file=(suffix:string)=>path.join(proof,run+'-'+suffix);
 const raw=await exact(file('executor-classification.json'));
 if(classification.path!==file('executor-classification.json')||hash(raw)!==classification.sha256)
   return bad('CLASSIFICATION_DRIFT');
 const c=JSON.parse(raw.toString('utf8')), usage=await exact(file('usage.json')),u=JSON.parse(usage.toString('utf8'));
 const log=await exact(file('codex.log')),final=await exact(file('final.txt'));
 if(c.schema!=='GACM_EXECUTOR_FAILURE_CLASSIFICATION_V1'||c.exitCode!==0||c.termination!==null||c.verdict!=='HOLD'||
    c.failureClass+':'+c.detail!==failure||c.runId!==run||c.candidateDigest!==snap.digest||
    c.logSha256!==hash(log)||c.finalSha256!==hash(final)||u.schema!=='GACM_CODEX_USAGE_V1'||u.runId!==run||
    u.operationId!==op||u.planDigest!==s.frozenDigest||u.dispatchAttempted!==true||u.model!==r.model||
    u.effort!==r.effort||u.maxExternalProviderSpendUsd!==0)return bad('DISPATCH_EVIDENCE_DRIFT');
 const scopeEvidence={attempt:1,operationId:op,planDigest:s.frozenDigest,recipeDigest:t.executionRecipeDigest,
   contractDigest:t.verificationContractDigest,before,logSha256:hash(log),finalSha256:hash(final)};
 const receipt:ExecutionReceipt={...r,scopeEvidence};
 const record={schema:'GACM_PRESERVED_VERIFY_ONLY_V1',expected,state:s,usageHash:hash(usage),scopeEvidence};
 return {receipt,record,ref:file('preserved-verification.json')};
}
export async function claimPreserved(bound:Awaited<ReturnType<typeof bindPreserved>>){
 // A crash after this exclusive claim must never repeat the independent action.
 await writeFile(bound.ref,JSON.stringify(bound.record,null,2)+'\n',{flag:'wx'});
}
