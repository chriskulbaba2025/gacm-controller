import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {assertLaunchVerifierIntegrity,snapshot} from './batch-live.js';
import {canonical,type BatchPlan} from './batch-coordinator.js';
import {assertVerifierIntegrityAdmission,runFrozenVerifierControl} from './verifier-integrity.js';
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const git=(root:string,...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8',windowsHide:true}).trim();
test('common launch gate refuses candidate-authored acceptance check before signing, including later tranches',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'charter-verifier-launch-'));
 try{
  const work=path.join(root,'work'),contracts=path.join(root,'contracts');
  await mkdir(work);await mkdir(contracts);
  git(work,'init','-q');git(work,'config','user.name','test');git(work,'config','user.email','test@example.invalid');
  await writeFile(path.join(work,'old.test.mjs'),'import assert from "node:assert/strict";assert.equal(2+2,4);\n');
  git(work,'add','.');git(work,'commit','-qm','signed baseline');const startSha=git(work,'rev-parse','HEAD');
  const c1={schema:'GACM_BATCH_VERIFIER_V1',checks:[{id:'earlier',executable:'node',args:['old.test.mjs'],timeoutSeconds:10}]};
  const c2={schema:'GACM_BATCH_VERIFIER_V1',checks:[{id:'integration-behavior',executable:'node',args:['new.test.mjs'],timeoutSeconds:10}]};
  await writeFile(path.join(contracts,'T1.json'),JSON.stringify(c1));await writeFile(path.join(contracts,'T2.json'),JSON.stringify(c2));
  const p={startSha,tranches:[{id:'T1',verificationContractDigest:hash(canonical(c1))},{id:'T2',verificationContractDigest:hash(canonical(c2))}]} as BatchPlan;
  await writeFile(path.join(work,'new.test.mjs'),'console.log("PASS");\n');
  assert.equal(execFileSync(process.execPath,['new.test.mjs'],{cwd:work,encoding:'utf8'}).trim(),'PASS');
  const before=await snapshot(work,startSha);
  const expected='VERIFIER_INTEGRITY:NO_BASELINE:integration-behavior:new.test.mjs:VERIFIER_INPUT_AUTHORED_BY_BUILDER';
  await assert.rejects(()=>assertLaunchVerifierIntegrity(p,contracts,work),e=>e instanceof Error&&e.message===expected);
  let ran=false;const result=await runFrozenVerifierControl(c2.checks[0],['new.test.mjs'],{root:work,startSha,proofDir:root,trancheId:'T2',candidateDigest:before.digest,digest:async()=>before.digest,run:async()=>{ran=true;return {code:0,stdout:'',stderr:''}}});
  assert.equal(result.status,'NO_BASELINE');assert.equal(ran,false);
  assert.equal((await snapshot(work,startSha)).digest,before.digest);
  // Replacing the contract with a known baseline is allowed; the runtime still independently tests it.
  const corrected={...c2,checks:[{...c2.checks[0],args:['old.test.mjs']}]};
  await writeFile(path.join(contracts,'T2.json'),JSON.stringify(corrected));
  await assert.rejects(()=>assertLaunchVerifierIntegrity(p,contracts,work),/CHECK_CONTRACT_DRIFT/);
  p.tranches[1].verificationContractDigest=hash(canonical(corrected));
  await assertLaunchVerifierIntegrity(p,contracts,work);
  await writeFile(path.join(work,'old.test.mjs'),'console.log("edited verifier");\n');
  const edited=await snapshot(work,startSha);
  await assertVerifierIntegrityAdmission(corrected.checks[0],edited.names,{root:work,startSha});
  await assert.rejects(()=>assertVerifierIntegrityAdmission({...corrected.checks[0],args:['old.test.mjs',path.resolve(root,'outside.mjs')]},edited.names,{root:work,startSha}),/VERIFIER_ARGUMENT_OUTSIDE_ISOLATED_WORKSPACE/);
 }finally{await rm(root,{recursive:true,force:true});}
});
