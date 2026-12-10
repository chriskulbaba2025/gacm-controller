/** Scope is a signed contract, not an executor's interpretation.
 * Only a newly created, uniquely identifiable checklist misplaced in an
 * ancestor directory can be repaired without widening authority. */
import path from 'node:path';
import {lstat,realpath,readFile,writeFile,unlink} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import type {FrozenTranche} from './batch-coordinator.js';
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
export function pathMatch(pattern:string,name:string):boolean{
 const p=pattern.split('/').map(part=>part==='**'?'.*':part.replace(/[.*+?^{}()|[\]\\]/g,'\\$&').replace(/\\\*/g,'[^/]*'));
 return new RegExp('^'+p.join('/')+'$').test(name);
}
export function allowed(t:FrozenTranche,n:string){
 return t.allowedPaths.some(p=>pathMatch(p,n))&&!t.forbiddenPaths.some(p=>pathMatch(p,n));
}
const exactChecklist=(n:string)=>/^[\w./-]+_CHECKLIST\.md$/.test(n)&&!n.includes('..')&&!n.startsWith('/');
export function checklistPaths(t:FrozenTranche){
 return t.allowedPaths.filter(n=>exactChecklist(n)&&allowed(t,n)).sort();
}
export function scopeHandoff(t:FrozenTranche){
 const exact=checklistPaths(t);
 return ['SIGNED PATH CONTRACT: allowed paths override any example or directory inferred from repository documents.',
  ...exact.map(n=>'Exact checklist output (do not rename or shorten): '+n),
  'Before writing, match every intended changed path against the allowed list and forbidden list. Use the full repository-relative path. Never invent an alternate checklist location.',
  'Before returning, inspect git diff --name-only and git ls-files --others --exclude-standard; reconcile any out-of-scope writes. Do not modify tracked or pre-existing out-of-scope files. The independent controller checks scope before accepting evidence.'];
}
export function scopeChanges(before:Record<string,string>,after:Record<string,string>){
 return [...new Set([...Object.keys(before),...Object.keys(after)])].filter(n=>before[n]!==after[n]).sort();
}
/** No permission expansion; return null for every ambiguous case. */
export function planChecklistRepair(t:FrozenTranche,before:Record<string,string>,after:Record<string,string>,untracked:Set<string>){
 const escapes=scopeChanges(before,after).filter(n=>!allowed(t,n));
 if(escapes.length!==1)return null;
 const source=escapes[0];
 if(!exactChecklist(source)||Object.hasOwn(before,source)||!Object.hasOwn(after,source)||
  after[source]==='DELETED'||!untracked.has(source)||t.forbiddenPaths.some(p=>pathMatch(p,source)))return null;
 const matches=checklistPaths(t).filter(n=>path.posix.basename(n)===path.posix.basename(source));
 if(matches.length!==1)return null;
 const target=matches[0],parent=path.posix.dirname(source);
 if(parent==='.'||!path.posix.dirname(target).startsWith(parent+'/')||
   Object.hasOwn(before,target)||Object.hasOwn(after,target))return null;
 return {source,target};
}
async function physicalPath(root:string,relative:string,missingLeaf=false){
 const realRoot=await realpath(root);
 const parts=relative.split('/');
 let current=realRoot;
 for(let i=0;i<parts.length;i++){
  const p=parts[i];if(!p||p==='.'||p==='..'||p.includes('\\')||p.includes(':'))throw Error('SCOPE_UNSAFE_PATH');
  current=path.join(current,p);
  try{
   const s=await lstat(current);
   if(s.isSymbolicLink()||(i<parts.length-1&&!s.isDirectory())||(i===parts.length-1&&!s.isFile()))throw Error('SCOPE_UNSAFE_FILE_TYPE:'+relative);
   if(path.resolve(await realpath(current))!==path.resolve(current))throw Error('SCOPE_REALPATH_DRIFT');
   if(i===parts.length-1&&missingLeaf)throw Error('SCOPE_TARGET_EXISTS');
  }catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT'&&i===parts.length-1&&missingLeaf)break;throw e;}
 }
 return current;
}
export async function verifyChecklistDestinations(root:string,t:FrozenTranche){
 for(const relative of checklistPaths(t)){
  const parent=path.posix.dirname(relative);
  if(parent==='.')continue;
  // Existing parent directories must be physical, not symlinked. Missing
  // parents are permitted as long as existing ancestors are physical.
  let current=await realpath(root);
  for(const part of parent.split('/')){
   current=path.join(current,part);
   try{
    const s=await lstat(current);
    if(!s.isDirectory()||s.isSymbolicLink()||path.resolve(await realpath(current))!==path.resolve(current))throw Error('SCOPE_UNSAFE_CHECKLIST_PARENT:'+relative);
   }catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')break;throw e;}
  }
 }
}
export async function normalizeChecklist(root:string,t:FrozenTranche,before:Record<string,string>,after:Record<string,string>,
 untracked:Set<string>,proofBase:string,assertCurrent:()=>Promise<void>){
 const plan=planChecklistRepair(t,before,after,untracked);
 if(!plan)return null;
 const source=await physicalPath(root,plan.source);
 const target=await physicalPath(root,plan.target,true);
 const original=await readFile(source);
 if(original.length>1024*1024)return null;
 const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(original);
 // A self-reference in the checklist's permitted-path list must point at
 // the signed target, not the executor's mistaken path.
 const fixed=Buffer.from(text.split('\x60'+plan.source+'\x60').join('\x60'+plan.target+'\x60'),'utf8');
 const receipt={schema:'GACM_SCOPE_NORMALIZATION_V1',tranche:t.id,...plan,sourceSha256:sha(original),targetSha256:sha(fixed),
  originalProof:proofBase+'.original.md',rule:'NEW_UNTRACKED_UNIQUE_CHECKLIST_ANCESTOR_ONLY'};
 await assertCurrent();
 await writeFile(receipt.originalProof,original,{flag:'wx'});
 await writeFile(proofBase+'.intent.json',JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
 if(sha(await readFile(source))!==receipt.sourceSha256)throw Error('SCOPE_SOURCE_DRIFT');
 await assertCurrent();
 await writeFile(target,fixed,{flag:'wx'});
 // Do not remove the source unless both written copies are byte-verified.
 if(sha(await readFile(target))!==receipt.targetSha256||sha(await readFile(source))!==receipt.sourceSha256)
  throw Error('SCOPE_RELOCATION_READBACK_FAILED');
 await unlink(source);
 await writeFile(proofBase+'.receipt.json',JSON.stringify({...receipt,status:'RELOCATED'},null,2)+'\n',{flag:'wx'});
 return receipt;
}
