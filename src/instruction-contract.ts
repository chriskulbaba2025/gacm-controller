/**
 * Executor instruction quality (Charter systemic correction B).
 *
 * Every rule below is traceable to a preserved historical hold (see evidence/b/B-REPORT.md):
 *  - executors held "for independent verification" instead of returning READY (SF-6);
 *  - executors tried to write proof outside the workspace (Downloads) and held (SF-5);
 *  - numbered/bold RESULT lines made a READY executor unparseable (SF-7);
 *  - vague BLOCKER text hid which path/input/identity was the problem (D UNKNOWNs);
 *  - executors stopped at diagnosis or skipped builder tests (charter B);
 *  - builders could not spawn test processes in the sandbox (SF-1): the prompt states only
 *    what the pre-dispatch sandbox probe actually measured, never an unconditional claim.
 * Instructions add no authority: scope, approvals and independent verification are unchanged.
 */
import {allowed} from './batch-scope-policy.js';
import type {BatchPlan,FrozenTranche} from './batch-coordinator.js';
import {verifierInputs} from './verifier-integrity.js';

export type CheckRef={id:string;executable:string;args:string[]};
/** What the pre-dispatch sandbox probe measured (Charter C); absent when not measured in this process. */
export type SandboxFacts={constraints?:readonly string[];pipedChildProcess:'ALLOWED'|'DENIED'|'UNKNOWN';affectedChecks?:ReadonlyArray<{checkId:string;form:string;fallback?:string}>};
type PlanView=Pick<BatchPlan,'businessDispatch'|'originalObjective'|'requiredCriteria'>;
const GLOB=/[*?[\]{}]/;

/**
 * Reject incomplete instructions before any model invocation.
 * Deliberately narrow: replayed against every registered plan before adoption (none rejected).
 */
export function assertExecutableInstructions(_p:PlanView,t:FrozenTranche,checks:readonly CheckRef[]):void{
 if(typeof t.objective!=='string'||!t.objective.trim())throw Error('INSTRUCTION_OBJECTIVE_MISSING:'+t.id);
 if(!Array.isArray(t.allowedPaths)||!t.allowedPaths.length)throw Error('INSTRUCTION_NO_ALLOWED_PATHS:'+t.id);
 if(!checks.length)throw Error('INSTRUCTION_NO_INDEPENDENT_CHECKS:'+t.id);
}

/** Literal text of a pattern before its first glob character. */
const literalPrefix=(a:string)=>{const i=a.search(GLOB);return i<0?a:a.slice(0,i);};
/**
 * Sound (never over-claiming) test that forbidden pattern f matches EVERY path the allowed glob a can match,
 * under the scope policy's matcher (batch-scope-policy pathMatch). Recognised cases:
 *  - f is '**';  - f is identical to a;
 *  - f is '<glob-free prefix>/**' and every match of a starts with that prefix.
 * Anything else is treated as not covered (as before), so only proven-forbidden globs become read-only.
 */
export function forbiddenCovers(f:string,a:string):boolean{
 if(f==='**'||f===a)return true;
 if(f.endsWith('/**')){const pre=f.slice(0,-2);return !GLOB.test(pre)&&literalPrefix(a).startsWith(pre);}
 return false;
}

/** True when the tranche can write at least one path (scope policy: allowed AND not forbidden).
 * Tranches whose allowed paths are all covered by forbidden paths (e.g. forbidden '**') are read-only closures. */
export function trancheWritable(p:Pick<BatchPlan,'businessDispatch'>,t:FrozenTranche):boolean{
 if(p.businessDispatch)return false;
 return t.allowedPaths.some(a=>GLOB.test(a)?!t.forbiddenPaths.some(f=>forbiddenCovers(f,a)):allowed(t,a));
}

/** Prescribed BLOCKER phrases. Each is recognised by the executor failure classifier (executor-failure.ts),
 * so a stated cause is labelled precisely instead of UNKNOWN. */
export const BLOCKER_PHRASES=[
 'outside the allowed paths: <exact repository-relative path>  (the required change is outside the allowed paths or inside the forbidden paths)',
 'identity mismatch: expected <authorized workspace/HEAD>, actual <observed>',
 'dependency or input missing: <exact name of the missing input, fixture or dependency>',
 'security or authority boundary: <what would be crossed>',
] as const;

/** One line stating only what the sandbox probe measured. */
export function sandboxLine(s?:SandboxFacts):string{
 if(s?.pipedChildProcess==='ALLOWED')
  return 'Sandbox (probed before dispatch): piped child processes work here, so node --test and test runners can run.';
 if(s?.pipedChildProcess==='DENIED'){
  const aff=(s.affectedChecks??[]).map(c=>c.checkId+' ('+c.form+(c.fallback?'; fallback: '+c.fallback:'')+')');
  return 'Sandbox (probed before dispatch): piped child processes are DENIED here. Run Node tests with --test-isolation=none'+
   (aff.length?'; affected checks: '+aff.join(', '):'')+'. If a required test still cannot start, report the exact command and error; do not claim it passed.';
 }
 return 'Sandbox child-process support was not confirmed before dispatch. If a test command cannot start a process, try the narrowest alternative (for node --test: --test-isolation=none) and report the exact command and error; do not claim it passed.';
}

/** Charter H: files the independent checks execute. Changing one triggers a frozen-verifier control. */
export function verifierInputLine(checks?:readonly CheckRef[]):string[]{
 const files=[...new Set((checks??[]).flatMap(c=>verifierInputs(c)))].sort();
 if(!files.length)return [];
 return ['Independent check inputs: '+files.slice(0,20).join(', ')+(files.length>20?', ...':'')+
  '. Change these only when the objective requires it: if you change one, the controller also runs the original version against your candidate, and acceptance requires that to pass.'];
}

/** Completion contract appended to every executor prompt. */
export function completionContract(p:PlanView,t:FrozenTranche,checks?:readonly CheckRef[],sandbox?:SandboxFacts):string[]{
 const readOnly=!trancheWritable(p,t);
 const independent=(c:CheckRef)=>sandbox?.constraints?.includes('CHECK_INDEPENDENT_ONLY:'+c.id);
 const protectedChecks=checks?.filter(independent)??[];
 const local=checks?.filter(c=>!independent(c))??[];
 const lines=['COMPLETION CONTRACT (controller-defined; adds no authority):'];
 if(p.originalObjective)lines.push('Original objective: '+p.originalObjective);
 if(p.requiredCriteria?.length)lines.push('Frozen acceptance criteria: '+p.requiredCriteria.join(', '));
 if(checks?.length){
  lines.push('Independent checks that will run on your exact candidate after you return (outside Codex):');
  for(const c of protectedChecks)lines.push('- CHECK_INDEPENDENT_ONLY:'+c.id+' runs only after you return. Its protected inputs are inaccessible to the builder. Do not try to read or copy them or hold because you cannot run it.');
  for(const c of local.slice(0,20))lines.push('- '+c.id+': '+c.executable+' '+c.args.join(' '));
  if(local.length>20)lines.push('- ... '+(local.length-20)+' more');
 }
 if(readOnly){
  lines.push('Read-only tranche: no path is writable. Inspect and report only; do not create or modify files. Return READY_FOR_INDEPENDENT_VERIFICATION when the inspection is complete.');
 }else{
  lines.push(
   'Implement, do not stop at diagnosis: when the required change lies within the allowed paths, make it and test it.',
   protectedChecks.length?'Builder tests are required before returning. For each independent-only check, run the closest local equivalent inside the workspace and report the command and result. Run the other applicable local targeted checks. Never report an independent check as passed yourself.':
   'Builder tests are required before returning: run the targeted checks above (or the narrowest equivalent for the behaviour you changed) inside this workspace. Report each command and its result. Run broader regression only when the objective or a failing check requires it.',
   sandboxLine(sandbox),
   ...verifierInputLine(checks),
   'Make only the changes the objective requires: no unrelated refactors, rebuilds, dependency changes or speculative features.',
   'Write files only inside this workspace and only within the allowed paths. Never write outside the workspace (for example to Downloads); the controller captures logs, diffs and proof.');
 }
 lines.push(
  'Return READY_FOR_INDEPENDENT_VERIFICATION when the objective is implemented within the allowed paths and your targeted tests pass. Independent verification always runs outside Codex after you return; never return HOLD only because it has not run yet.',
  'Return HOLD or BLOCKED only for one of these, and start the BLOCKER line with the matching phrase:',
  ...BLOCKER_PHRASES.map(b=>'- '+b),
  'Otherwise continue until the objective is implemented and tested.');
 return lines;
}

/** Exact final-message format (parsed by the controller; layout variants are rejected). */
export const RESULT_FORMAT_INSTRUCTION=
 'FINAL MESSAGE FORMAT: the first line must be exactly "RESULT: <VALUE>" where VALUE is one of READY_FOR_INDEPENDENT_VERIFICATION, PASS, HOLD, BLOCKED or FAIL - no numbering, bold, bullets, quotes or other text on that line, and only one RESULT line. Then a line "BLOCKER: <text or None>" and a line "NEXT ACTION: <text>". Never self-certify acceptance.';
