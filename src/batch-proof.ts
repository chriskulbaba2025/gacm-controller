/** Common trusted proof-root selection and project-bound read-only batch status. */
import path from 'node:path';
import {trustedProofRoot} from './trusted-storage.js';
import {readFile} from 'node:fs/promises';
import {PROJECTS,batchProjectConfig} from './config.js';
import {frozenDigest,JsonBatchStateStore,type BatchPlan,type BatchState} from './batch-coordinator.js';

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
  return state;
 }catch{throw Error('BATCH_STATUS_SCOPE_OR_IDENTITY_DENIED');}
}
