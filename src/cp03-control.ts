/** Narrow PRYSM C3.1 contract. The general negative-control policy is deferred. */
import {createHash} from 'node:crypto';
import {lstat,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {canonical,frozenDigest,type BatchPlan,type FrozenTranche} from './batch-coordinator.js';
import {verifyExternalInputs,type ExternalInput} from './check-inputs.js';
import type {ActionGate} from './batch-action-gate.js';
import type {ProbeRun} from './executor-sandbox.js';

const hash=(s:string|Buffer)=>createHash('sha256').update(s).digest('hex');
const hex=/^[a-f0-9]{64}$/;
export type OracleCheck={id:string;executable:string;args:string[];timeoutSeconds:number;externalInputs?:ExternalInput[];expectedFailureSha256?:string};
export const oracleLoader="let[,p,h,s]=process.argv;if((await import('crypto')).hash('sha256',(await import('fs')).readFileSync(p))!==h)throw 0;process.argv[2]=s;await import((await import('url')).pathToFileURL(p))";

export function controlFor(p:BatchPlan,t:FrozenTranche,checks:OracleCheck[],root:string){
 if(p.project!=='production-prysm'||p.businessDispatch||p.standingAuthority)return;
 const found=checks.filter(c=>c.id==='C3.1');
 if(!found.length)return;
 const c=found[0],file=c.args[3],pin=c.args[4];
 const dir=path.relative(root,file??'');
 if(found.length!==1||p.tranches[0]?.id!==t.id||t.maxAttempts!==1||!p.existingWorkspace||
    !p.projectAttachmentDigest||!p.readinessProtocol||p.maxProviderSpendUsd!==0||
    c.executable!=='node'||!file||!path.isAbsolute(file)||path.isAbsolute(dir)||dir.split(path.sep).includes('..')||
    !file.endsWith('.mjs')||!hex.test(pin)||!hex.test(c.expectedFailureSha256??'')||
    !c.externalInputs?.some(x=>x.path===file&&x.sha256===pin)||
    canonical(c.args)!==canonical(['--input-type=module','-e',oracleLoader,file,pin,c.id]))
  throw Error('CP03_BASELINE_CONTRACT_REQUIRED');
 return c;
}

export function authorizeBaseline(gate:ActionGate,p:BatchPlan,t:FrozenTranche,c:OracleCheck){
 const action='before-'+t.id;
 gate.authorize({action_id:action,step_id:gate.currentStep.step_id,action_kind:'INDEPENDENT_BASELINE',
  tool:'gacm-local-verifier',target:p.repository,parameters:{tranche:t.id,checkId:c.id,
   contractDigest:t.verificationContractDigest,candidateDigest:p.existingWorkspace!.initialCandidateDigest,oracleSha256:c.args[4]}});
 return action;
}

function parseResult(run:ProbeRun){
 if(run.termination||run.stderr.trim())return;
 let v;
 try{v=JSON.parse(run.stdout);}catch{return;}
 if(v?.id!=='C3.1'||typeof v.pass!=='boolean'||run.code!==(v.pass?0:1))return;
 const d=v.detail,h=d?.historical;
 if(!d||typeof d.newVersion!=='string'||!d.newVersion||!Array.isArray(h)||h.length!==12||
    h.some(x=>typeof x?.same!=='boolean'||'error' in x)||
    !['original','current','reversed','absent'].every(k=>typeof d[k]?.text==='string'&&Array.isArray(d[k].evidenceRefs))||
    d.history?.pass!==true||d.history.code!==0||!hex.test(d.history.logHash))return;
 for(const version of ['2.0.0','3.0.0','4.0.0'])for(const control of ['actual','reordered-decisions','no-commercial-decisions','multiple-opportunities'])
  if(!h.some(x=>x.version===version&&x.control===control))return;
 return v;
}
export function expectedBefore(c:OracleCheck,run:ProbeRun){
 const r=parseResult(run);
 return r?.pass===false&&hash(canonical(r))===c.expectedFailureSha256;
}
export function afterVerdict(run:ProbeRun):'PASS'|'FAIL'|'HOLD'{
 const r=parseResult(run);
 if(!r)return 'HOLD';
 if(!r.pass)return 'FAIL';
 return r.detail.historical.every((x:{same:boolean})=>x.same)&&
  !['1.0.0','2.0.0','3.0.0','4.0.0'].includes(r.detail.newVersion)?'PASS':'HOLD';
}

type Binding={p:BatchPlan;t:FrozenTranche;c:OracleCheck;proof:string};
function identity({p,t,c}:Binding){
 return {schema:'GACM_CP03_BEFORE_V1',planDigest:frozenDigest(p),batchId:p.batchId,trancheId:t.id,
   sourceSha:p.startSha,workspaceBinding:p.existingWorkspace!.bindingSha256,candidate:p.existingWorkspace!.initialCandidateDigest,
   contract:t.verificationContractDigest,recipe:t.executionRecipeDigest,oracleSha256:c.args[4],checkSha256:hash(canonical(c))};
}
export async function recordBefore(b:Binding,mode:'QUALIFICATION'|'DISPATCH',snapshot:()=>Promise<string>,execute:()=>Promise<ProbeRun>){
 const id=identity(b);
 await verifyExternalInputs([b.c]);
 const before=await snapshot();
 if(before!==id.candidate)throw Error('CP03_BASELINE_CANDIDATE_DRIFT');
 const run=await execute();
 const after=await snapshot();
 const valid=before===after&&expectedBefore(b.c,run);
 const body=JSON.stringify({identity:id,mode,run,before,after,observedAt:new Date().toISOString(),
  status:valid?'EXPECTED_FAILURE':'HOLD'})+'\n';
 const sha256=hash(body),file=path.join(b.proof,'cp03-before-'+sha256+'.json');
 await writeFile(file,body,{flag:'wx'});
 await verifyExternalInputs([b.c]);
 if(!valid||hash(await readFile(file))!==sha256)throw Error('CP03_EXPECTED_FAILURE_UNPROVEN');
 return {file,sha256};
}
export async function readBefore(b:Binding,sha256?:string){
 if(!sha256||!hex.test(sha256))throw Error('CP03_BEFORE_MISSING');
 const file=path.join(b.proof,'cp03-before-'+sha256+'.json');
 if(!(await lstat(file)).isFile())throw Error('CP03_BEFORE_FILE_INVALID');
 const bytes=await readFile(file);
 if(hash(bytes)!==sha256)throw Error('CP03_BEFORE_DIGEST_DRIFT');
 const v=JSON.parse(bytes.toString('utf8')),id=identity(b);
 if(v.mode!=='DISPATCH'||v.status!=='EXPECTED_FAILURE'||canonical(v.identity)!==canonical(id)||
    v.before!==id.candidate||v.after!==id.candidate||!expectedBefore(b.c,v.run))throw Error('CP03_BEFORE_BINDING_DRIFT');
 return file;
}
