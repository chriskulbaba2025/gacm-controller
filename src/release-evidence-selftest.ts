import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdir,mkdtemp,writeFile,rm,realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {canonical,type BatchPlan,type BatchState} from './batch-coordinator.js';
import {nativeAcceptance} from './release-evidence.js';
const hash=(x:string)=>createHash('sha256').update(x).digest('hex');
test('production handoff consumes the existing native frozen verifier controls, exact candidate only',async()=>{
 const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'native-release-proof-')));
 try{
  const proof=path.join(root,'proof');await mkdir(proof);await mkdir(path.join(root,'contracts'));
  const source='a'.repeat(40),candidate='b'.repeat(64);
  const check={id:'exact-check',executable:'node',args:['check'],timeoutSeconds:10};
  const contract={schema:'GACM_BATCH_VERIFIER_V1',checks:[check]};
  const file=path.join(root,'contracts','T1.json');
  await writeFile(file,JSON.stringify(contract));
  const p={startSha:source,tranches:[{id:'T1',verificationContractDigest:hash(canonical(contract))}]} as BatchPlan;
  const ref=path.join(proof,'native.json');
  const value={schema:'GACM_FROZEN_VERIFIER_CONTROL_V1',trancheId:'T1',baselineSha:source,candidate,check,
   status:'PASS',code:0,termination:null,restored:true,isolated:true,dependencyChanged:false};
  await writeFile(ref,JSON.stringify(value));
  const b={phase:'COMPLETE',inFlight:null,frozenDigest:'c'.repeat(64),lastCandidate:{changeDigest:candidate},
   accepted:[{evidenceRefs:[ref]}]} as BatchState;
  const digest=await nativeAcceptance(root,proof,p,b);assert.match(digest,/^[a-f0-9]{64}$/);
  for(const altered of [{...value,candidate:'d'.repeat(64)},{...value,status:'FAIL'},{...value,check:{...check,args:['other']}},{...value,schema:'GACM_LAUNCH_CHECKLIST_V1'}]){
   await writeFile(ref,JSON.stringify(altered));await assert.rejects(nativeAcceptance(root,proof,p,b),/FINAL_CANDIDATE_CHECK_MISSING/);
  }
  await writeFile(ref,JSON.stringify({...value,extra:'different receipt bytes'}));
  assert.notEqual(await nativeAcceptance(root,proof,p,b),digest);
  await writeFile(file,JSON.stringify({...contract,checks:[]}));await assert.rejects(nativeAcceptance(root,proof,p,b),/CONTRACT_DRIFT/);
 }finally{await rm(root,{recursive:true,force:true})}
});
