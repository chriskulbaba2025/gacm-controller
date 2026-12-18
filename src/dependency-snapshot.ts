/** Isolated per-adapter dependency snapshot. Workers can be terminated on deadline. */
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,lstat} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
const worker=fileURLToPath(new URL('./dependency-snapshot-worker.mjs',import.meta.url));
function run(mode:string,src:string,dst:string,ms:number):Promise<string>{
 if(ms<=0)return Promise.reject(Error('DEPENDENCY_COPY_TIMEOUT'));
 return new Promise((resolve,reject)=>execFile(process.execPath,[worker,mode,src,dst],{timeout:ms,windowsHide:true,maxBuffer:1024*1024},(err,out)=>{
  if(err)return reject(Error(err.killed?'DEPENDENCY_COPY_TIMEOUT':'DEPENDENCY_UNAVAILABLE'));
  if(!/^[a-f0-9]{64}$/.test(out))return reject(Error('DEPENDENCY_UNAVAILABLE'));resolve(out);
 }));
}
export class DependencySnapshotCache{
 private temp?:string;private digest?:string;private lock?:string;private source?:string;
 snapshotBuilds=0;
 async copy(root:string,destination:string,timeoutMs:number):Promise<void>{
  const start=Date.now(),remaining=()=>Math.max(0,timeoutMs-(Date.now()-start));
  const source=path.resolve(root,'node_modules');
  try{await lstat(source);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return;throw e;}
  const lockFile=await readFile(path.join(root,'package-lock.json')).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return Buffer.from('NO_LOCKFILE');throw e;});
  const lock=createHash('sha256').update(lockFile).digest('hex');
  const digest=await run('digest',source,'',remaining());
  if(!this.temp||this.source!==source||this.lock!==lock||this.digest!==digest){
   await this.close();this.temp=await mkdtemp(path.join(os.tmpdir(),'gacm-deps-'));const cached=path.join(this.temp,'node_modules');
   const copied=await run('copy',source,cached,remaining());
   if(copied!==digest)throw Error('DEPENDENCY_UNAVAILABLE');
   if(await run('digest',cached,'',remaining())!==digest)throw Error('DEPENDENCY_UNAVAILABLE');
   this.snapshotBuilds++;
   this.digest=digest;this.lock=lock;this.source=source;
  }
  const cached=path.join(this.temp!,'node_modules');
  if(await run('digest',cached,'',remaining())!==digest)throw Error('DEPENDENCY_UNAVAILABLE');
  if(await run('copy',cached,destination,remaining())!==digest)throw Error('DEPENDENCY_UNAVAILABLE');
  if(await run('digest',source,'',remaining())!==digest)throw Error('DEPENDENCY_UNAVAILABLE');
  const lockAfter=await readFile(path.join(root,'package-lock.json')).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return Buffer.from('NO_LOCKFILE');throw e;});
  if(createHash('sha256').update(lockAfter).digest('hex')!==lock)throw Error('DEPENDENCY_UNAVAILABLE');
 }
 async close(){if(this.temp)await rm(this.temp,{recursive:true,force:true});this.temp=undefined;this.source=undefined;this.digest=undefined;this.lock=undefined;}
}
