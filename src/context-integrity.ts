import {createHash} from 'node:crypto';
import type {BatchPlan,BatchState} from './batch-coordinator.js';
import {redactSecrets} from './executor-failure.js';
import {gitBaselineBytes} from './verifier-integrity.js';

/** Optional signed binding for newly prepared plans. Existing signed plans are
 * never rewritten. Referenced files are immutable source-commit blobs. */
export type ContextBinding={
 schema:'GACM_CONTEXT_BINDING_V1';
 project:string; repository:string; branch:string; sourceSha:string;
 workspaceBindingSha256:string;
 sources:Array<{kind:'MEMORY'|'CONTRACT'|'ACCEPTED_WORK'|'IMPLEMENTATION'|'FAILURE';path:string;sha256:string}>;
 acceptedTrancheIds:string[];
 reuseDecision:string;
};
const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
export function safeContextPath(n:string):boolean{
 return typeof n==='string'&&n.length>0&&!n.includes('\\')&&!n.includes(':')&&
  n.split('/').every(p=>p!==''&&p!=='.'&&p!=='..'&&p.toLowerCase()!=='.git'&&!/[. ]$/.test(p));
}
export function assertContextBinding(p:BatchPlan,s:BatchState):void{
 const b=p.contextBinding;if(!b)return;
 if(b.schema!=='GACM_CONTEXT_BINDING_V1'||b.project!==p.project||b.repository!==p.repository||
  b.branch!==p.approvedBranch||b.sourceSha!==p.startSha||!p.existingWorkspace||
  b.workspaceBindingSha256!==p.existingWorkspace.bindingSha256||
  !Array.isArray(b.sources)||!b.sources.length||!Array.isArray(b.acceptedTrancheIds)||
  new Set(b.acceptedTrancheIds).size!==b.acceptedTrancheIds.length||
  typeof b.reuseDecision!=='string'||!b.reuseDecision.trim())
  throw Error('CONTEXT_IDENTITY_HOLD');
 const kinds=new Set(['MEMORY','CONTRACT','ACCEPTED_WORK','IMPLEMENTATION','FAILURE']);
 if(b.sources.some(x=>!x||!kinds.has(x.kind)||!safeContextPath(x.path)||!/^[a-f0-9]{64}$/.test(x.sha256))||
  new Set(b.sources.map(x=>x.path)).size!==b.sources.length||
  !['MEMORY','CONTRACT','IMPLEMENTATION'].every(k=>b.sources.some(x=>x.kind===k)))
  throw Error('CONTEXT_SOURCES_HOLD');
 const ids=p.tranches.map(t=>t.id);
 if(b.acceptedTrancheIds.some(id=>!ids.includes(id))||
  s.accepted.some((a,i)=>a.trancheId!==ids[i])||
  b.acceptedTrancheIds.some(id=>!s.accepted.some(a=>a.trancheId===id))||
  s.trancheIndex!==s.accepted.length)
  throw Error('CONTEXT_ACCEPTED_CHECKPOINT_HOLD');
}
export async function validateContextSources(p:BatchPlan,s:BatchState,root:string):Promise<void>{
 assertContextBinding(p,s);
 if(!p.contextBinding)return;
 for(const source of p.contextBinding.sources){
  const bytes=await gitBaselineBytes(root,p.startSha,source.path);
  if(!bytes||digest(bytes)!==source.sha256)throw Error('CONTEXT_SOURCE_DRIFT:'+source.path);
 }
}
/** Context is bounded diagnostic data and never grants scope. */
export function contextFailureSummary(reason?:string):string|undefined{
 if(!reason)return undefined;
 return redactSecrets(reason).replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'').slice(0,2000);
}
