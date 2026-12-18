import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,writeFile,realpath} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
import os from 'node:os';
import {JsonBatchStateStore,type BatchState} from './batch-coordinator.js';
const state:BatchState={schema:'GACM_SEQUENTIAL_BATCH_STATE_V1',batchId:'durable-fixture',frozenDigest:'a'.repeat(64),phase:'VERIFYING',trancheIndex:1,attempts:{ONE:1,TWO:1},familyAttempts:{},executionCount:2,startedAt:new Date().toISOString(),reservedSpendUsd:0,actualSpendUsd:0,inFlight:{trancheId:'TWO',operationId:'native-fixture'},accepted:[],lastCandidate:null};
test('native batch persistence survives acknowledged abrupt process termination without false acceptance',async t=>{
 const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'charter-batch-durable-')));
 try{
  const fixture=path.join(root,'fixture.mjs'),stateFile=path.join(root,'input.json');
  await writeFile(stateFile,JSON.stringify(state));
  const module=pathToFileURL(path.resolve('src/batch-coordinator.ts')).href;
  await writeFile(fixture,'import {JsonBatchStateStore} from '+JSON.stringify(module)+';\nimport {readFile} from "node:fs/promises";\nconst [dir,file,mode]=process.argv.slice(2);const store=new JsonBatchStateStore(dir);const s=JSON.parse(await readFile(file,"utf8"));\nasync function persist(){await store.save(s);process.stdout.write("ACK\\n");await new Promise(()=>setInterval(()=>{},1000));}\nif(mode==="locked")await store.withLock(s.batchId,persist);else await persist();\n');
  async function interrupted(dir:string,mode:string){
   await mkdir(dir,{recursive:true});
   const child=spawn(process.execPath,['--import','tsx',fixture,dir,stateFile,mode],{cwd:process.cwd(),windowsHide:true,stdio:['ignore','pipe','pipe']});
   let stdout='',stderr='';child.stderr.on('data',b=>stderr+=String(b));
   const close=new Promise<void>(resolve=>child.once('close',()=>resolve()));
   try{
    await new Promise<void>((resolve,reject)=>{
     const timer=setTimeout(()=>reject(Error('PERSISTENCE_FIXTURE_ACK_TIMEOUT:'+stderr)),15000);
     child.once('error',e=>{clearTimeout(timer);reject(e);});
     child.once('close',()=>{clearTimeout(timer);if(!stdout.includes('ACK\n'))reject(Error('PERSISTENCE_FIXTURE_EXIT_BEFORE_ACK:'+stderr));});
     child.stdout.on('data',b=>{stdout+=String(b);if(stdout.includes('ACK\n')){clearTimeout(timer);resolve();}});
    });
   }finally{child.kill('SIGKILL');await close;}
   const persisted=await new JsonBatchStateStore(dir).load(state.batchId);
   assert.deepEqual(persisted,state);assert.notEqual(persisted?.phase,'COMPLETE');
  }
  await t.test('acknowledged JSON state and spent attempts survive real forced termination',async()=>{
   await interrupted(path.join(root,'unlocked'),'unlocked');
  });
  await t.test('interrupted lock refuses another writer and preserves the in-flight state',async()=>{
   const dir=path.join(root,'locked');await interrupted(dir,'locked');
   const store=new JsonBatchStateStore(dir);const prior=await readFile(path.join(dir,state.batchId+'.json'));
   let callback=false;await assert.rejects(store.withLock(state.batchId,async()=>{callback=true;}),{code:'EEXIST'});
   assert.equal(callback,false);assert.deepEqual(await readFile(path.join(dir,state.batchId+'.json')),prior);
  });
  await t.test('state store rejects traversal and noncanonical filenames before write',async()=>{
   const dir=path.join(root,'denied'),store=new JsonBatchStateStore(dir);
   await assert.rejects(store.save({...state,batchId:'../outside'}),/INVALID_BATCH_STATE_ID/);
   await assert.rejects(store.save({...state,batchId:'...'}),/INVALID_BATCH_STATE_ID/);
   await assert.rejects(store.load('NUL'),/INVALID_BATCH_STATE_ID/);
  });
 }finally{await rm(root,{recursive:true,force:true});}
});
