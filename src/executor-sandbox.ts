/**
 * Executor sandbox qualification (Charter systemic correction C).
 *
 * Existing preflight qualifies the HOST (auth, dependencies, executables, MCP
 * context, window). The builder, however, runs inside the Codex Windows sandbox,
 * where historically `spawn EPERM` made required builder tests impossible after
 * readiness had passed. This module qualifies the executor's ACTUAL sandbox,
 * locally, before any model dispatch: no provider call, no expenditure, no
 * candidate mutation (verified by Git status before/after).
 *
 * The sandbox configuration is defined once here and used by both the probe and
 * `codex exec`, so the probe cannot drift from what the executor really gets.
 */

import {probeCheckInputs,type ExternalInput,type ReadReport} from './check-inputs.js';
export type SandboxPlanShape={businessDispatch?:string;objectiveBudget?:{amendment?:{schema?:string}};tranches?:ReadonlyArray<{id:string;forbiddenPaths?:readonly string[]}>};

/** Single source of truth for the executor's Windows sandbox overrides.
 * Owner decision 2026-12-17: elevated. Proven on the host with `codex sandbox`: piped child
 * processes work (node --test, git, test runners) and network is actually blocked, whereas
 * unelevated denied piped spawns (historical spawn EPERM holds) and did NOT enforce
 * network_access=false. Writes outside the workspace stay denied in both modes. */
export function executorSandboxConfigArgs(_p?:SandboxPlanShape):string[]{
 return ['-c','windows.sandbox="elevated"','-c','sandbox_workspace_write.network_access=false'];
}
/** `codex exec --sandbox <mode>` for this plan. Read-only pilots never write or test. */
export function executorSandboxMode(p:SandboxPlanShape,t?:{id:string}):'read-only'|'workspace-write'{
 if(p.businessDispatch==='BUSINESS_MCP_V1')return 'read-only';
 if(p.objectiveBudget?.amendment?.schema==='GACM_OBJECTIVE_BUDGET_AMENDMENT_V1'&&
    p.tranches?.length===1&&p.tranches[0]?.forbiddenPaths?.includes('**'))return 'read-only';
 if(p.objectiveBudget?.amendment?.schema==='GACM_OBJECTIVE_BUDGET_AMENDMENT_V2'&&
    t&&p.tranches?.length===2&&p.tranches[1]?.id===t.id)return 'read-only';
 return 'workspace-write';
}

export type ProbeRun={code:number;stdout:string;stderr:string;termination?:'TIMEOUT'|'SIGNAL'|'SPAWN_ERROR'};
export type ChildProcessCapability='ALLOWED'|'DENIED'|'UNKNOWN';
export type ExecutableName='npm'|'node'|'python';

export type ExecutorSandboxProbe={
 schema:'GACM_EXECUTOR_SANDBOX_PROBE_V1';
 sandboxCli:'AVAILABLE'|'UNAVAILABLE';
 nodeInSandbox:'AVAILABLE'|'UNAVAILABLE';
 pipedChildProcess:ChildProcessCapability;
 detachedChildProcess:ChildProcessCapability;
 /** Outbound network from inside the sandbox (configured off). ALLOWED means isolation is not enforced. */
 network:'BLOCKED'|'ALLOWED'|'UNKNOWN';
 /** Raw sandbox connection outcome (CONNECTED, TIMEOUT or ERROR:<code>) and the host control outcome
  * (same endpoint, outside the sandbox; NOT_RUN unless the sandbox reported a denial). */
 networkSandboxResult?:string;
 networkHostControl?:string;
 executables:Partial<Record<ExecutableName,'AVAILABLE'|'UNAVAILABLE'>>;
 workspaceUnchanged:boolean;
 detail:string[];
 inputReads?:ReadReport[];
 inputFailure?:string;
 /** Not measurable locally without a provider call; recorded honestly, never assumed. */
 usageCapacity:'NOT_MEASURED';
 providerAvailability:'NOT_MEASURED';
};

export type CheckShape={id:string;executable:ExecutableName;args:string[];externalInputs?:ExternalInput[]};
export type ExecutorSandboxReadiness={
 schema:'GACM_EXECUTOR_SANDBOX_READINESS_V1';
 status:'READY'|'HOLD'|'NOT_APPLICABLE';
 reason?:string;
 constraints:string[];
 /** Frozen checks known to need piped child processes in their default form. */
 affectedChecks:Array<{checkId:string;form:string;fallback?:string}>;
 probe?:ExecutorSandboxProbe;
};

const MARK='GACM_SANDBOX_PROBE ';
/** Runs inside the sandbox. Spawns `node -e 0` twice: piped stdio (what `node --test`
 * default isolation and most spawnSync helpers use) and ignored stdio, then attempts one TCP
 * connection (no data sent) and reports the RAW outcome. Isolation is decided by
 * classifyNetworkIsolation with a host control, never by the sandbox outcome alone. Writes nothing. */
export const SANDBOX_PROBE_SCRIPT=
 "const cp=require('child_process');const t=o=>{try{const r=cp.spawnSync(process.execPath,['-e','0'],{stdio:o,timeout:15000});"+
 "return r.error?String(r.error.code||'ERROR'):(r.status===0?'OK':'EXIT_'+r.status)}catch(e){return String(e&&e.code||'THROW')}};"+
 "const r={node:process.version,piped:t('pipe'),ignored:t('ignore')};const done=n=>{r.network=n;console.log('"+MARK+"'+JSON.stringify(r));process.exit(0)};"+
 "try{const s=require('net').connect({host:'1.1.1.1',port:443,timeout:5000});s.on('connect',()=>{s.destroy();done('CONNECTED')});"+
 "s.on('timeout',()=>{s.destroy();done('TIMEOUT')});s.on('error',e=>done('ERROR:'+(e&&e.code||'UNKNOWN')))}catch(e){done('ERROR:'+(e&&e.code||'THROW'))}";

const HOST_MARK='GACM_HOST_NETWORK_CONTROL ';
/** Host control, run OUTSIDE the sandbox against the same endpoint: proves the endpoint is reachable from this
 * host, so a sandbox denial means isolation rather than an endpoint or host network failure. No data sent. */
export const HOST_NETWORK_CONTROL_SCRIPT=
 "const done=n=>{console.log('"+HOST_MARK+"'+n);process.exit(0)};try{const s=require('net').connect({host:'1.1.1.1',port:443,timeout:5000});"+
 "s.on('connect',()=>{s.destroy();done('CONNECTED')});s.on('timeout',()=>{s.destroy();done('TIMEOUT')});s.on('error',e=>done('ERROR:'+(e&&e.code||'UNKNOWN')))}catch(e){done('ERROR:'+(e&&e.code||'THROW'))}";
export function parseHostNetworkControl(stdout:string):string{
 const l=stdout.split(/\r?\n/).find(x=>x.startsWith(HOST_MARK));return l?l.slice(HOST_MARK.length).trim():'ERROR:NO_OUTPUT';
}
/** Sandbox denial codes: the OS refused the socket for this process (observed EACCES under the elevated sandbox). */
const SANDBOX_DENIAL=new Set(['ERROR:EACCES','ERROR:EPERM']);
export const isSandboxNetworkDenial=(raw:unknown)=>typeof raw==='string'&&SANDBOX_DENIAL.has(raw);
/**
 * ALLOWED: the sandbox connected (isolation definitely not enforced).
 * BLOCKED: the sandbox got a denial code AND the host control reached the same endpoint.
 * UNKNOWN: anything else (timeouts, refused/unreachable, other errors, or no host control): an endpoint or
 * host network failure is not evidence of sandbox isolation.
 */
export function classifyNetworkIsolation(sandboxRaw:unknown,hostControl?:string):'BLOCKED'|'ALLOWED'|'UNKNOWN'{
 if(sandboxRaw==='CONNECTED')return 'ALLOWED';
 if(isSandboxNetworkDenial(sandboxRaw)&&hostControl==='CONNECTED')return 'BLOCKED';
 return 'UNKNOWN';
}

const capability=(v:unknown):ChildProcessCapability=>v==='OK'?'ALLOWED':v==='EPERM'||v==='EACCES'?'DENIED':'UNKNOWN';

export type ProbeDeps={
 /** Runs `codex sandbox ... -- <command...>` with the exact executor config; returns raw result. */
 runInSandbox:(command:string[])=>Promise<ProbeRun>;
 /** Git status --porcelain of the workspace (to prove the probe mutated nothing). */
 workspaceStatus:()=>Promise<string>;
 nodeExecutable:string;
 npmCli?:string;
 /** Runs HOST_NETWORK_CONTROL_SCRIPT outside the sandbox; returns the raw outcome. Only called after a sandbox denial. */
 hostNetworkControl?:()=>Promise<string>;
};

export async function probeExecutorSandbox(required:ReadonlySet<ExecutableName>,d:ProbeDeps,checks:readonly CheckShape[]=[]):Promise<ExecutorSandboxProbe>{
 const before=await d.workspaceStatus();
 const detail:string[]=[];
 const p:ExecutorSandboxProbe={schema:'GACM_EXECUTOR_SANDBOX_PROBE_V1',sandboxCli:'UNAVAILABLE',nodeInSandbox:'UNAVAILABLE',
  pipedChildProcess:'UNKNOWN',detachedChildProcess:'UNKNOWN',network:'UNKNOWN',executables:{},workspaceUnchanged:false,detail,
  usageCapacity:'NOT_MEASURED',providerAvailability:'NOT_MEASURED'};
 const main=await d.runInSandbox([d.nodeExecutable,'-e',SANDBOX_PROBE_SCRIPT]);
 const line=(main.stdout+'\n'+main.stderr).split(/\r?\n/).find(l=>l.startsWith(MARK));
 if(main.termination||(!line&&/usage:|unrecognized|unexpected argument|required arguments/i.test(main.stderr)))
  detail.push('sandbox command failed: '+(main.termination??('exit '+main.code))+' '+main.stderr.trim().slice(0,200));
 else p.sandboxCli='AVAILABLE';
 if(line){
  let o:{piped?:unknown;ignored?:unknown;network?:unknown}={};try{o=JSON.parse(line.slice(MARK.length));}catch{detail.push('probe output unparseable');}
  p.nodeInSandbox='AVAILABLE';p.pipedChildProcess=capability(o.piped);p.detachedChildProcess=capability(o.ignored);
  p.networkSandboxResult=String(o.network);p.networkHostControl='NOT_RUN';
  if(isSandboxNetworkDenial(o.network)&&d.hostNetworkControl)p.networkHostControl=await d.hostNetworkControl().catch(()=>'ERROR:HOST_CONTROL_FAILED');
  p.network=classifyNetworkIsolation(o.network,p.networkHostControl);
  detail.push('piped='+String(o.piped)+' ignored='+String(o.ignored)+' network='+String(o.network)+' hostControl='+p.networkHostControl);
 }else if(p.sandboxCli==='AVAILABLE')detail.push('node did not run in sandbox: exit '+main.code+' '+(main.stderr||main.stdout).trim().slice(0,200));
 for(const exe of [...required].sort()){
  if(exe==='node'){p.executables.node=p.nodeInSandbox;continue;}
  const cmd=exe==='npm'?(d.npmCli?[d.nodeExecutable,d.npmCli,'--version']:['npm','--version']):['python','--version'];
  const r=await d.runInSandbox(cmd);
  p.executables[exe]=!r.termination&&r.code===0?'AVAILABLE':'UNAVAILABLE';
  if(p.executables[exe]==='UNAVAILABLE')detail.push(exe+' in sandbox: exit '+r.code+' '+(r.termination??'')+' '+r.stderr.trim().slice(0,160));
 }
 if(p.nodeInSandbox==='AVAILABLE'){
  try{p.inputReads=await probeCheckInputs(checks,d.runInSandbox);}
  catch(error){const reason=error instanceof Error?error.message:'';
   p.inputFailure=/^(?:EXTERNAL_INPUT|INVALID_EXTERNAL_INPUT|CHECK_INPUT_PROBE)/.test(reason)?reason:'CHECK_INPUT_PROBE_INCONCLUSIVE';}
 }
 p.workspaceUnchanged=(await d.workspaceStatus())===before;
 return p;
}

/** Known default forms that require piped child processes, with the tested fallback. */
export function pipeDependentForm(c:CheckShape):{form:string;fallback?:string}|null{
 const a=c.args.join(' ');
 if(c.executable==='node'&&/(?:^|\s)--test(?:\s|$)/.test(a)&&!/--test-isolation=none/.test(a))
  return {form:(/\btsx\b/.test(a)?'tsx':'node')+' --test (default process isolation)',fallback:'add --test-isolation=none'};
 return null;
}

/**
 * Pure admission decision over a probe. HOLD only on unambiguous blockers that a
 * model dispatch cannot overcome. A denied piped spawn is a recorded CONSTRAINT,
 * not a HOLD: builders can and historically did run Node tests with
 * `--test-isolation=none`, and blocking would add false HOLDs.
 */
export function evaluateExecutorSandboxReadiness(p:SandboxPlanShape,probe:ExecutorSandboxProbe|null,checks:CheckShape[]):ExecutorSandboxReadiness{
 const base={schema:'GACM_EXECUTOR_SANDBOX_READINESS_V1' as const,constraints:[] as string[],affectedChecks:[] as ExecutorSandboxReadiness['affectedChecks']};
 if(executorSandboxMode(p)==='read-only')return {...base,status:'NOT_APPLICABLE',reason:'READ_ONLY_PILOT'};
 if(!probe)return {...base,status:'HOLD',reason:'EXECUTOR_SANDBOX_NOT_QUALIFIED'};
 const hold=(reason:string)=>({...base,status:'HOLD' as const,reason,probe});
 if(!probe.workspaceUnchanged)return hold('EXECUTOR_SANDBOX_PROBE_MUTATED_WORKSPACE');
 if(probe.sandboxCli!=='AVAILABLE')return hold('EXECUTOR_SANDBOX_CLI_UNAVAILABLE');
 if(probe.nodeInSandbox!=='AVAILABLE')return hold('EXECUTOR_SANDBOX_UNAVAILABLE');
 if(probe.inputFailure)return hold(probe.inputFailure);
 const independent=new Set((probe.inputReads??[]).filter(x=>x.denied>0).map(x=>x.checkId));
 const needed=new Set(checks.filter(c=>!independent.has(c.id)).map(c=>c.executable));
 for(const exe of [...needed].sort())if(probe.executables[exe]!=='AVAILABLE')return hold('EXECUTOR_SANDBOX_EXECUTABLE_UNAVAILABLE:'+exe);
 // Configured network_access=false must actually hold inside the sandbox.
 if(probe.network==='ALLOWED')return hold('EXECUTOR_SANDBOX_NETWORK_NOT_ISOLATED');
 const constraints:string[]=[],affected:ExecutorSandboxReadiness['affectedChecks']=[];
 for(const id of independent)constraints.push('CHECK_INDEPENDENT_ONLY:'+id);
 if(probe.pipedChildProcess==='DENIED'){
  constraints.push('PIPED_CHILD_PROCESS_DENIED');
  for(const c of checks){if(independent.has(c.id))continue;const f=pipeDependentForm(c);if(f)affected.push({checkId:c.id,...f});}
 }else if(probe.pipedChildProcess==='UNKNOWN')constraints.push('PIPED_CHILD_PROCESS_UNKNOWN');
 if(probe.network==='UNKNOWN')constraints.push('NETWORK_ISOLATION_UNKNOWN');
 constraints.push('USAGE_CAPACITY_NOT_MEASURED','PROVIDER_AVAILABILITY_NOT_MEASURED');
 return {...base,status:'READY',constraints,affectedChecks:affected,probe};
}
