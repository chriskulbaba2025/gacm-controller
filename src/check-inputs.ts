import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {lstat,open,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {physicalReadinessPath} from './operational-readiness.js';
import type {ProbeRun} from './executor-sandbox.js';

export type ExternalInput={path:string;sha256:string};
type InputCheck={id:string;args:string[];externalInputs?:ExternalInput[]};
export type ReadReport={checkId:string;tested:number;denied:number};
const digest=(p:string)=>createHash('sha256').update(p).digest('hex');

// Only test existing frozen file references. The sandbox receives paths as
// arguments, never file contents or a generated command from the contract.
function externalPaths(c:InputCheck){
 const paths=new Set<string>();
 for(const a of c.args){
  const value=a.replace(/^--[\w-]+=/,'');
  const file=value.startsWith('file:')?fileURLToPath(value):value;
  if(path.isAbsolute(file))paths.add(path.resolve(file));
 }
 if(c.externalInputs!==undefined){
  if(!Array.isArray(c.externalInputs)||c.externalInputs.length>256)throw Error('INVALID_EXTERNAL_INPUTS:'+c.id);
  for(const ref of c.externalInputs){
   if(typeof ref?.path!=='string'||!path.isAbsolute(ref.path)||/[\0\r\n]/.test(ref.path)||
      !/^[a-f0-9]{64}$/.test(ref.sha256))throw Error('INVALID_EXTERNAL_INPUTS:'+c.id);
   paths.add(path.resolve(ref.path));
  }
 }
 return [...paths];
}

export async function verifyExternalInputs(checks:readonly InputCheck[]){
 const pins=new Map<string,string>();
 for(const c of checks){
  externalPaths(c);
  for(const ref of c.externalInputs??[]){
   const file=path.resolve(ref.path);
   if(pins.has(file)&&pins.get(file)!==ref.sha256)throw Error('EXTERNAL_INPUT_CONFLICT:'+c.id);
   if(pins.has(file))continue;
   const physical=await physicalReadinessPath(file);
   const st=await lstat(physical);
   if(!st.isFile()||st.size>64*1024*1024||createHash('sha256').update(await readFile(physical)).digest('hex')!==ref.sha256)
    throw Error('EXTERNAL_INPUT_DRIFT:'+c.id);
   pins.set(file,ref.sha256);
  }
 }
}

const readScript=[
 "const fs=require('node:fs');",
 "const results=process.argv.slice(1).map(p=>{try{const fd=fs.openSync(p,'r');fs.closeSync(fd);return 'OK'}catch(e){return e.code||'UNKNOWN'}});",
 "console.log(JSON.stringify(results));"
].join('');

export async function probeCheckInputs(checks:readonly InputCheck[],run:(command:string[])=>Promise<ProbeRun>){
 const refs=checks.map(c=>({id:c.id,paths:externalPaths(c)}));
 const paths=[...new Set(refs.flatMap(c=>c.paths))];
 await verifyExternalInputs(checks);
 for(const file of paths){
  try{
   if(!(await lstat(file)).isFile())throw Error();
   const fd=await open(file,'r');await fd.close();
  }catch{throw Error('EXTERNAL_INPUT_UNAVAILABLE_ON_HOST:'+digest(file));}
 }
 // Bound the Windows command line. Shared oracles are opened once per probe.
 const denied=new Set<string>();
 for(let i=0;i<paths.length;){
  const group:string[]=[];let size=0;
  while(i<paths.length&&size+paths[i].length+4<=12000){
   size+=paths[i].length+4;group.push(paths[i++]);
  }
  if(!group.length)throw Error('EXTERNAL_INPUT_PATH_TOO_LONG');
  const r=await run([process.execPath,'-e',readScript,'--',...group]);
  let answers:unknown;
  try{answers=JSON.parse(r.stdout);}catch{}
  if(r.code!==0||r.termination||!Array.isArray(answers)||answers.length!==group.length||
     !answers.every(x=>['OK','EACCES','EPERM'].includes(x)))throw Error('CHECK_INPUT_PROBE_INCONCLUSIVE');
  group.forEach((p,n)=>{if(answers[n]!=='OK')denied.add(p);});
 }
 return refs.filter(c=>c.paths.length).map(c=>({checkId:c.id,tested:c.paths.length,denied:c.paths.filter(p=>denied.has(p)).length}));
}
