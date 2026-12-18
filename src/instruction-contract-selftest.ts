/** Charter B regression tests: executor instruction quality. No model calls. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCodexPrompt,appendPriorStateBeforeFormat} from './batch-live.js';
import {assertExecutableInstructions,completionContract,trancheWritable,forbiddenCovers,sandboxLine,BLOCKER_PHRASES,RESULT_FORMAT_INSTRUCTION} from './instruction-contract.js';
import {parseExecutorVerdict} from './operational-readiness.js';
import {classifyExecutorOutcome} from './executor-failure.js';

const OBJ='Implement the bounded correction to the report renderer so empty priorities render an explicit state.';
const plan:any={batchId:'b-contract',model:'gpt-5.6-luna',reasoningEffort:'medium',originalObjective:'Reliable report output',requiredCriteria:['T1','unit']};
const writable:any={id:'T1',objective:OBJ,allowedPaths:['src/**'],forbiddenPaths:['.env']};
const closure:any={id:'T2',objective:OBJ,allowedPaths:['docs/T2_CHECKLIST.md'],forbiddenPaths:['**']};
const checks=[{id:'unit',executable:'node',args:['--test','src/report.test.js']},{id:'types',executable:'npm',args:['run','typecheck']}];

test('prompt carries the completion contract, the independent checks and the exact result format',()=>{
 const p=buildCodexPrompt(plan,writable,1,undefined,undefined,undefined,checks);
 assert.match(p,/COMPLETION CONTRACT/);
 assert.match(p,/Original objective: Reliable report output/);assert.match(p,/Frozen acceptance criteria: T1, unit/);
 assert.match(p,/- unit: node --test src\/report\.test\.js/);assert.match(p,/- types: npm run typecheck/);
 assert.match(p,/Implement, do not stop at diagnosis/);
 assert.match(p,/Builder tests are required before returning/);
 assert.match(p,/never return HOLD only because it has not run yet/);           // SF-6
 assert.match(p,/Never write outside the workspace \(for example to Downloads\)/); // SF-5
 assert.match(p,/no unrelated refactors/);
 assert.ok(p.endsWith(RESULT_FORMAT_INSTRUCTION));                               // SF-7
 assert.match(p,/no numbering, bold, bullets/);
 for(const b of BLOCKER_PHRASES)assert.ok(p.includes(b));
});

test('read-only tranches (nothing writable) get a read-only contract, not "implement and test"',()=>{
 assert.equal(trancheWritable({},closure),false);assert.equal(trancheWritable({},writable),true);
 assert.equal(trancheWritable({businessDispatch:'BUSINESS_MCP_V1'},writable),false);
 const p=completionContract({},closure,checks).join('\n');
 assert.match(p,/Read-only tranche: no path is writable/);assert.doesNotMatch(p,/Implement, do not stop|Builder tests are required/);
});

test('an executor following the prescribed format is parsed as intended (instruction and parser agree)',()=>{
 assert.equal(parseExecutorVerdict('RESULT: READY_FOR_INDEPENDENT_VERIFICATION\nBLOCKER: None\nNEXT ACTION: Independent verification.'),'READY_FOR_INDEPENDENT_VERIFICATION');
 assert.equal(parseExecutorVerdict('1. RESULT: READY_FOR_INDEPENDENT_VERIFICATION'),'UNKNOWN','the forbidden numbered layout is why the rule exists');
 assert.equal(parseExecutorVerdict('**RESULT: PASS**'),'UNKNOWN');
});

test('each prescribed BLOCKER phrase is classified to its intended cause (instruction and classifier agree)',()=>{
 const expect:Record<string,[string,string]>={
  'outside the allowed paths: services/worker/src/x.js':['INVALID_EXECUTION_INSTRUCTIONS','SIGNED_SCOPE_EXCLUDES_REQUIRED_CHANGE'],
  'identity mismatch: expected C:\\g\\pp\\w-1 at abc, actual C:\\g\\p001 at def':['SECURITY_OR_AUTHORITY','CONTEXT_IDENTITY_MISMATCH'],
  'dependency or input missing: fixtures/archive.zip':['ENVIRONMENT_OR_DEPENDENCY','MISSING_DEPENDENCY_OR_INPUT'],
  'security or authority boundary: would publish to production':['SECURITY_OR_AUTHORITY','AUTHORITY_BOUNDARY_STATED'],
 };
 for(const [blocker,[cls,detail]] of Object.entries(expect)){
  const c=classifyExecutorOutcome({exitCode:0,stdout:'',stderr:'',finalText:'RESULT: HOLD\nBLOCKER: '+blocker+'\nNEXT ACTION: owner'});
  assert.equal(c.failureClass,cls,blocker);assert.equal(c.detail,detail,blocker);
 }
});

test('incomplete instructions are rejected before any model invocation',()=>{
 assert.doesNotThrow(()=>assertExecutableInstructions({},writable,checks));
 assert.doesNotThrow(()=>assertExecutableInstructions({},closure,checks),'read-only closures remain valid');
 assert.throws(()=>assertExecutableInstructions({},{...writable,objective:'  '},checks),/INSTRUCTION_OBJECTIVE_MISSING:T1/);
 assert.throws(()=>assertExecutableInstructions({},{...writable,objective:undefined},checks),/INSTRUCTION_OBJECTIVE_MISSING:T1/);
 assert.throws(()=>assertExecutableInstructions({},{...writable,allowedPaths:[]},checks),/INSTRUCTION_NO_ALLOWED_PATHS:T1/);
 assert.throws(()=>assertExecutableInstructions({},writable,[]),/INSTRUCTION_NO_INDEPENDENT_CHECKS:T1/);
});

test('repair and recovery prompts keep their mode text and still end with the result format',()=>{
 const r=buildCodexPrompt(plan,writable,2,'check unit: expected exit 0; actual exit 1',undefined,undefined,checks);
 assert.match(r,/Repair mode/);assert.ok(r.endsWith(RESULT_FORMAT_INSTRUCTION));
 const v=buildCodexPrompt(plan,writable,2,'x','EXECUTOR_RECOVERY',undefined,checks);
 assert.match(v,/Executor recovery mode/);assert.ok(v.endsWith(RESULT_FORMAT_INSTRUCTION));
});

test('a glob scope fully covered by forbidden paths is read-only (audit B Obs 1)',()=>{
 const T=(allowedPaths:string[],forbiddenPaths:string[]):any=>({id:'T',objective:OBJ,allowedPaths,forbiddenPaths});
 assert.equal(trancheWritable({},T(['src/**'],['src/**'])),false,'identical forbidden glob');
 assert.equal(trancheWritable({},T(['src/lib/*.ts'],['src/**'])),false,'covered by forbidden prefix/**');
 assert.equal(trancheWritable({},T(['src/**','docs/**'],['src/**','docs/**'])),false,'every allowed glob covered');
 assert.equal(trancheWritable({},T(['src/**'],['**'])),false);
 assert.equal(trancheWritable({},T(['src/**','docs/**'],['src/**'])),true,'docs/** stays writable');
 assert.equal(trancheWritable({},T(['src/**'],['src/secret/**','.env'])),true,'partial forbidden overlap stays writable');
 assert.equal(trancheWritable({},T(['src/**'],['srcx/**'])),true,'prefix must match a whole segment');
 assert.equal(forbiddenCovers('src/*/**','src/a/**'),false,'globbed forbidden prefixes are not over-claimed');
 const p=completionContract({},T(['src/**'],['src/**']),checks).join('\n');
 assert.match(p,/Read-only tranche/);assert.doesNotMatch(p,/Implement, do not stop/);
});

test('the prompt states only what the sandbox probe measured (audit B Obs 2)',()=>{
 const none=completionContract({},writable,checks).join('\n');
 assert.doesNotMatch(none,/child processes work|node --test work/i,'no unconditional claim without a probe');
 assert.match(none,/was not confirmed before dispatch/);
 const ok=completionContract({},writable,checks,{pipedChildProcess:'ALLOWED'}).join('\n');
 assert.match(ok,/probed before dispatch\): piped child processes work here/);
 const denied=completionContract({},writable,checks,{pipedChildProcess:'DENIED',affectedChecks:[{checkId:'unit',form:'node --test (default process isolation)',fallback:'add --test-isolation=none'}]}).join('\n');
 assert.match(denied,/piped child processes are DENIED here/);assert.match(denied,/--test-isolation=none/);assert.match(denied,/affected checks: unit/);
 assert.doesNotMatch(denied,/child processes work here/);
 assert.match(sandboxLine({pipedChildProcess:'UNKNOWN'}),/was not confirmed/);
 const viaPrompt=buildCodexPrompt(plan,writable,1,undefined,undefined,undefined,checks,{pipedChildProcess:'DENIED'});
 assert.match(viaPrompt,/DENIED here/);assert.ok(viaPrompt.endsWith(RESULT_FORMAT_INSTRUCTION));
 assert.doesNotMatch(completionContract({},closure,checks,{pipedChildProcess:'DENIED'}).join('\n'),/DENIED/,'read-only tranches get no test instructions');
});

test('all executor prompt modes keep result format last with and without prior state',()=>{
 const variants=[buildCodexPrompt(plan,writable,1,undefined,undefined,undefined,checks),buildCodexPrompt(plan,writable,2,'failed',undefined,undefined,checks),buildCodexPrompt(plan,writable,2,'failed','EXECUTOR_RECOVERY',undefined,checks),buildCodexPrompt(plan,closure,1,undefined,undefined,undefined,checks)];
 for(const v of variants)for(const h of [undefined,'previous failure']){const p=appendPriorStateBeforeFormat(v,h);assert.ok(p.endsWith(RESULT_FORMAT_INSTRUCTION));if(h)assert.ok(p.indexOf(h)<p.lastIndexOf(RESULT_FORMAT_INSTRUCTION));}
 assert.throws(()=>appendPriorStateBeforeFormat('invalid','note'),/RESULT_FORMAT_INSTRUCTION_NOT_LAST/);
});

test('protected check guidance survives build, repair and recovery without exposing a command or hiding local checks',()=>{
 const all=[...checks,{id:'C3.1',executable:'node',args:['--input-type=module','-e','private-oracle.js']}];
 for(const mode of ['INITIAL_BUILD','INDEPENDENT_CHECK_REPAIR','EXECUTOR_RECOVERY'] as const){
  const p=buildCodexPrompt(plan,writable,1,undefined,mode,undefined,all,{pipedChildProcess:'ALLOWED',constraints:['CHECK_INDEPENDENT_ONLY:C3.1']});
  assert.match(p,/CHECK_INDEPENDENT_ONLY:C3\.1 runs only after you return/);
  assert.match(p,/closest local equivalent/);assert.match(p,/do not try to read or copy them or hold/i);
  assert.match(p,/- unit: node --test/);assert.doesNotMatch(p,/--input-type=module/);
  assert.ok(p.endsWith(RESULT_FORMAT_INSTRUCTION));
 }
});
