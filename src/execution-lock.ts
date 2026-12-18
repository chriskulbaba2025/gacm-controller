/** Native cross-process admission. Project leases coexist only across isolated
 * signed local repositories. Legacy/shared/maintenance operations are exclusive.
 * Crashed or malformed leases fail closed; no timeout-based ownership stealing. */
import { mkdir, open, readFile, rm, lstat, readdir } from 'node:fs/promises';
import {physicalReadinessPath} from './operational-readiness.js';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
type Lease={schema:'GACM_EXECUTION_LEASE_V1';owner:string;pid:number;since:string;nonce:string};
export type ProjectResources={project:string;repository:string;batchId:string;roots:string[]};
type ProjectLease=Lease&{resources:ProjectResources};
const exclusiveName='.gacm-execution.lock', leaseDir='.gacm-project-leases';
const safeOwner=/^[\w.:-]{3,200}$/;
const key=(p:string)=>process.platform==='win32'?path.resolve(p).toLowerCase():path.resolve(p);
const enoent=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT';
const overlaps=(a:string,b:string)=>a===b||a.startsWith(b.endsWith(path.sep)?b:b+path.sep)||b.startsWith(a.endsWith(path.sep)?a:a+path.sep);
function repositoryKey(v:string){
 const m=v.trim().match(/^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/i);
 if(!m)throw Error('PROJECT_LEASE_REPOSITORY_UNSUPPORTED');
 return 'github.com/'+m[1].toLowerCase();
}
async function physicalDir(p:string){
 if(!path.isAbsolute(p))throw Error('PROJECT_LEASE_PATH_NOT_ABSOLUTE');
 const actual=await physicalReadinessPath(p),s=await lstat(actual);
 if(!s.isDirectory()||s.isSymbolicLink())throw Error('PROJECT_LEASE_PHYSICAL_IDENTITY_DENIED');
 return key(actual);
}
export async function makeProjectResources(project:string,repository:string,batchId:string,roots:string[]):Promise<ProjectResources>{
 if(!/^[a-z][a-z0-9-]{2,63}$/.test(project)||!/^[A-Za-z0-9._-]{3,120}$/.test(batchId)||roots.length<2)throw Error('PROJECT_LEASE_IDENTITY_INVALID');
 return {project,repository:repositoryKey(repository),batchId,roots:[...new Set(await Promise.all(roots.map(physicalDir)))].sort()};
}
export function projectResourcesConflict(a:ProjectResources,b:ProjectResources){
 return a.project===b.project||a.repository===b.repository||a.batchId===b.batchId||a.roots.some(x=>b.roots.some(y=>overlaps(x,y)));
}
function validateResources(r:ProjectResources){
 if(!r||!/^[a-z][a-z0-9-]{2,63}$/.test(r.project)||!/^[A-Za-z0-9._-]{3,120}$/.test(r.batchId)||!/^github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(r.repository)||!Array.isArray(r.roots)||r.roots.length<2||r.roots.some(x=>typeof x!=='string'||!path.isAbsolute(x)||key(x)!==x))throw Error('PROJECT_LEASE_INVALID_RECORD');
}
function lease(owner:string):Lease{
 if(!safeOwner.test(owner))throw Error('INVALID_EXECUTION_LOCK_OWNER');
 return {schema:'GACM_EXECUTION_LEASE_V1',owner,pid:process.pid,since:new Date().toISOString(),nonce:randomUUID()};
}
async function create(file:string,record:Lease|ProjectLease):Promise<()=>Promise<void>>{
 const h=await open(file,'wx');
 try{await h.writeFile(JSON.stringify(record)+'\n');await h.sync();}catch(e){await h.close();await rm(file,{force:true});throw e;}
 await h.close();
 let pending:Promise<void>|undefined;
 return ()=>pending??=(async()=>{
  const observed=JSON.parse(await readFile(file,'utf8'));
  if(observed.owner!==record.owner||observed.pid!==record.pid||observed.nonce!==record.nonce)throw Error('EXECUTION_LOCK_OWNER_DRIFT');
  await rm(file);
 })();
}
async function storage(root:string){
 await mkdir(root,{recursive:true});const physicalRoot=await physicalDir(root);
 const dir=path.join(physicalRoot,leaseDir);
 await mkdir(dir,{recursive:true});await physicalDir(dir);return dir;
}
async function active(dir:string):Promise<ProjectLease[]>{
 const result:ProjectLease[]=[];
 for(const name of await readdir(dir)){
  if(!/^[a-f0-9-]{36}\.json$/.test(name))throw Error('PROJECT_LEASE_UNKNOWN_ARTIFACT');
  const file=path.join(dir,name);
  try{
   const s=await lstat(file);if(!s.isFile()||s.isSymbolicLink())throw Error('PROJECT_LEASE_INVALID_FILE');
   const r=JSON.parse(await readFile(file,'utf8')) as ProjectLease;
   if(r.schema!=='GACM_EXECUTION_LEASE_V1'||!safeOwner.test(r.owner)||!Number.isSafeInteger(r.pid)||r.pid<=0||r.nonce+'.json'!==name||!Number.isFinite(Date.parse(r.since)))throw Error('PROJECT_LEASE_INVALID_RECORD');
   validateResources(r.resources);result.push(r);
  }catch(e){if(!enoent(e))throw e;} // concurrent orderly release only; acquisition is serialized
 }
 return result;
}
async function admission(root:string,record:Lease){
 const file=path.join(root,exclusiveName);
 for(let i=0;i<40;i++){
  try{return await create(file,record);}catch(e){
   if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;
   if(i===39)throw Error('GLOBAL_EXECUTION_LOCK_BUSY');
   await delay(50);
  }
 }
 throw Error('GLOBAL_EXECUTION_LOCK_BUSY');
}
/** Exclusive lease for activation, legacy launch, paid or shared authority. */
export async function acquireExecutionLock(proofRoot:string,owner:string):Promise<()=>Promise<void>>{
 const dir=await storage(proofRoot),release=await admission(proofRoot,lease(owner));
 try{if((await active(dir)).length)throw Error('ACTIVE_PROJECT_EXECUTIONS');return release;}
 catch(e){await release();throw e;}
}
/** Existing signed batch remains sequential internally; only independent
 * project batches may overlap. The legacy global file guards admission. */
export async function acquireProjectExecutionLock(proofRoot:string,owner:string,resources:ProjectResources):Promise<()=>Promise<void>>{
 validateResources(resources);
 const dir=await storage(proofRoot),record={...lease(owner),resources};
 const leave=await admission(proofRoot,lease('admission-'+record.nonce));
 try{
  for(const other of await active(dir))if(projectResourcesConflict(other.resources,resources))throw Error('PROJECT_EXECUTION_RESOURCE_BUSY:'+other.resources.project);
  return await create(path.join(dir,record.nonce+'.json'),record);
 }finally{await leave();}
}
/** Sequential scheduler/maintenance visibility, including old global locks. */
export async function executionBusy(proofRoot:string):Promise<boolean>{
 try{await lstat(path.join(proofRoot,exclusiveName));return true;}catch(e){if(!enoent(e))throw e;}
 const dir=path.join(proofRoot,leaseDir);
 try{await physicalDir(dir);return (await active(dir)).length>0;}catch(e){if(enoent(e))return false;throw e;}
}
/** Read-only lease visibility for one batch (status-first continuation). Never creates,
 * steals or removes a lease. A lease whose process is gone is reported STALE so the
 * caller fails closed and investigates; it is never treated as free. */
export type BatchLeaseStatus={state:'NONE'|'LIVE'|'STALE'|'UNREADABLE';owner?:string;pid?:number;since?:string;detail?:string};
export function processAlive(pid:number):boolean{
 try{process.kill(pid,0);return true;}catch(e){return (e as NodeJS.ErrnoException).code==='EPERM';}
}
export async function batchLeaseStatus(proofRoot:string,batchId:string,alive:(pid:number)=>boolean=processAlive):Promise<BatchLeaseStatus>{
 if(!/^[A-Za-z0-9._-]{3,120}$/.test(batchId))return {state:'UNREADABLE',detail:'INVALID_BATCH_ID'};
 const owners=new Set(['batch-'+batchId,'launch-'+batchId]);
 const found:Lease[]=[];
 try{
  const r=JSON.parse(await readFile(path.join(proofRoot,exclusiveName),'utf8')) as Lease;
  if(r?.schema!=='GACM_EXECUTION_LEASE_V1'||!Number.isSafeInteger(r.pid))return {state:'UNREADABLE',detail:'EXCLUSIVE_LEASE_INVALID'};
  if(owners.has(r.owner))found.push(r);
 }catch(e){if(!enoent(e))return {state:'UNREADABLE',detail:'EXCLUSIVE_LEASE_UNREADABLE'};}
 const dir=path.join(proofRoot,leaseDir);
 try{for(const r of await active(dir))if(owners.has(r.owner))found.push(r);}
 catch(e){if(!enoent(e))return {state:'UNREADABLE',detail:String(e instanceof Error?e.message:e).slice(0,120)};}
 if(!found.length)return {state:'NONE'};
 const r=found[0];
 return {state:alive(r.pid)?'LIVE':'STALE',owner:r.owner,pid:r.pid,since:r.since};
}
