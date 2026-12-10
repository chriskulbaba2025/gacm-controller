import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,lstat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {allowed,scopeHandoff,planChecklistRepair,normalizeChecklist,verifyChecklistDestinations} from './batch-scope-policy.js';
import type {FrozenTranche} from './batch-coordinator.js';
const source='docs/governance/P1_CHECKLIST.md',target='docs/governance/work-packages/P1_CHECKLIST.md';
const tranche={id:'P1',objective:'Build',allowedPaths:['src/**',target],forbiddenPaths:['.env','**/.env'],maxAttempts:2} as FrozenTranche;
const after={[source]:'a','src/code.ts':'b'};
test('signed exact output is derived without changing scope',()=>{
 assert.match(scopeHandoff(tranche).join('\n'),new RegExp(target.replace('.','\\.')));
 assert.equal(allowed(tranche,source),false);assert.equal(allowed(tranche,target),true);
 assert.deepEqual(planChecklistRepair(tranche,{},after,new Set([source])),{source,target});
});
test('cannot normalize tracked, preexisting, forbidden, ambiguous, unrelated or multiple escape paths',()=>{
 assert.equal(planChecklistRepair(tranche,{},after,new Set()),null);
 assert.equal(planChecklistRepair(tranche,{[source]:'prior'},after,new Set([source])),null);
 assert.equal(planChecklistRepair({...tranche,forbiddenPaths:[source]}, {},after,new Set([source])),null);
 assert.equal(planChecklistRepair({...tranche,allowedPaths:[...tranche.allowedPaths,'docs/governance/other/P1_CHECKLIST.md']},{},after,new Set([source])),null);
 assert.equal(planChecklistRepair(tranche,{}, {...after,'.env':'x'},new Set([source,'.env'])),null);
 assert.equal(planChecklistRepair(tranche,{}, {'other/P1_CHECKLIST.md':'a'},new Set(['other/P1_CHECKLIST.md'])),null);
 assert.equal(planChecklistRepair(tranche,{}, {...after,[target]:'existing'},new Set([source,target])),null);
});
test('relocation is byte-audited and updates only exact self-path; rechecks authority',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'scope-policy-'));
 try{
  await mkdir(path.join(root,'workspace/docs/governance/work-packages'),{recursive:true});
  await mkdir(path.join(root,'proof'));
  const workspace=path.join(root,'workspace'),proof=path.join(root,'proof','run');
  const original='Checklist\n- '+String.fromCharCode(96)+source+String.fromCharCode(96)+'\nOther: keep unchanged.\n';
  await writeFile(path.join(workspace,source),original);
  await verifyChecklistDestinations(workspace,tranche);
  let checks=0;
  const receipt=await normalizeChecklist(workspace,tranche,{},after,new Set([source]),proof,async()=>{checks++;});
  assert.ok(receipt);assert.equal(checks,2);
  assert.equal(await readFile(path.join(workspace,target),'utf8'),original.replace(source,target));
  assert.equal(await readFile(proof+'.original.md','utf8'),original);
  await assert.rejects(lstat(path.join(workspace,source)),{code:'ENOENT'});
  assert.equal(JSON.parse(await readFile(proof+'.receipt.json','utf8')).status,'RELOCATED');
 }finally{await rm(root,{recursive:true,force:true});}
});
test('physical destination collision fails closed, preserving both files',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'scope-policy-'));
 try{
  await mkdir(path.join(root,'docs/governance/work-packages'),{recursive:true});
  await writeFile(path.join(root,source),'original');await writeFile(path.join(root,target),'keep');
  await assert.rejects(normalizeChecklist(root,tranche,{},after,new Set([source]),path.join(root,'proof'),async()=>{}),/SCOPE_TARGET_EXISTS/);
  assert.equal(await readFile(path.join(root,source),'utf8'),'original');
  assert.equal(await readFile(path.join(root,target),'utf8'),'keep');
 }finally{await rm(root,{recursive:true,force:true});}
});
test('revocation before write stops without moving original',async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'scope-policy-'));
 try{
  await mkdir(path.join(root,'docs/governance/work-packages'),{recursive:true});await writeFile(path.join(root,source),'original');
  await assert.rejects(normalizeChecklist(root,tranche,{},after,new Set([source]),path.join(root,'proof'),async()=>{throw Error('REVOKED')}),/REVOKED/);
  assert.equal(await readFile(path.join(root,source),'utf8'),'original');await assert.rejects(lstat(path.join(root,target)),{code:'ENOENT'});
 }finally{await rm(root,{recursive:true,force:true});}
});
