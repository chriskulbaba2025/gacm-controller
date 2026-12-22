/** Charter C regression tests: executor sandbox qualification before model dispatch. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,rm,access} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {evaluateExecutorSandboxReadiness,probeExecutorSandbox,executorSandboxConfigArgs,pipeDependentForm,classifyNetworkIsolation,
 SANDBOX_PROBE_SCRIPT,HOST_NETWORK_CONTROL_SCRIPT,parseHostNetworkControl,type ExecutorSandboxProbe,type CheckShape,type ProbeRun} from './executor-sandbox.js';

const probe=(o:Partial<ExecutorSandboxProbe>={}):ExecutorSandboxProbe=>({schema:'GACM_EXECUTOR_SANDBOX_PROBE_V1',sandboxCli:'AVAILABLE',
 nodeInSandbox:'AVAILABLE',pipedChildProcess:'ALLOWED',detachedChildProcess:'ALLOWED',network:'BLOCKED',executables:{node:'AVAILABLE',npm:'AVAILABLE'},
 workspaceUnchanged:true,detail:[],usageCapacity:'NOT_MEASURED',providerAvailability:'NOT_MEASURED',...o});
const W={};
const checks:CheckShape[]=[
 {id:'unit',executable:'node',args:['--test','src/a.test.js']},
 {id:'tsx-unit',executable:'node',args:['--import','tsx','--test','src/b.test.ts']},
 {id:'iso',executable:'node',args:['--test','--test-isolation=none','src/c.test.js']},
 {id:'npm-check',executable:'npm',args:['run','check']},
 {id:'script',executable:'node',args:['scripts/verify.mjs']},
];

test('read-only pilots are not sandbox-qualified (no builder writes or tests)',()=>{
 assert.equal(evaluateExecutorSandboxReadiness({businessDispatch:'BUSINESS_MCP_V1'},null,checks).status,'NOT_APPLICABLE');
});

test('missing, failed or mutating probes HOLD before dispatch',()=>{
 assert.equal(evaluateExecutorSandboxReadiness(W,null,checks).reason,'EXECUTOR_SANDBOX_NOT_QUALIFIED');
 assert.equal(evaluateExecutorSandboxReadiness(W,probe({workspaceUnchanged:false}),checks).reason,'EXECUTOR_SANDBOX_PROBE_MUTATED_WORKSPACE');
 assert.equal(evaluateExecutorSandboxReadiness(W,probe({sandboxCli:'UNAVAILABLE'}),checks).reason,'EXECUTOR_SANDBOX_CLI_UNAVAILABLE');
 assert.equal(evaluateExecutorSandboxReadiness(W,probe({nodeInSandbox:'UNAVAILABLE'}),checks).reason,'EXECUTOR_SANDBOX_UNAVAILABLE');
 assert.equal(evaluateExecutorSandboxReadiness(W,probe({executables:{node:'AVAILABLE',npm:'UNAVAILABLE'}}),checks).reason,'EXECUTOR_SANDBOX_EXECUTABLE_UNAVAILABLE:npm');
});

test('network isolation must actually hold inside the sandbox',()=>{
 assert.equal(evaluateExecutorSandboxReadiness(W,probe({network:'ALLOWED'}),checks).reason,'EXECUTOR_SANDBOX_NETWORK_NOT_ISOLATED');
 const u=evaluateExecutorSandboxReadiness(W,probe({network:'UNKNOWN'}),checks);
 assert.equal(u.status,'READY');assert.ok(u.constraints.includes('NETWORK_ISOLATION_UNKNOWN'));
 assert.ok(!evaluateExecutorSandboxReadiness(W,probe(),checks).constraints.includes('NETWORK_ISOLATION_UNKNOWN'));
});

test('executables not required by frozen checks do not HOLD',()=>{
 const r=evaluateExecutorSandboxReadiness(W,probe({executables:{node:'AVAILABLE'}}),[checks[0]]);
 assert.equal(r.status,'READY');
});

test('denied piped spawn is a recorded constraint naming affected checks, never a false HOLD',()=>{
 const r=evaluateExecutorSandboxReadiness(W,probe({pipedChildProcess:'DENIED'}),checks);
 assert.equal(r.status,'READY');
 assert.ok(r.constraints.includes('PIPED_CHILD_PROCESS_DENIED'));
 assert.deepEqual(r.affectedChecks.map(c=>c.checkId),['unit','tsx-unit']);
 assert.ok(r.affectedChecks.every(c=>c.fallback==='add --test-isolation=none'));
 // allowed sandbox: no constraint, no affected checks
 const ok=evaluateExecutorSandboxReadiness(W,probe(),checks);
 assert.ok(!ok.constraints.includes('PIPED_CHILD_PROCESS_DENIED'));assert.equal(ok.affectedChecks.length,0);
});

test('usage capacity and provider availability are reported NOT_MEASURED, never assumed',()=>{
 const r=evaluateExecutorSandboxReadiness(W,probe(),checks);
 assert.ok(r.constraints.includes('USAGE_CAPACITY_NOT_MEASURED')&&r.constraints.includes('PROVIDER_AVAILABILITY_NOT_MEASURED'));
});

test('pipe-dependent form detection',()=>{
 assert.ok(pipeDependentForm(checks[0]));assert.ok(pipeDependentForm(checks[1]));
 assert.equal(pipeDependentForm(checks[2]),null);assert.equal(pipeDependentForm(checks[3]),null);assert.equal(pipeDependentForm(checks[4]),null);
});

const runner=(replies:Record<string,ProbeRun>)=>async(command:string[])=>{
 const key=command.includes(SANDBOX_PROBE_SCRIPT)?'probe':command.join(' ');
 const r=replies[key]??replies['*'];if(!r)throw Error('unexpected '+key);return r;
};
test('probe parses sandbox capability evidence and detects mutation',async()=>{
 let status='';
 const denied=await probeExecutorSandbox(new Set(['node','npm'] as const),{nodeExecutable:'node',npmCli:'npm-cli.js',workspaceStatus:async()=>status,
  runInSandbox:runner({probe:{code:0,stdout:'GACM_SANDBOX_PROBE {"node":"v24","piped":"EPERM","ignored":"OK"}\n',stderr:''},
   'node npm-cli.js --version':{code:0,stdout:'11.9.0',stderr:''}})});
 assert.equal(denied.pipedChildProcess,'DENIED');assert.equal(denied.detachedChildProcess,'ALLOWED');
 assert.equal(denied.executables.npm,'AVAILABLE');assert.equal(denied.workspaceUnchanged,true);
 const usage=await probeExecutorSandbox(new Set(['node'] as const),{nodeExecutable:'node',workspaceStatus:async()=>'',
  runInSandbox:runner({probe:{code:2,stdout:'',stderr:'error: the following required arguments were not provided:\nUsage: codex sandbox'}})});
 assert.equal(usage.sandboxCli,'UNAVAILABLE');
 const mutating=await probeExecutorSandbox(new Set(['node'] as const),{nodeExecutable:'node',workspaceStatus:async()=>{const s=status;status='?? new.txt';return s;},
  runInSandbox:runner({probe:{code:0,stdout:'GACM_SANDBOX_PROBE {"piped":"OK","ignored":"OK"}',stderr:''}})});
 assert.equal(mutating.workspaceUnchanged,false);
});

test('network isolation is claimed only on a sandbox denial confirmed by a reachable host control (audit B Obs 3)',async()=>{
 assert.equal(classifyNetworkIsolation('CONNECTED'),'ALLOWED');
 assert.equal(classifyNetworkIsolation('ERROR:EACCES','CONNECTED'),'BLOCKED');
 assert.equal(classifyNetworkIsolation('ERROR:EPERM','CONNECTED'),'BLOCKED');
 for(const raw of ['TIMEOUT','ERROR:ECONNREFUSED','ERROR:ENETUNREACH','ERROR:EHOSTUNREACH','ERROR:SIMULATED',undefined])
  assert.equal(classifyNetworkIsolation(raw,'CONNECTED'),'UNKNOWN',String(raw)+' is inconclusive');
 for(const host of [undefined,'NOT_RUN','TIMEOUT','ERROR:ENETUNREACH'])
  assert.equal(classifyNetworkIsolation('ERROR:EACCES',host),'UNKNOWN','denial without a reachable host control is inconclusive: '+host);
 let hostCalls=0;
 const mk=(net:string,host:string)=>probeExecutorSandbox(new Set(['node'] as const),{nodeExecutable:'node',workspaceStatus:async()=>'',
  runInSandbox:runner({probe:{code:0,stdout:'GACM_SANDBOX_PROBE '+JSON.stringify({piped:'OK',ignored:'OK',network:net})+'\n',stderr:''}}),
  hostNetworkControl:async()=>{hostCalls++;return host;}});
 const timeout=await mk('TIMEOUT','CONNECTED');
 assert.equal(timeout.network,'UNKNOWN');assert.equal(timeout.networkHostControl,'NOT_RUN');assert.equal(hostCalls,0,'host control only after a denial');
 assert.ok(evaluateExecutorSandboxReadiness(W,timeout,[checks[0]]).constraints.includes('NETWORK_ISOLATION_UNKNOWN'));
 const denied=await mk('ERROR:EACCES','CONNECTED');assert.equal(denied.network,'BLOCKED');assert.equal(hostCalls,1);
 const hostDown=await mk('ERROR:EACCES','TIMEOUT');assert.equal(hostDown.network,'UNKNOWN');
 assert.equal((await mk('CONNECTED','CONNECTED')).network,'ALLOWED');
 assert.equal(parseHostNetworkControl('noise\nGACM_HOST_NETWORK_CONTROL CONNECTED\n'),'CONNECTED');
 assert.equal(parseHostNetworkControl(''),'ERROR:NO_OUTPUT');
});

const controller=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
test('one source of truth: codex exec uses the same sandbox config as the probe',async()=>{
 const src=await readFile(path.join(controller,'src','batch-live.ts'),'utf8');
 assert.doesNotMatch(src,/windows\.sandbox=/,'batch-live.ts must not hard-code sandbox config');
 assert.match(src,/'exec'[\s\S]{0,200}'--sandbox',executorSandboxMode\(p,t\),\.\.\.executorSandboxConfigArgs\(p\)/);
 assert.match(src,/'sandbox','-P',':workspace',\.\.\.executorSandboxConfigArgs\(p\)/);
});

// Real integration on this machine: the actual Codex Windows sandbox. No model call, no provider.
const CODEX=process.env.PRYSM_GACM_CODEX_CLI_JS||'C:\\Users\\kulba\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js';
const hasCodex=await access(CODEX).then(()=>process.platform==='win32',()=>false);
test('REAL sandbox: exact executor config (elevated) allows child processes and blocks network; unelevated control reproduces spawn EPERM',{skip:hasCodex?false:'codex CLI not installed (NOT_RUN)'},async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'gacm-sandbox-real-'));
 try{
  spawnSync('git',['init','-q'],{cwd:dir});
  const status=async()=>spawnSync('git',['status','--porcelain','--untracked-files=all'],{cwd:dir,encoding:'utf8'}).stdout;
  const run=(config:string[])=>async(command:string[]):Promise<ProbeRun>=>{
   const r=spawnSync(process.execPath,[CODEX,'sandbox','-P',':workspace',...config,'-C',dir,'--',...command],{cwd:dir,encoding:'utf8',timeout:60000});
   return {code:r.status??-1,stdout:r.stdout??'',stderr:r.stderr??''};
  };
  const hostControl=async()=>parseHostNetworkControl(spawnSync(process.execPath,['-e',HOST_NETWORK_CONTROL_SCRIPT],{encoding:'utf8',timeout:15000}).stdout??'');
  const exact=await probeExecutorSandbox(new Set(['node'] as const),{nodeExecutable:process.execPath,workspaceStatus:status,runInSandbox:run(executorSandboxConfigArgs()),hostNetworkControl:hostControl});
  assert.equal(exact.sandboxCli,'AVAILABLE');assert.equal(exact.nodeInSandbox,'AVAILABLE');
  assert.equal(exact.pipedChildProcess,'ALLOWED','elevated executor sandbox allows piped child processes');
  console.log('REAL network evidence: sandbox='+exact.networkSandboxResult+' hostControl='+exact.networkHostControl+' => '+exact.network);
  if(exact.networkHostControl==='CONNECTED')assert.equal(exact.network,'BLOCKED','elevated executor sandbox enforces network_access=false (host control reached the endpoint)');
  else assert.equal(exact.network,'UNKNOWN','without a reachable host control, isolation is not claimed');
  assert.equal(exact.detachedChildProcess,'ALLOWED');assert.equal(exact.workspaceUnchanged,true);
  const control=await probeExecutorSandbox(new Set(['node'] as const),{nodeExecutable:process.execPath,workspaceStatus:status,
   runInSandbox:run(['-c','windows.sandbox="unelevated"','-c','sandbox_workspace_write.network_access=false'])});
  assert.equal(control.pipedChildProcess,'DENIED','negative control: unelevated sandbox denies piped child processes (historical spawn EPERM)');
  assert.equal(evaluateExecutorSandboxReadiness({},control,[]).status==='HOLD'||control.network!=='ALLOWED',true,'unelevated without enforced network isolation must HOLD');
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('sandbox input probe deduplicates shared oracle, checks manifests, and cannot mask host or probe failure',async()=>{
 const {writeFile}=await import('node:fs/promises');
 const {createHash}=await import('node:crypto');
 const root=await mkdtemp(path.join(os.tmpdir(),'charter-external-'));
 try{
  const oracle=path.join(root,'oracle with spaces.mjs'),manifest=path.join(root,'inputs.json');
  await writeFile(oracle,'export {};');await writeFile(manifest,'[]');
  const pin={path:manifest,sha256:createHash('sha256').update('[]').digest('hex')};
  const checks=[{id:'C3.1',executable:'node' as const,args:[oracle],externalInputs:[pin]},
   {id:'C3.2',executable:'node' as const,args:[oracle]},{id:'local',executable:'node' as const,args:['test.js']}];
  const measure=async(answer:string)=>{
   const p=await probeExecutorSandbox(new Set(['node']),{nodeExecutable:process.execPath,workspaceStatus:async()=>'',
    runInSandbox:async args=>{
     if(args.includes(SANDBOX_PROBE_SCRIPT))return {code:0,stdout:'GACM_SANDBOX_PROBE {"piped":"OK","ignored":"OK","network":"ERROR:UNKNOWN"}',stderr:''};
     assert.deepEqual(args.slice(args.indexOf('--')+1),[oracle,manifest]);
     if(answer==='real'){
      const r=spawnSync(args[0],args.slice(1),{encoding:'utf8'});return {code:r.status!,stdout:r.stdout,stderr:r.stderr};
     }
     return {code:0,stdout:answer,stderr:''};
    }},checks);
   return evaluateExecutorSandboxReadiness({},p,checks);
  };
  assert.equal((await measure('real')).probe?.inputReads?.[0].denied,0);
  const isolated=await measure('["OK","EPERM"]');
  assert.equal(isolated.status,'READY');
  assert.deepEqual(isolated.constraints.filter(k=>k.startsWith('CHECK_')),['CHECK_INDEPENDENT_ONLY:C3.1']);
  assert.deepEqual((await measure('["EACCES","OK"]')).constraints.filter(k=>k.startsWith('CHECK_')),['CHECK_INDEPENDENT_ONLY:C3.1','CHECK_INDEPENDENT_ONLY:C3.2']);
  for(const bad of ['[]','garbage','["ENOENT","OK"]'])assert.equal((await measure(bad)).status,'HOLD');
  await writeFile(manifest,'[1]');assert.equal((await measure('real')).reason,'EXTERNAL_INPUT_DRIFT:C3.1');
  await writeFile(manifest,'[]');await rm(oracle);assert.match((await measure('real')).reason!,/UNAVAILABLE_ON_HOST/);
 }finally{await rm(root,{recursive:true,force:true});}
});
