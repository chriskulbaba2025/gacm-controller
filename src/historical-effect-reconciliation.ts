import {createHash} from 'node:crypto';
import {mkdir,lstat,readFile,realpath,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {batchProjectConfig} from './config.js';
import {assertBatchStateConsistency,canonical,frozenDigest,JsonBatchStateStore,type BatchPlan,type BatchState} from './batch-coordinator.js';
import {snapshot} from './batch-live.js';
import {batchLeaseStatus} from './execution-lock.js';

const hash=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const samePath=(a:string,b:string)=>process.platform==='win32'?path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase():path.resolve(a)===path.resolve(b);
const under=(root:string,file:string)=>{const r=path.resolve(root),f=path.resolve(file);return f.startsWith(r+path.sep);};
type EvidenceRef={path:string;sha256:string};
async function exactFile(root:string,file:string):Promise<{bytes:Buffer;json:any}>{
 if(!path.isAbsolute(file)||!under(root,file))throw Error('HISTORICAL_RECONCILIATION_PATH_DENIED');
 const st=await lstat(file);
 if(!st.isFile()||st.isSymbolicLink()||!samePath(await realpath(file),file))throw Error('HISTORICAL_RECONCILIATION_PHYSICAL_PATH_DENIED');
 const bytes=await readFile(file);
 return {bytes,json:JSON.parse(bytes.toString('utf8'))};
}
async function evidence(root:string,file:string):Promise<{ref:EvidenceRef;json:any;bytes:Buffer}>{
 const read=await exactFile(root,file);
 return {ref:{path:path.resolve(file),sha256:hash(read.bytes)},json:read.json,bytes:read.bytes};
}
async function rawFile(root:string,file:string):Promise<Buffer>{
 if(!path.isAbsolute(file)||!under(root,file))throw Error('HISTORICAL_RECONCILIATION_PATH_DENIED');
 const st=await lstat(file);
 if(!st.isFile()||st.isSymbolicLink()||!samePath(await realpath(file),file))throw Error('HISTORICAL_RECONCILIATION_PHYSICAL_PATH_DENIED');
 return readFile(file);
}
function assertRegistered(plan:BatchPlan,frozen:BatchPlan,state:BatchState){
 if(plan.schema!=='GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1'||plan.batchId!==state.batchId||frozenDigest(plan)!==plan.approval.frozenDigest||
    frozenDigest(frozen)!==plan.approval.frozenDigest||canonical(plan)!==canonical(frozen)||state.frozenDigest!==plan.approval.frozenDigest)
  throw Error('HISTORICAL_RECONCILIATION_PLAN_IDENTITY_DRIFT');
 assertBatchStateConsistency(plan,state);
}
export function preserveUnknownEffectState(state:BatchState,operationId:string,candidateDigest:string,receiptPath:string):BatchState{
 if(state.phase!=='HOLD'||!state.inFlight||state.inFlight.operationId!==operationId||state.accepted.length!==0||
    !/^[a-f0-9]{64}$/.test(candidateDigest)||!path.isAbsolute(receiptPath))
  throw Error('HISTORICAL_RECONCILIATION_STATE_NOT_ELIGIBLE');
 if(state.outcomes?.some(x=>x.operationId===operationId))throw Error('HISTORICAL_RECONCILIATION_ALREADY_RECORDED');
 return {...state,inFlight:null,phase:'HOLD',reason:'UNKNOWN_EFFECT_PRESERVED',
  outcomes:[...(state.outcomes??[]),{operationId,kind:'BUILDER',status:'UNKNOWN_EFFECT_PRESERVED',candidateDigest,evidenceRefs:[receiptPath]}]};
}

/** Close a stale historical in-flight marker without claiming no effect or making it resumable. */
export async function reconcileUnknownEffectPreserved(authorityRoot:string,batchId:string){
 if(batchId==='SITE-FACTORY-ARCHITECTURE-CONTINUATION-003')return reconcile003(authorityRoot);
 const exactBatch='SITE-FACTORY-ARCHITECTURE-COMPLETION-002';
 const exactOperation='aeafc7a2054c65282ac97a37add9595054bcbcbeb9a46433dc49938648ea44f9';
 if(batchId!==exactBatch||!path.isAbsolute(authorityRoot))throw Error('HISTORICAL_RECONCILIATION_SCOPE_DENIED');
 const root=path.resolve(authorityRoot),rootInfo=await lstat(root);
 if(!rootInfo.isDirectory()||rootInfo.isSymbolicLink()||!samePath(await realpath(root),root))throw Error('HISTORICAL_RECONCILIATION_ROOT_DENIED');
 const planPath=path.join(root,'plans',batchId+'.json');
 const frozenPath=path.join(root,'proof','BATCH-'+batchId,'frozen-plan.json');
 const statePath=path.join(root,'proof','BATCH-'+batchId,'state',batchId+'.json');
 const stateDir=path.dirname(statePath),receiptPath=path.join(root,'proof','BATCH-'+batchId,'reconciliation',exactOperation+'.json');
 const planRead=await exactFile(root,planPath),frozenRead=await exactFile(root,frozenPath);
 const plan=planRead.json as BatchPlan,frozen=frozenRead.json as BatchPlan;
 if(plan.project!=='omnipressence-site-factory')throw Error('HISTORICAL_RECONCILIATION_PROJECT_BINDING_DRIFT');
 const attachment=batchProjectConfig(plan.project,plan);
 const proofRoot=path.join(root,'proof');
 const lease=await batchLeaseStatus(proofRoot,batchId);
 if(lease.state!=='NONE')throw Error('HISTORICAL_RECONCILIATION_LEASE_NOT_CLEAR:'+lease.state);
 const stateStore=new JsonBatchStateStore(stateDir);
 return stateStore.withLock(batchId,async()=>{
  const state=await stateStore.load(batchId);
  if(!state)throw Error('HISTORICAL_RECONCILIATION_STATE_MISSING');
  const stateBytes=(await exactFile(root,statePath)).bytes;
  assertRegistered(plan,frozen,state);
  const prior=await evidence(root,path.join(root,'proof','BATCH-SITE-FACTORY-LOCAL-QUALIFICATION-001','state','SITE-FACTORY-LOCAL-QUALIFICATION-001.json'));
  const nextPlan=await evidence(root,path.join(root,'plans','SITE-FACTORY-ARCHITECTURE-CONTINUATION-003.json'));
  const nextState=await evidence(root,path.join(root,'proof','BATCH-SITE-FACTORY-ARCHITECTURE-CONTINUATION-003','state','SITE-FACTORY-ARCHITECTURE-CONTINUATION-003.json'));
  const latestPlan=await evidence(root,path.join(root,'plans','SITE-FACTORY-ARCHITECTURE-CONTINUATION-007.json'));
  const latestState=await evidence(root,path.join(root,'proof','BATCH-SITE-FACTORY-ARCHITECTURE-CONTINUATION-007','state','SITE-FACTORY-ARCHITECTURE-CONTINUATION-007.json'));
  const workspaceBinding=latestPlan.json.existingWorkspace;
  const logPath=path.join(root,'proof','BATCH-'+batchId,batchId+'-SF-R2-ARCHITECTURE-001-1-codex.log');
  const finalPath=path.join(root,'proof','BATCH-'+batchId,batchId+'-SF-R2-ARCHITECTURE-001-1-final.txt');
  const logBytes=await rawFile(root,logPath),finalBytes=await rawFile(root,finalPath);
  if(state.phase!=='HOLD'||state.reason!=='BLOCKED:UNSAFE_PATH'||state.executionCount!==1||
     state.attempts['SF-R2-ARCHITECTURE-001']!==1||state.inFlight?.operationId!==exactOperation||state.inFlight.receipt||
     state.lastCandidate!==null||state.accepted.length!==0)
   throw Error('HISTORICAL_RECONCILIATION_STATE_NOT_ELIGIBLE');
  if(!workspaceBinding||!under(attachment.executionRoot,workspaceBinding.workspacePath)||
     prior.json.batchId!=='SITE-FACTORY-LOCAL-QUALIFICATION-001'||!prior.json.lastCandidate?.changeDigest||
     nextPlan.json.batchId!=='SITE-FACTORY-ARCHITECTURE-CONTINUATION-003'||
     nextPlan.json.startSha!==plan.startSha||nextPlan.json.existingWorkspace?.workspacePath!==workspaceBinding.workspacePath||
     nextPlan.json.existingWorkspace?.initialCandidateDigest===prior.json.lastCandidate.changeDigest||
     nextState.json.batchId!==nextPlan.json.batchId||nextState.json.frozenDigest!==nextPlan.json.approval.frozenDigest||
     latestPlan.json.batchId!=='SITE-FACTORY-ARCHITECTURE-CONTINUATION-007'||
     latestState.json.frozenDigest!==latestPlan.json.approval.frozenDigest||
     latestState.json.lastCandidate?.changeDigest!=='b5e856613fcce090ea1f60c2f230c66b5231d511599f48dc1a61ab417b6b5f53')
   throw Error('HISTORICAL_RECONCILIATION_CANDIDATE_HISTORY_INVALID');
  if(!finalBytes.toString('utf8').includes('missing @biomejs/biome@2.5.15')||
     !logBytes.toString('utf8').includes('missing @biomejs/biome@2.5.15'))
   throw Error('HISTORICAL_RECONCILIATION_FAILURE_EVIDENCE_MISSING');
  const workspace=workspaceBinding.workspacePath;
  const current=await snapshot(workspace,plan.startSha);
  if(current.digest!==latestState.json.lastCandidate.changeDigest)
   throw Error('HISTORICAL_RECONCILIATION_CURRENT_CANDIDATE_DRIFT');
  const evidenceRefs=[{path:planPath,sha256:hash(planRead.bytes)},{path:frozenPath,sha256:hash(frozenRead.bytes)},
   {path:statePath,sha256:hash(stateBytes)},
   prior.ref,nextPlan.ref,nextState.ref,latestPlan.ref,latestState.ref,
   {path:logPath,sha256:hash(logBytes)},{path:finalPath,sha256:hash(finalBytes)}];
  const receipt={schema:'GACM_BATCH_EFFECT_RECONCILIATION_V1',disposition:'UNKNOWN_EFFECT_PRESERVED',
   project:plan.project,batchId,planDigest:frozenDigest(plan),operationId:exactOperation,
   attempt:{trancheId:'SF-R2-ARCHITECTURE-001',number:1,executionCountBefore:state.executionCount,executionCountAfter:state.executionCount},
   historicalCandidates:{beforeDigest:prior.json.lastCandidate.changeDigest,successorStartingDigest:nextPlan.json.existingWorkspace.initialCandidateDigest,
    attribution:'UNRESOLVED',noEffectClaim:false},
   currentCandidate:{workspaceId:workspace,sourceSha:plan.startSha,changeDigest:current.digest,fileCount:current.names.length,
    manifestDigest:current.digest},
   stateDisposition:{phase:'HOLD',reason:'UNKNOWN_EFFECT_PRESERVED',replayAllowed:false,attemptReset:false,
    acceptedCheckpointsPreserved:state.accepted.length,actualSpendUsdPreserved:state.actualSpendUsd},
   evidenceRefs,recordedAt:new Date().toISOString()};
  const existingOutcome=state.outcomes?.find(x=>x.operationId===exactOperation&&x.status==='UNKNOWN_EFFECT_PRESERVED');
  if(existingOutcome){
   const priorReceipt=await exactFile(root,receiptPath);
   if(priorReceipt.json.operationId!==exactOperation||priorReceipt.json.disposition!=='UNKNOWN_EFFECT_PRESERVED'||
      priorReceipt.json.currentCandidate?.changeDigest!==current.digest||state.inFlight!==null)
    throw Error('HISTORICAL_RECONCILIATION_RECEIPT_DRIFT');
   return {status:'ALREADY_RECONCILED',receiptPath,candidateDigest:current.digest,executionCount:state.executionCount};
  }
  try{await lstat(receiptPath);throw Error('HISTORICAL_RECONCILIATION_RECEIPT_EXISTS');}
  catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  const next=preserveUnknownEffectState(state,exactOperation,current.digest,receiptPath);
  assertBatchStateConsistency(plan,next);
  await mkdir(path.dirname(receiptPath),{recursive:true});
  await writeFile(receiptPath,JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
  const recheck=await snapshot(workspace,plan.startSha);
  if(recheck.digest!==current.digest)throw Error('HISTORICAL_RECONCILIATION_CANDIDATE_CHANGED_DURING_COMMIT');
  await stateStore.save(next);
  return {status:'RECONCILED_UNKNOWN_EFFECT_PRESERVED',receiptPath,candidateDigest:current.digest,executionCount:next.executionCount,
   inFlight:next.inFlight,phase:next.phase,reason:next.reason};
 });
}

/** Preserve the historical 003 receipt as unknown while preventing replay. */
async function reconcile003(authorityRoot:string){
 const batchId='SITE-FACTORY-ARCHITECTURE-CONTINUATION-003';
 const operationId='8f7862c69278bb79556e1db5ab6d234c7c79204a30d00a8ed28e874ed758f995';
 if(!path.isAbsolute(authorityRoot))throw Error('HISTORICAL_RECONCILIATION_ROOT_DENIED');
 const root=path.resolve(authorityRoot),rootInfo=await lstat(root);
 if(!rootInfo.isDirectory()||rootInfo.isSymbolicLink()||!samePath(await realpath(root),root))throw Error('HISTORICAL_RECONCILIATION_ROOT_DENIED');
 const planPath=path.join(root,'plans',batchId+'.json');
 const frozenPath=path.join(root,'proof','BATCH-'+batchId,'frozen-plan.json');
 const statePath=path.join(root,'proof','BATCH-'+batchId,'state',batchId+'.json');
 const receiptPath=path.join(root,'proof','BATCH-'+batchId,'reconciliation',operationId+'.json');
 const planRead=await exactFile(root,planPath),frozenRead=await exactFile(root,frozenPath);
 const plan=planRead.json as BatchPlan,frozen=frozenRead.json as BatchPlan;
 if(plan.project!=='omnipressence-site-factory')throw Error('HISTORICAL_RECONCILIATION_PROJECT_BINDING_DRIFT');
 const attachment=batchProjectConfig(plan.project,plan);
 const lease=await batchLeaseStatus(path.join(root,'proof'),batchId);
 if(lease.state!=='NONE')throw Error('HISTORICAL_RECONCILIATION_LEASE_NOT_CLEAR:'+lease.state);
 const stateStore=new JsonBatchStateStore(path.dirname(statePath));
 return stateStore.withLock(batchId,async()=>{
  const state=await stateStore.load(batchId);
  if(!state)throw Error('HISTORICAL_RECONCILIATION_STATE_MISSING');
  const stateBytes=(await exactFile(root,statePath)).bytes;
  assertRegistered(plan,frozen,state);
  const latestPlan=await evidence(root,path.join(root,'plans','SITE-FACTORY-ARCHITECTURE-CONTINUATION-007.json'));
  const latestState=await evidence(root,path.join(root,'proof','BATCH-SITE-FACTORY-ARCHITECTURE-CONTINUATION-007','state','SITE-FACTORY-ARCHITECTURE-CONTINUATION-007.json'));
  const logPath=path.join(root,'proof','BATCH-'+batchId,batchId+'-SF-R3-ARCHITECTURE-001-1-codex.log');
  const finalPath=path.join(root,'proof','BATCH-'+batchId,batchId+'-SF-R3-ARCHITECTURE-001-1-final.txt');
  const logBytes=await rawFile(root,logPath),finalBytes=await rawFile(root,finalPath);
  if(state.phase!=='HOLD'||state.executionCount!==1||state.attempts['SF-R3-ARCHITECTURE-001']!==1||
     state.inFlight?.operationId!==operationId||state.inFlight.trancheId!=='SF-R3-ARCHITECTURE-001'||
     state.inFlight.receipt?.candidate?.changeDigest!=='939faa37ae7e10f2e45f1341a3c072f090878958f28001bd8ce8f568a7a98101'||
     state.accepted.length!==0)throw Error('HISTORICAL_RECONCILIATION_STATE_NOT_ELIGIBLE');
  if(latestPlan.json.batchId!=='SITE-FACTORY-ARCHITECTURE-CONTINUATION-007'||
     latestState.json.frozenDigest!==latestPlan.json.approval.frozenDigest||
     latestState.json.lastCandidate?.changeDigest!=='b5e856613fcce090ea1f60c2f230c66b5231d511599f48dc1a61ab417b6b5f53'||
     !finalBytes.toString('utf8').includes('RESULT: HOLD')||
     !finalBytes.toString('utf8').includes('Out-of-scope `.pnpm-store` artifact')||
     !logBytes.toString('utf8').includes('spawn EPERM'))throw Error('HISTORICAL_RECONCILIATION_FAILURE_EVIDENCE_MISSING');
  const workspace=latestPlan.json.existingWorkspace.workspacePath;
  if(!under(attachment.executionRoot,workspace))throw Error('HISTORICAL_RECONCILIATION_WORKSPACE_BINDING_DRIFT');
  const current=await snapshot(workspace,plan.startSha);
  if(current.digest!==latestState.json.lastCandidate.changeDigest)throw Error('HISTORICAL_RECONCILIATION_CURRENT_CANDIDATE_DRIFT');
  const refs=[{path:planPath,sha256:hash(planRead.bytes)},{path:frozenPath,sha256:hash(frozenRead.bytes)},
   {path:statePath,sha256:hash(stateBytes)},latestPlan.ref,latestState.ref,
   {path:logPath,sha256:hash(logBytes)},{path:finalPath,sha256:hash(finalBytes)}];
  const existing=state.outcomes?.find(x=>x.operationId===operationId&&x.status==='UNKNOWN_EFFECT_PRESERVED');
  if(existing){
   const prior=await exactFile(root,receiptPath);
   if(prior.json.disposition!=='UNKNOWN_EFFECT_PRESERVED'||prior.json.currentCandidate?.changeDigest!==current.digest||state.inFlight!==null)
    throw Error('HISTORICAL_RECONCILIATION_RECEIPT_DRIFT');
   return {status:'ALREADY_RECONCILED',receiptPath,candidateDigest:current.digest,executionCount:state.executionCount};
  }
  try{await lstat(receiptPath);throw Error('HISTORICAL_RECONCILIATION_RECEIPT_EXISTS');}
  catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;}
  const receipt={schema:'GACM_BATCH_EFFECT_RECONCILIATION_V1',disposition:'UNKNOWN_EFFECT_PRESERVED',
   project:plan.project,batchId,planDigest:frozenDigest(plan),operationId,
   attempt:{trancheId:'SF-R3-ARCHITECTURE-001',number:1,executionCountBefore:state.executionCount,executionCountAfter:state.executionCount},
   historicalEffect:{reportedCandidateDigest:state.inFlight.receipt.candidate.changeDigest,attribution:'UNRESOLVED',noEffectClaim:false},
   currentCandidate:{workspaceId:workspace,sourceSha:plan.startSha,changeDigest:current.digest,fileCount:current.names.length,manifestDigest:current.digest},
   stateDisposition:{phase:'HOLD',reason:'UNKNOWN_EFFECT_PRESERVED',replayAllowed:false,attemptReset:false,
    acceptedCheckpointsPreserved:state.accepted.length,actualSpendUsdPreserved:state.actualSpendUsd},
   evidenceRefs:refs,recordedAt:new Date().toISOString()};
  const next=preserveUnknownEffectState(state,operationId,current.digest,receiptPath);
  assertBatchStateConsistency(plan,next);
  await mkdir(path.dirname(receiptPath),{recursive:true});
  await writeFile(receiptPath,JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
  if((await snapshot(workspace,plan.startSha)).digest!==current.digest)throw Error('HISTORICAL_RECONCILIATION_CANDIDATE_CHANGED_DURING_COMMIT');
  await stateStore.save(next);
  return {status:'RECONCILED_UNKNOWN_EFFECT_PRESERVED',receiptPath,candidateDigest:current.digest,
   executionCount:next.executionCount,inFlight:next.inFlight,phase:next.phase,reason:next.reason};
 });
}
