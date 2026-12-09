/** Trusted local operator utility. Does not grant authority or dispatch a model. */
import {readFile,mkdir,open} from 'node:fs/promises';
import {createInterface} from 'node:readline/promises';
import {stdin,stdout} from 'node:process';
import path from 'node:path';
import {frozenDigest,type BatchPlan} from '../src/batch-coordinator.js';
import {prepareStandingInvocation,standingWorkflowDigest} from '../src/standing-approval.js';
import {verifyBatchApproval} from '../src/batch-live.js';
const arg=(name:string)=>{const i=process.argv.indexOf(name);return i<0?undefined:process.argv[i+1];};
const required=(name:string)=>{const s=arg(name);if(!s)throw Error('MISSING_'+name);return s;};
const absolute=(s:string)=>{if(!path.isAbsolute(s))throw Error('ABSOLUTE_PATH_REQUIRED');return path.resolve(s);};
async function main(){
 const mode=process.argv[2];
 const dir=absolute(process.env.GACM_BATCH_APPROVAL_DIR||'');
 if(mode==='prepare'){
  const template=JSON.parse(await readFile(absolute(required('--template')),'utf8')) as BatchPlan;
  if(!template.standingAuthority)throw Error('STANDING_TEMPLATE_REQUIRED');
  const plan=prepareStandingInvocation(template);
  const a=await verifyBatchApproval(plan,frozenDigest(plan));
  if(a.status!=='PASS'||a.authorityId!==plan.approval.authorityRecord||a.digest!==frozenDigest(plan))
   throw Error('STANDING_APPROVAL_MISSING_REVOKED_OR_DRIFT');
  const out=absolute(required('--out'));
  const handle=await open(out,'wx');
  try{await handle.writeFile(JSON.stringify(plan,null,2)+'\n');await handle.sync();}
  finally{await handle.close();}
  console.log(JSON.stringify({result:'PREPARED_NOT_DISPATCHED',batchId:plan.batchId,workflowDigest:standingWorkflowDigest(plan),path:out}));
 }else if(mode==='revoke'){
  const id=required('--authority');
  if(!/^standing-[a-z0-9][a-z0-9-]{1,80}[a-z0-9]$/.test(id))throw Error('INVALID_STANDING_AUTHORITY_ID');
  const rl=createInterface({input:stdin,output:stdout});
  let response:string;
  try{response=await rl.question('Revoke standing workflow '+id+'? Type REVOKE: ');}
  finally{rl.close();}
  if(response.trim()!=='REVOKE')throw Error('REVOCATION_NOT_CONFIRMED');
  const target=path.join(dir,'standing-revoked');await mkdir(target,{recursive:true});
  const h=await open(path.join(target,id+'.json'),'wx');
  try{await h.writeFile(JSON.stringify({schema:'GACM_STANDING_REVOCATION_V1',authorityId:id,revokedAt:new Date().toISOString()})+'\n');await h.sync();}
  finally{await h.close();}
  console.log('STANDING_AUTHORITY_REVOKED:'+id);
 }else throw Error('USAGE: prepare --template <absolute path> --out <absolute path> | revoke --authority <id>');
}
main().catch(e=>{console.error(e instanceof Error?e.message:'STANDING_OPERATOR_HOLD');process.exitCode=1;});
