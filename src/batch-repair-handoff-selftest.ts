import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCodexPrompt,type AuthorityHandoff} from './batch-live.js';

const plan:any={batchId:'diagnostic-reset',model:'gpt-5.6-luna',reasoningEffort:'medium'};
const tranche:any={id:'T1',objective:'Create the bounded candidate',allowedPaths:['src/**'],forbiddenPaths:['README.md']};

test('repair handoff carries failed check, expected/actual outcome, and correction boundary',()=>{
 const prompt=buildCodexPrompt(plan,tranche,2,'check-T1: expected exit code 0; actual exit code 1; no verifier output');
 assert.match(prompt,/Repair mode/);
 assert.match(prompt,/check-T1/);
 assert.match(prompt,/Expected outcome:.*exits 0/);
 assert.match(prompt,/Actual outcome:.*exit code 1/);
 assert.match(prompt,/Permitted correction boundary:.*allowed paths/);
 assert.match(prompt,/Do not preserve a known failing value/);
 assert.doesNotMatch(prompt,/Preserve the existing candidate/);
 assert.match(prompt,/Do not reset, stash, commit, push, deploy, publish/);
});

test('initial handoff does not smuggle repair instructions or contradictory preservation',()=>{
 const prompt=buildCodexPrompt(plan,tranche,1);
 assert.match(prompt,/Build mode/);
 assert.doesNotMatch(prompt,/Repair mode|Actual outcome|Do not preserve a known failing value/);
 assert.doesNotMatch(prompt,/Preserve the existing candidate/);
 assert.match(prompt,/allowed paths/);
});

test('executor recovery is distinct from independent-check repair and carries verified authority',()=>{
 const authority:AuthorityHandoff={sourcePath:'proof/BATCH-04-CANONICAL-AUTHORITY-SNAPSHOT.md',
  repository:'chriskulbaba2025/gacm-trial',commit:'a'.repeat(40),source:'GitHub connector, pinned commit.',
  digest:'b'.repeat(64),excerpt:'canonical'};
 const prompt=buildCodexPrompt(plan,tranche,2,'executor exited before receipt','EXECUTOR_RECOVERY',authority);
 assert.match(prompt,/Verified canonical governance handoff \(read-only\): PASS/);
 assert.match(prompt,/Executor recovery mode/);
 assert.doesNotMatch(prompt,/Independent-check repair mode/);
 assert.match(prompt,/Do not replay accepted tranches/);
 assert.match(prompt,/Authority commit/);
});

import {readIndependentFailure} from './batch-live.js';
import {canonical} from './batch-coordinator.js';
import {verifierFailureDetail} from './verifier-diagnostics.js';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

test('canonical failure admission accepts the exact protected verifier receipt and rejects drift',async()=>{
 const proof=await mkdtemp(path.join(tmpdir(),'charter-failure-'));
 try{
  const check={id:'GRANT-CORE',executable:'node' as const,args:['test.mjs'],timeoutSeconds:90,inputFiles:['test.mjs']};
  const contract={schema:'GACM_BATCH_VERIFIER_V1' as const,checks:[check]};
  const p:any={batchId:'batch',startSha:'a'.repeat(40),preparationProtocol:'GACM_CANONICAL_PREPARATION_V1'};
  const t:any={id:'T1',verificationContractDigest:createHash('sha256').update(canonical(contract)).digest('hex')};
  const prior:any={workspaceId:path.join(proof,'candidate'),sourceSha:p.startSha,changeDigest:'b'.repeat(64)};
  const ref=path.join(proof,'verifier-control-T1-GRANT-CORE-123.json');
  const journal=path.join(proof,'verifier-control-journal-T1-GRANT-CORE-122.json');
  const file=path.join(proof,'batch-T1-1-independent-failure.json');
  const receipt={schema:'GACM_FROZEN_VERIFIER_CONTROL_V1',trancheId:t.id,check,candidate:prior.changeDigest,
   restored:true,isolated:true,baselineSha:p.startSha,frozenInputs:[],journal,code:1,termination:null,
   stdout:'not ok 1 - grant lifecycle',stderr:'AssertionError: expected activation',dependencyChanged:false,status:'FAIL'};
  const journalBody={schema:'GACM_ISOLATED_VERIFIER_JOURNAL_V1',root:prior.workspaceId,candidateDigest:prior.changeDigest,
   baselineSha:p.startSha,files:[],candidateModified:false};
  const record={schema:'GACM_INDEPENDENT_FAILURE_V1',batchId:p.batchId,trancheId:t.id,runId:'batch-T1-1',
   candidateDigest:prior.changeDigest,contractDigest:t.verificationContractDigest,family:'PRODUCT_DEFECT:GRANT-CORE',
   reason:'GRANT-CORE:'+verifierFailureDetail(receipt.stdout,receipt.stderr,ref),evidenceRefs:[ref]};
  const json=(p:string,o:unknown)=>writeFile(p,JSON.stringify(o)+'\n');
  await json(journal,journalBody);await json(ref,receipt);await json(file,record);
  // Call through an optional-argument-compatible signature so the test also builds before the correction.
  const admit=(c:any=contract)=> (readIndependentFailure as any)(proof,p,t,1,prior,c);
  assert.equal(await admit(),record.reason);
  for(const drift of [
   {schema:'GACM_RELIABILITY_EVIDENCE_V1'},{trancheId:'T2'},{check:{...check,timeoutSeconds:91}},
   {candidate:'c'.repeat(64)},{baselineSha:'c'.repeat(40)},{restored:false},{isolated:false},{status:'PASS'},
   {code:0},{termination:'TIMEOUT'},{dependencyChanged:true},{frozenInputs:['test.mjs']},
   {stdout:'not ok 1',stderr:'Error: ECONNREFUSED'},{stdout:'',stderr:'unknown failure'},{journal:ref}
  ]){
   await json(ref,{...receipt,...drift});await assert.rejects(admit(),String(JSON.stringify(drift)));
  }
  await json(ref,receipt);
  for(const drift of [{candidateDigest:'c'.repeat(64)},{root:proof},{candidateModified:true},{files:['test.mjs']}]) {
   await json(journal,{...journalBody,...drift});await assert.rejects(admit());
  }
  await json(journal,journalBody);
  await assert.rejects(admit({...contract,checks:[{...check,timeoutSeconds:91}]}));
  await json(file,{...record,family:'VERIFIER_DEFECT:GRANT-CORE'});await assert.rejects(admit());
  await json(file,{...record,reason:record.reason+' tampered'});await assert.rejects(admit());
  await json(file,{...record,evidenceRefs:[path.join(proof,'verify-T1-GRANT-CORE-123.json')]});
  await json(path.join(proof,'verify-T1-GRANT-CORE-123.json'),{...receipt,after:prior.changeDigest});
  await assert.rejects(admit());
  await json(file,record);
  const before=await readFile(file);assert.equal(await admit(),record.reason);assert.deepEqual(await readFile(file),before);
  // Legacy format remains compatible with legacy plans only.
  delete p.preparationProtocol;
  const legacy=path.join(proof,'verify-T1-GRANT-CORE-123.json');
  const legacyReason='GRANT-CORE: expected exit code 0; actual exit code 1; '+verifierFailureDetail(receipt.stdout,receipt.stderr,legacy);
  await json(legacy,{check,candidate:prior.changeDigest,after:prior.changeDigest,code:1,termination:null,stdout:receipt.stdout,stderr:receipt.stderr});
  await json(file,{...record,reason:legacyReason,evidenceRefs:[legacy]});
  assert.equal(await readIndependentFailure(proof,p,t,1,prior),legacyReason);
 }finally{await rm(proof,{recursive:true,force:true});}
});
