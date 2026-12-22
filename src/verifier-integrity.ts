/**
 * Independent verification integrity (Charter systemic correction H).
 *
 * Diagnosis (evidence/h/h-verifier-diagnosis.json): 4 accepted PASS receipts executed a test file the
 * builder had modified, and 72 of 246 registered tranches let the builder write a file their independent
 * checks execute. A check whose own inputs were written by the builder cannot by itself prove acceptance.
 *
 * Correction: when a check passes and the builder modified one of its inputs, run a FROZEN-VERIFIER CONTROL:
 * the same check against the same candidate, with those inputs temporarily restored to their signed-baseline
 * (startSha) versions. Acceptance requires the control to pass. A builder-authored input with no baseline
 * version, a failing control, or a control that cannot run is a VERIFIER_INTEGRITY HOLD for owner review,
 * never an automatic PASS. The candidate is restored byte-exactly and re-verified by digest.
 */
import {execFile} from 'node:child_process';
import {copyFile,mkdir,lstat,readFile,realpath,readdir,mkdtemp,rm,writeFile,symlink} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {physicalReadinessPath} from './operational-readiness.js';
import {DependencySnapshotCache} from './dependency-snapshot.js';

export type IntegrityCheck={id:string;executable:string;args:string[];timeoutSeconds?:number;inputFiles?:string[]};
const PATHLIKE=/^[\w@.-][\w@./-]*\.(?:m?[jt]sx?|cjs|cts|mts|json|py)$/i;

/** Workspace files a check executes or is configured by: path-like arguments, plus package.json for npm (scripts). */
export function verifierInputs(c:IntegrityCheck):string[]{
 const out=new Set<string>();
 for(const a of c.args){
  const x=a.replace(/^\.\//,'');
  if(!x.startsWith('-')&&PATHLIKE.test(x)&&!x.split('/').some(p=>p===''||p==='.'||p==='..'||p.toLowerCase()==='.git'))out.add(x);
 }
 for(const file of c.inputFiles??[])out.add(file);
 if(c.executable==='npm')out.add('package.json');
 return [...out].sort();
}
/** Verifier inputs present in the candidate's changed set (relative to the signed startSha). */
export function builderModifiedVerifierInputs(c:IntegrityCheck,changedNames:readonly string[]):string[]{
 const changed=new Set(changedNames);
 return verifierInputs(c).filter(n=>changed.has(n));
}

export type FrozenControlStatus='PASS'|'FAIL'|'NO_BASELINE'|'NOT_RUNNABLE';
export type FrozenControlResult={status:FrozenControlStatus;file?:string;receipt?:string;reason:string};
export type FrozenControlDeps={
 root:string;startSha:string;proofDir:string;trancheId:string;candidateDigest:string;
 /** Runs the check in root (same executable/arguments resolution as the main verifier). */
 run:(c:IntegrityCheck,isolatedRoot:string)=>Promise<{code:number;stdout:string;stderr:string;termination?:string}>;
 /** The caller must execute this runner under a qualified OS write restriction. */
 protectedRun?:(c:IntegrityCheck,isolatedRoot:string,dependencyMounts:readonly string[])=>Promise<{code:number;stdout:string;stderr:string;termination?:string}>;
 /** Candidate digest of root (batch-live snapshot). */
 digest:()=>Promise<string>;
 /** Baseline bytes of a repository path at startSha, or null when it did not exist there. */
 baseline?:(name:string)=>Promise<Buffer|null>;
 dependencyCache?:DependencySnapshotCache;
 requireExactReviewedInputs?:boolean;
 dependencyTimeoutMs?:number;
};

/** `git show <sha>:<path>` as raw bytes; null when the path is absent at that commit. */
export function gitBaselineBytes(root:string,sha:string,name:string):Promise<Buffer|null>{
 return new Promise(resolve=>execFile('git',['-C',root,'show',sha+':'+name],{encoding:'buffer',maxBuffer:64*1024*1024,windowsHide:true},
  (err,stdout)=>resolve(err?null:stdout as Buffer)));
}

// The two children must be siblings. Only the unique verifier workspace is
// writable by its sandbox. Windows grants writes throughout the global temp tree.
export async function verifierScratch(kind:'probe'|'frozen'):Promise<string>{
 if(process.platform!=='win32')return mkdtemp(path.join(os.tmpdir(),'gacm-'+kind+'-'));
 const local=process.env.LOCALAPPDATA;
 if(!local||!path.isAbsolute(local))throw Error('FROZEN_LOCALAPPDATA_UNAVAILABLE');
 let dir=await physicalReadinessPath(local);
 const temp=await realpath(os.tmpdir());
 for(const name of ['OmnipresenceCharter',kind]){
  dir=path.join(dir,name);
  const rel=path.relative(temp,dir);
  if(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep))throw Error('FROZEN_TEMP_ROOT_DENIED');
  await mkdir(dir).catch(e=>{if(e.code!=='EEXIST')throw e;});
  dir=await physicalReadinessPath(dir);
  if(!(await lstat(dir)).isDirectory())throw Error('FROZEN_SCRATCH_UNSAFE');
 }
 return mkdtemp(path.join(dir,'run-'));
}

/** The same deterministic prerequisites used by admission and by the actual frozen control. */
export async function inspectFrozenVerifierInputs(c:IntegrityCheck,modified:readonly string[],d:Pick<FrozenControlDeps,'root'|'startSha'|'baseline'>):Promise<FrozenControlResult|{status:'READY';baselines:Array<{name:string;bytes:Buffer}>}>{
 if(c.args.some(a=>path.isAbsolute(a)||path.win32.isAbsolute(a)||a.split(/[\\/]/).includes('..')))
  return {status:'NOT_RUNNABLE',reason:'VERIFIER_ARGUMENT_OUTSIDE_ISOLATED_WORKSPACE'};
 const baselineOf=d.baseline??((n:string)=>gitBaselineBytes(d.root,d.startSha,n));
 const baselines:Array<{name:string;bytes:Buffer}>=[];
 for(const name of modified){
  if(path.isAbsolute(name)||path.win32.isAbsolute(name)||name.includes('\\')||name.includes(':')||
   name.split('/').some(p=>!p||p==='.'||p==='..'||p.toLowerCase()==='.git'||/[. ]$/.test(p)))
   return {status:'NOT_RUNNABLE',file:name,reason:'VERIFIER_INPUT_PATH_ESCAPED'};
  // Early rejection is diagnostic only. All writes occur in the private copy.
  let parent=path.resolve(d.root);
  for(const part of name.split('/').slice(0,-1)){
   parent=path.join(parent,part);
   try{const st=await lstat(parent);if(st.isSymbolicLink()||!st.isDirectory())
    return {status:'NOT_RUNNABLE',file:name,reason:'VERIFIER_INPUT_UNSAFE_PARENT'};}
   catch{return {status:'NOT_RUNNABLE',file:name,reason:'VERIFIER_INPUT_PARENT_UNAVAILABLE'};}
  }
  const bytes=await baselineOf(name);
  if(!bytes)return {status:'NO_BASELINE',file:name,reason:'VERIFIER_INPUT_AUTHORED_BY_BUILDER'};
  baselines.push({name,bytes});
 }
 return {status:'READY',baselines};
}

export async function assertVerifierIntegrityAdmission(c:IntegrityCheck,changed:readonly string[],d:Pick<FrozenControlDeps,'root'|'startSha'|'baseline'>):Promise<void>{
 const modified=builderModifiedVerifierInputs(c,changed);
 if(!modified.length)return;
 const reviewed=(c as IntegrityCheck&{reviewedInputs?:{verifierFiles?:Array<{path:string;sha256:string;baselinePath?:string}>}}).reviewedInputs;
 const baseline=d.baseline??(async(name:string)=>{const entry=reviewed?.verifierFiles?.find(f=>f.path===name);if(!entry?.baselinePath)return gitBaselineBytes(d.root,d.startSha,name);try{const file=entry.baselinePath,st=await lstat(file);if(!path.isAbsolute(file)||st.isSymbolicLink()||!st.isFile()||path.resolve(await realpath(file)).toLowerCase()!==path.resolve(file).toLowerCase())return null;const bytes=await readFile(file);return createHash('sha256').update(bytes).digest('hex')===entry.sha256?bytes:null;}catch{return null;}});
 const result=await inspectFrozenVerifierInputs(c,modified,{...d,baseline});
 if(result.status!=='READY')throw Error(verifierIntegrityReason(c.id,modified,result));
}

/** Run the frozen control in a disposable copy. Never swap files in the
 * candidate. The copy must contain physical parents and regular target files.
 * A failed copy or unsupported filesystem fails closed. */
export async function runFrozenVerifierControl(c:IntegrityCheck,modified:readonly string[],d:FrozenControlDeps):Promise<FrozenControlResult>{
 const eligibility=await inspectFrozenVerifierInputs(c,modified,d);
 if(eligibility.status!=='READY')return eligibility;
 const {baselines}=eligibility;
 const before=await d.digest();
 if(before!==d.candidateDigest)throw Error('VERIFIER_CONTROL_CANDIDATE_DRIFT');
 const scratch=await verifierScratch('frozen');
 const isolated=path.join(scratch,'workspace');
 let r:{code:number;stdout:string;stderr:string;termination?:string};
 let journal='';
 let dependencyBefore='';let dependencyChanged=false;
 let dependencyRoots:string[]=[];
 let mounts:Array<{relative:string;source:string}>=[];
 const samePath=(a:string,b:string)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
 const absent=(e:unknown)=>(e as NodeJS.ErrnoException).code==='ENOENT';
 // Preserve original Node resolution at every lockfile-bound package root.
 // Only package directories in the Git-visible candidate are eligible; no ignored
 // workspace contents are enumerated or copied, except the exact installed trees.
 const dependencyTopology=async()=>{
  const hash=createHash('sha256'),found:Array<{relative:string;source:string}>=[];
  for(const directory of dependencyRoots){
   const parent=path.join(d.root,directory),relative=directory?directory+'/node_modules':'node_modules';
   const physicalRoot=await realpath(d.root);
   if(!samePath(await realpath(parent),path.resolve(physicalRoot,directory)))throw Error('DEPENDENCY_PACKAGE_ROOT_UNSAFE');
   const dependencyPath=path.join(d.root,relative);
   let source:string|null=null;
   try{
    const st=await lstat(dependencyPath);
    // A root junction was already supported. Nested package installs must be
    // physical directories, not unqualified links into a different workspace.
    if(directory&&st.isSymbolicLink())throw Error('DEPENDENCY_NESTED_LINK_UNSAFE');
    source=await realpath(dependencyPath);
    if(!(await lstat(source)).isDirectory())throw Error('DEPENDENCY_UNAVAILABLE');
    if(d.protectedRun&&process.platform==='win32'){
     const temp=await realpath(os.tmpdir()),rel=path.relative(temp,source);
     if(rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel)))throw Error('DEPENDENCY_SOURCE_IN_WRITABLE_TEMP');
    }
    found.push({relative,source});
   }catch(e){if(!absent(e))throw e;}
   hash.update(JSON.stringify([relative,source])+'\n');
   for(const rel of [directory?directory+'/package-lock.json':'package-lock.json',relative+'/.package-lock.json']){
    try{
     const f=path.join(d.root,rel),st=await lstat(f);
     if(!st.isFile()||st.isSymbolicLink()||st.size>32*1024*1024)throw Error('DEPENDENCY_LOCK_UNSAFE');
     const b=await readFile(f);hash.update(JSON.stringify([rel,'present',createHash('sha256').update(b).digest('hex')])+'\n');
    }catch(e){if(!absent(e))throw e;
     if(directory&&source&&rel===directory+'/package-lock.json')throw Error('DEPENDENCY_NESTED_LOCK_REQUIRED');
     hash.update(JSON.stringify([rel,'missing'])+'\n');
    }
   }
  }
  return {fingerprint:hash.digest('hex'),mounts:found};
 };
 try{
  await new Promise<void>((resolve,reject)=>execFile('git',['clone','--local','--no-hardlinks','--no-checkout','--',path.resolve(d.root),isolated],
   {windowsHide:true,maxBuffer:1024*1024},err=>err?reject(err):resolve()));
  await new Promise<void>((resolve,reject)=>execFile('git',['-C',isolated,'read-tree','HEAD'],
   {windowsHide:true,maxBuffer:1024*1024},err=>err?reject(err):resolve()));
  // Copy only tracked and nonignored untracked files. Ignored files such as
  // .env are outside the frozen candidate and must never enter the verifier copy.
  const listed=await new Promise<Buffer>((resolve,reject)=>execFile('git',
   ['-C',path.resolve(d.root),'ls-files','--cached','--others','--exclude-standard','-z'],
   {encoding:'buffer',maxBuffer:64*1024*1024,windowsHide:true},(err,stdout)=>err?reject(err):resolve(stdout as Buffer)));
  const paths=[...new Set(listed.toString('utf8').split('\0').filter(Boolean))];
  const copyFileSet=async(name:string):Promise<void>=>{
   if(path.isAbsolute(name)||path.win32.isAbsolute(name)||name.includes('\\')||
    name.split('/').some(p=>!p||p==='.'||p==='..'||p.toLowerCase()==='.git'))
    throw Error('VERIFIER_COPY_PATH_UNSAFE');
   const parts=name.split('/');
   let source=path.resolve(d.root),destination=isolated;
   for(const [i,part] of parts.entries()){
    source=path.join(source,part);destination=path.join(destination,part);
    const st=await lstat(source);
    if(st.isSymbolicLink())throw Error('VERIFIER_COPY_LINK_UNSAFE');
    if(i<parts.length-1){
     if(!st.isDirectory())throw Error('VERIFIER_COPY_TYPE_UNSAFE');
     await mkdir(destination).catch(e=>{if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;});
    }else{
     if(!st.isFile())throw Error('VERIFIER_COPY_TYPE_UNSAFE');
     await copyFile(source,destination,1); // COPYFILE_EXCL
    }
   }
  };
  try{
   for(const name of paths)await copyFileSet(name);
  }catch(e){
   if(e instanceof Error&&/^VERIFIER_COPY_(LINK|TYPE)_UNSAFE$/.test(e.message))
    return {status:'NOT_RUNNABLE',reason:e.message};
   throw e;
  }
  const packageRoots=new Set<string>(['']);
  for(const name of paths){
   if(name.split('/').some(part=>part==='node_modules'||part.toLowerCase()==='.git'))continue;
   if(/(?:^|\/)package(?:-lock)?\.json$/.test(name))packageRoots.add(name.includes('/')?name.slice(0,name.lastIndexOf('/')):'');
  }
  dependencyRoots=[...packageRoots].sort();
  // Limit the topology before any mount or expensive dependency snapshot.
  if(dependencyRoots.length>256)return {status:'NOT_RUNNABLE',reason:'DEPENDENCY_TOPOLOGY_LIMIT'};
  try{const topology=await dependencyTopology();dependencyBefore=topology.fingerprint;mounts=topology.mounts;}
  catch(e){return {status:'NOT_RUNNABLE',reason:(e as Error).message.startsWith('DEPENDENCY_')?(e as Error).message:'DEPENDENCY_UNAVAILABLE'};}
  if(d.protectedRun){
   if(!mounts.some(m=>m.relative==='node_modules'))return {status:'NOT_RUNNABLE',reason:'DEPENDENCY_UNAVAILABLE'};
   for(const mount of mounts){
    try{await symlink(mount.source,path.join(isolated,mount.relative),process.platform==='win32'?'junction':'dir');}
    catch{return {status:'NOT_RUNNABLE',reason:'DEPENDENCY_UNAVAILABLE'};}
   }
  }else{
   const started=Date.now(),budget=d.dependencyTimeoutMs??Math.min((c.timeoutSeconds??60)*1000,30000);
   for(const mount of mounts){
    const rootMount=mount.relative==='node_modules';
    const cache=(rootMount?d.dependencyCache:undefined)??new DependencySnapshotCache();
    try{await cache.copy(path.dirname(path.join(d.root,mount.relative)),path.join(isolated,mount.relative),Math.max(0,budget-(Date.now()-started)));}
    catch(e){return {status:'NOT_RUNNABLE',reason:e instanceof Error&&e.message==='DEPENDENCY_COPY_TIMEOUT'?'DEPENDENCY_COPY_TIMEOUT':'DEPENDENCY_UNAVAILABLE'};}
    finally{if(!rootMount||!d.dependencyCache)await cache.close();}
   }
  }
  const physical=await realpath(isolated);
  for(const {name} of baselines){
   let current=isolated;
   for(const part of name.split('/').slice(0,-1)){
    current=path.join(current,part);
    const st=await lstat(current);
    if(st.isSymbolicLink()||!st.isDirectory())return {status:'NOT_RUNNABLE',file:name,reason:'VERIFIER_INPUT_UNSAFE_PARENT'};
   }
   const target=path.join(isolated,name),st=await lstat(target);
   if(st.isSymbolicLink()||!st.isFile()||path.resolve(await realpath(target))!==path.resolve(physical,name))
    return {status:'NOT_RUNNABLE',file:name,reason:'VERIFIER_INPUT_UNSAFE_TYPE'};
  }
  journal=path.join(d.proofDir,'verifier-control-journal-'+d.trancheId+'-'+c.id+'-'+Date.now()+'.json');
  await writeFile(journal,JSON.stringify({schema:'GACM_ISOLATED_VERIFIER_JOURNAL_V1',root:d.root,
   candidateDigest:before,baselineSha:d.startSha,files:baselines.map(b=>b.name),candidateModified:false})+'\n',{flag:'wx'});
  for(const {name,bytes} of baselines)await writeFile(path.join(isolated,name),bytes);
  // Recheck after copy, mounts and restoration, before the runner can start.
  // In particular, ignored fixtures must stay excluded and fail closed.
  if(d.requireExactReviewedInputs){
   const {assertReviewedTransitiveInputs}=await import('./reviewed-verifier-inputs.js');
   await assertReviewedTransitiveInputs(isolated,d.startSha,c,true);
  }
  const dependencyMounts=mounts.map(m=>m.relative);
  r=await (d.protectedRun?d.protectedRun(c,isolated,dependencyMounts):d.run(c,isolated)).catch(e=>({code:-1,stdout:'',stderr:String(e),termination:'SPAWN_ERROR'}));
  try{dependencyChanged=dependencyBefore!==(await dependencyTopology()).fingerprint;}
  catch{dependencyChanged=true;}
  if(d.protectedRun){
   for(const mount of mounts){
    const linked=await realpath(path.join(isolated,mount.relative)).catch(()=>'');
    if(!samePath(linked,mount.source))dependencyChanged=true;
   }
  }
 }finally{await rm(scratch,{recursive:true,force:true});}
 const after=await d.digest();
 if(after!==before)throw Error('VERIFIER_CONTROL_RESTORE_DRIFT:'+journal);
 const missing=/Cannot find (?:module|package) ['"]([^'"]+)['"]/i.exec(r.stderr+'\n'+r.stdout);
 const dependencyUnavailable=r.code!==0&&!!missing&&!missing[1].startsWith('.')&&!path.isAbsolute(missing[1])&&!path.win32.isAbsolute(missing[1])&&!missing[1].startsWith('file:');
 const status:FrozenControlStatus=r.termination||dependencyUnavailable||dependencyChanged?'NOT_RUNNABLE':r.code===0?'PASS':'FAIL';
 const receipt=path.join(d.proofDir,'verifier-control-'+d.trancheId+'-'+c.id+'-'+Date.now()+'.json');
 await writeFile(receipt,JSON.stringify({schema:'GACM_FROZEN_VERIFIER_CONTROL_V1',trancheId:d.trancheId,check:c,
  candidate:before,restored:true,isolated:true,baselineSha:d.startSha,frozenInputs:baselines.map(b=>b.name),journal,
  code:r.code,termination:r.termination??null,stdout:r.stdout,stderr:r.stderr,dependencyChanged,dependencyMounts:mounts.map(m=>m.relative),dependencyFingerprint:dependencyBefore,status})+'\n',{flag:'wx'});
 return {status,receipt,reason:status==='PASS'?'':status==='FAIL'?'ORIGINAL_VERIFIER_FAILS_ON_CANDIDATE':dependencyChanged?'DEPENDENCY_LOCK_OR_LINK_DRIFT':dependencyUnavailable?'DEPENDENCY_UNAVAILABLE':'FROZEN_CONTROL_NOT_RUNNABLE:'+(r.termination??'')};
}

/** HOLD reason for a failed integrity control (no model repair: a builder cannot fix the verifier's independence). */
export function verifierIntegrityReason(checkId:string,modified:readonly string[],res:FrozenControlResult):string{
 return 'VERIFIER_INTEGRITY:'+res.status+':'+checkId+':'+(res.file??modified.join(','))+(res.reason?':'+res.reason:'');
}

/**
 * Charter H: never repeatedly invoke an unchanged failing verifier without diagnosis.
 * Applied on top of the signed eligibility (verificationRecovery): a deterministic verifier failure
 * (could not spawn, no exit status) is not retried, and the same failure recurring on the unchanged
 * candidate stops for diagnosis instead of consuming further retries.
 */
export function verifierInfrastructureIdentity(reason:string|undefined):{cause:string;checkId?:string}|undefined{
 const r=reason??'';
 const old=/^VERIFIER_INFRASTRUCTURE_UNAVAILABLE:(TIMEOUT|SIGNAL|SPAWN_ERROR|NO_EXIT_STATUS|RUNTIME_DIAGNOSTIC)$/.exec(r);
 if(old)return {cause:old[1]};
 const current=/^VERIFIER_INFRASTRUCTURE_UNAVAILABLE:([^:\r\n]{1,120}):(TIMEOUT|SIGNAL|SPAWN_ERROR|NO_EXIT_STATUS|RUNTIME_DIAGNOSTIC):Independent verifier receipt: /.exec(r);
 return current?{checkId:current[1],cause:current[2]}:undefined;
}
/** Keep stable machine identity separate from changing receipt paths and diagnostic text.
 * Older persisted reasons remain valid; malformed infrastructure reasons fail closed. */
export function terminalVerifierHoldReason(reason:string|undefined):boolean{
 const r=reason??'';
 if(r.startsWith('VERIFIER_REPEATED_UNCHANGED_FAILURE:')||r.startsWith('VERIFIER_INTEGRITY:'))return true;
 if(!r.startsWith('VERIFIER_INFRASTRUCTURE_UNAVAILABLE:'))return false;
 const identity=verifierInfrastructureIdentity(r);
 return !identity||identity.cause==='SPAWN_ERROR'||identity.cause==='NO_EXIT_STATUS';
}
export function verifierRetryJustified(reason:string|undefined,previousReason?:string):{retry:boolean;stop?:string}{
 const r=reason??'',current=verifierInfrastructureIdentity(r),prior=verifierInfrastructureIdentity(previousReason);
 const repeated=previousReason!==undefined&&(r===previousReason||(current&&prior&&current.cause===prior.cause&&
  (!current.checkId||!prior.checkId||current.checkId===prior.checkId)));
 if(repeated)return {retry:false,stop:'VERIFIER_REPEATED_UNCHANGED_FAILURE:'+r};
 if(terminalVerifierHoldReason(r))return {retry:false,stop:r};
 return {retry:true};
}

/** Check the common static npm-script entry points against a signed, reviewed
 * manifest. This does not discover dynamic imports or prove dependency closure.
 * Complex shell scripts require a separately qualified verifier. */
export async function assertDeclaredNpmInputs(root:string,c:IntegrityCheck):Promise<void>{
 if(c.executable!=='npm')return;
 if(!c.inputFiles?.length)throw Error('VERIFIER_INPUT_MANIFEST_REQUIRED');
 const [verb,...rest]=c.args;
 const name=verb==='test'&&rest.length===0?'test':verb==='run'&&rest.length===1?rest[0]:undefined;
 if(!name||!/^[A-Za-z0-9:_-]+$/.test(name))throw Error('NPM_VERIFIER_SCRIPT_REQUIRES_REVIEW');
 const file=path.join(root,'package.json'),st=await lstat(file);
 if(!st.isFile()||st.isSymbolicLink()||path.resolve(await realpath(file))!==path.resolve(await realpath(root),'package.json'))
  throw Error('NPM_VERIFIER_PACKAGE_UNSAFE');
 const pkg=JSON.parse(await readFile(file,'utf8')) as {scripts?:Record<string,unknown>};
 if(pkg.scripts?.['pre'+name]!==undefined||pkg.scripts?.['post'+name]!==undefined)
  throw Error('NPM_VERIFIER_LIFECYCLE_REQUIRES_REVIEW');
 const script=pkg.scripts?.[name];
 if(typeof script!=='string'||!script.trim()||/[^A-Za-z0-9_./@=:-\s]/.test(script))
  throw Error('NPM_VERIFIER_SCRIPT_REQUIRES_REVIEW');
 const tokens=script.trim().split(/\s+/);
 if(!['node','tsx','python','python3'].includes(tokens[0]))throw Error('NPM_VERIFIER_SCRIPT_REQUIRES_REVIEW');
 const paths=tokens.slice(1).filter(x=>PATHLIKE.test(x.replace(/^\.\//,''))).map(x=>x.replace(/^\.\//,''));
 if(!paths.length||paths.some(x=>!c.inputFiles!.includes(x)))throw Error('NPM_VERIFIER_INPUT_NOT_DECLARED');
}
