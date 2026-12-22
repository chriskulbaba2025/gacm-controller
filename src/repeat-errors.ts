/** Repeated-error memory. Every native run leaves one evidence file per distinct error in
 * <proof root>/repeat-errors/<project>/. When an error has two occurrences, fresh work for that
 * project is refused until Charter's ledger holds a lesson covering all of them. The files are
 * valid `gacm learn ingest` evidence, so Charter computes the same identities from them.
 * This only refuses work; it never grants authority or changes a signed plan. */
import {createHash} from 'node:crypto';
import {mkdir,readFile,readdir,rename,writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {BatchState} from './batch-coordinator.js';
import {parseExecutorBlockedReason,redactSecrets} from './executor-failure.js';

type FailureEvidence={schema:'GACM_INDEPENDENT_FAILURE_V1';runId:string;family:string;reason:string};
type StateEvidence={schema:'GACM_SEQUENTIAL_BATCH_STATE_V1';batchId:string;phase:string;executionCount:number;reason:string};
type Evidence=FailureEvidence|StateEvidence;
type Repeat={id:string;label:string;occurrences:string[]};

/** Outside conditions that recur without a Charter or product mistake to learn from. */
const TRANSIENT=new Set(['USAGE_EXHAUSTED','PROVIDER_UNAVAILABLE','PROCESS_INTERRUPTED']);
/** Consequences of failures that already have their own receipts. */
const CONSEQUENCES=/^(?:THREE_FAILED_REPAIRS_RESET_DIAGNOSIS_REQUIRED|TRANCHE_REPAIR_BOUND_EXHAUSTED)/;
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
/** Printable ASCII only, so Charter's Python and this module normalize identically. */
const clean=(s:string)=>redactSecrets(s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r\n?/g,'\n').replace(/[^\n\t -~]/g,'?'));

// normalize, failureText and identify mirror gacm-trial src/gacm/learning/repeat_errors.py.
// repeat-errors-selftest.ts pins identities produced by that module.
function normalize(s:string):string{
 return s.replace(/[A-Za-z]:\\[^\s"']+|(?<![\w/])\/[^\s"':]+/g,'<path>')
  .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\b[0-9a-f]{12,64}\b/gi,'<id>')
  .replace(/\d+/g,'<n>').replace(/\s+/g,' ').trim().toLowerCase();
}
function failureText(reason:string):string{
 const lines=reason.split('\n');
 let titles=lines.filter(l=>/^\s*not ok\b/.test(l)).map(l=>l.replace(/^\s*not ok\s+\d*\s*-?\s*/,''));
 if(!titles.length)titles=lines.filter(l=>/\b\w*(?:Error|Exception)\b|\bE[A-Z]{4,}\b/.test(l));
 return [...new Set(titles.map(normalize))].filter(Boolean).sort().join('\n');
}
export function identifyError(project:string,e:Evidence):{id:string;label:string;occurrence:string}{
 let label:string,text:string,occurrence:string;
 if(e.schema==='GACM_INDEPENDENT_FAILURE_V1'){label=e.family;text=failureText(e.reason);occurrence=e.runId;}
 else{
  label=/^[A-Z][A-Z0-9_]*(?::[A-Z][A-Z0-9_]*(?![\w.]))*/.exec(e.reason)?.[0].slice(0,160)??'UNCLASSIFIED_HOLD';
  text=normalize(e.reason);occurrence=e.batchId+':'+e.executionCount+':'+sha(text).slice(0,12);
 }
 const key='['+[project,label.split(':',1)[0],text||label].map(x=>JSON.stringify(x)).join(', ')+']';
 return {id:'RE-'+sha(key).slice(0,12),label,occurrence};
}
export function repeatErrorDirectory(proofRoot:string,project:string){return path.join(proofRoot,'repeat-errors',project);}

/** Call after every native run, whatever its outcome. Recording the same evidence again changes nothing. */
export async function recordRunErrors(proofRoot:string,project:string,proof:string,state:BatchState):Promise<void>{
 const found:Evidence[]=[];
 for(const name of (await readdir(proof)).filter(n=>n.endsWith('-independent-failure.json'))){
  const r=JSON.parse(await readFile(path.join(proof,name),'utf8'));
  if(r.schema!=='GACM_INDEPENDENT_FAILURE_V1'||r.batchId!==state.batchId||[r.runId,r.family,r.reason].some(x=>typeof x!=='string'))
   throw Error('REPEAT_ERROR_EVIDENCE_INVALID:'+name);
  found.push({schema:r.schema,runId:r.runId,family:r.family,reason:clean(r.reason)});
 }
 if((state.phase==='HOLD'||state.phase==='FAIL')&&state.reason&&!CONSEQUENCES.test(state.reason)&&
    !TRANSIENT.has(parseExecutorBlockedReason(state.reason)?.failureClass??''))
  found.push({schema:state.schema,batchId:state.batchId,phase:state.phase,executionCount:state.executionCount,reason:clean(state.reason)});
 if(!found.length)return;
 const directory=repeatErrorDirectory(proofRoot,project);
 await mkdir(directory,{recursive:true});
 for(const e of found){
  const target=path.join(directory,sha(identifyError(project,e).occurrence)+'.json');
  await writeFile(target+'.tmp',JSON.stringify(e)+'\n');await rename(target+'.tmp',target);
 }
}
export async function repeatedErrors(proofRoot:string,project:string):Promise<Repeat[]>{
 const directory=repeatErrorDirectory(proofRoot,project);
 const names=await readdir(directory).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return [] as string[];throw e;});
 const errors=new Map<string,Repeat>();
 for(const name of names.filter(n=>n.endsWith('.json')).sort()){
  let seen:ReturnType<typeof identifyError>;
  try{seen=identifyError(project,JSON.parse(await readFile(path.join(directory,name),'utf8')));}
  catch{throw Error('REPEAT_ERROR_MEMORY_UNREADABLE:'+path.join(directory,name));}
  const entry=errors.get(seen.id)??{id:seen.id,label:seen.label,occurrences:[]};
  entry.occurrences.push(seen.occurrence);errors.set(seen.id,entry);
 }
 return [...errors.values()].filter(e=>e.occurrences.length>=2);
}
/** A lesson counts only if it was written after every occurrence this controller has seen. */
function learned(ledger:any,project:string,repeat:Repeat):boolean{
 const entry=ledger.errors[repeat.id];
 return entry?.project===project&&Array.isArray(entry.occurrences)&&Array.isArray(entry.lessons)&&
  entry.lessons.at(-1)?.after_occurrences===entry.occurrences.length&&
  repeat.occurrences.every(o=>entry.occurrences.includes(o));
}
/** Refuse fresh work while a repeated error has no lesson. The ledger is read only when needed. */
export async function assertRepeatedErrorsLearned(proofRoot:string,project:string,readLedger:()=>Promise<string>):Promise<void>{
 const repeats=await repeatedErrors(proofRoot,project);
 if(!repeats.length)return;
 let ledger:any;
 try{ledger=JSON.parse(await readLedger());}catch(e){throw Error('REPEAT_ERROR_LEDGER_UNAVAILABLE:'+(e instanceof Error?e.message:String(e)));}
 if(ledger?.schema!=='GACM_REPEAT_ERROR_LEDGER_V1'||!ledger.errors||typeof ledger.errors!=='object')throw Error('REPEAT_ERROR_LEDGER_INVALID');
 const open=repeats.filter(r=>!learned(ledger,project,r));
 if(open.length)throw Error('REPEATED_ERROR_UNRESOLVED:'+open.map(r=>r.id+' '+r.label+' seen '+r.occurrences.length+' times').join('; ')+
  '. Record the cause and prevention in Charter with gacm learn. Evidence: '+repeatErrorDirectory(proofRoot,project));
}
