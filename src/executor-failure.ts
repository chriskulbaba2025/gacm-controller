/**
 * Evidence-based executor failure classification (Charter systemic correction D).
 *
 * Replaces the generic `EXECUTOR_EXIT_OR_HOLD_<code>` reason. Classification is a
 * LABEL ONLY: it never authorizes execution, recovery, escalation or acceptance,
 * and it never changes whether an outcome is blocked. Executor prose is untrusted
 * data; it is matched against bounded literal patterns and the matched line is
 * retained (redacted) as evidence. An exit code is recorded but is never, on its
 * own, the basis for a category. Anything not positively evidenced is UNKNOWN.
 */
import {parseExecutorVerdict,type ExecutorVerdict} from './operational-readiness.js';

export type ExecutorFailureClass =
 'USAGE_EXHAUSTED'|'PROVIDER_UNAVAILABLE'|'AUTHENTICATION_FAILURE'|'MCP_AUTHORIZATION_FAILURE'|
 'PROCESS_INTERRUPTED'|'EXECUTION_TIMEOUT'|'ENVIRONMENT_OR_DEPENDENCY'|'INVALID_EXECUTION_INSTRUCTIONS'|
 'APPLICATION_DEFECT'|'VERIFICATION_INFRASTRUCTURE'|'SECURITY_OR_AUTHORITY'|'UNKNOWN';

export const EXECUTOR_FAILURE_CLASSES:readonly ExecutorFailureClass[]=[
 'USAGE_EXHAUSTED','PROVIDER_UNAVAILABLE','AUTHENTICATION_FAILURE','MCP_AUTHORIZATION_FAILURE',
 'PROCESS_INTERRUPTED','EXECUTION_TIMEOUT','ENVIRONMENT_OR_DEPENDENCY','INVALID_EXECUTION_INSTRUCTIONS',
 'APPLICATION_DEFECT','VERIFICATION_INFRASTRUCTURE','SECURITY_OR_AUTHORITY','UNKNOWN'];

/** Where the deciding evidence came from. RUNTIME_SIGNAL outranks EXECUTOR_STATEMENT. */
export type EvidenceSource='PROCESS_TERMINATION'|'RUNTIME_SIGNAL'|'EXECUTOR_STATEMENT'|'NONE';

export type ExecutorOutcomeEvidence={
 exitCode:number;
 termination?:'TIMEOUT'|'SIGNAL'|'SPAWN_ERROR';
 stdout:string;
 stderr:string;
 finalText:string;
};

export type ExecutorFailureClassification={
 schema:'GACM_EXECUTOR_FAILURE_CLASSIFICATION_V1';
 failureClass:ExecutorFailureClass;
 detail:string;
 source:EvidenceSource;
 exitCode:number;
 termination:null|'TIMEOUT'|'SIGNAL'|'SPAWN_ERROR';
 verdict:ExecutorVerdict;
 evidence:string[];
 /** Capacity hint copied literally from the provider message, if present. Never parsed into authority. */
 retryAfter?:string;
 /** Recorded signals that did NOT decide the class (e.g. recurring MCP token noise). */
 observations:string[];
 /** Other evidenced causes the executor stated after the first one (`CLASS:DETAIL`). */
 secondary?:string[];
};

/** Bounded secret redaction for diagnostic summaries. Raw logs are preserved separately, unmodified. */
export function redactSecrets(s:string):string{
 return s
  .replace(/\b(bearer\s+)[A-Za-z0-9._~+/=-]+/gi,'$1[REDACTED]')
  .replace(/\b(sk-[A-Za-z0-9_-]{8,}|gh[opsu]_[A-Za-z0-9]{8,}|xox[abprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,})/g,'[REDACTED]')
  .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|authorization)\s*["']?\s*[=:]\s*["']?)[^\s"',;]+/gi,'$1[REDACTED]');
}

const clean=(s:string)=>s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'');
const lines=(s:string)=>clean(s).split(/\r?\n/);
const cap=(s:string)=>redactSecrets(s.trim()).slice(0,300);

/** Provider/CLI fatal lines. Codex prints these as `ERROR: ...` on stderr/stdout. */
const RUNTIME_RULES:Array<{cls:ExecutorFailureClass;detail:string;rx:RegExp}>=[
 {cls:'USAGE_EXHAUSTED',detail:'ACCOUNT_USAGE_LIMIT',rx:/hit your usage limit|usage limit (?:reached|exceeded)|insufficient_quota|exceeded your current quota|purchase more credits/i},
 {cls:'AUTHENTICATION_FAILURE',detail:'EXECUTOR_CLI_AUTHENTICATION',rx:/\b401 Unauthorized\b|not logged in|please (?:re-?)?log ?in|authentication (?:failed|required)|invalid api key|refresh token (?:was )?(?:expired|invalid|revoked)|codex login/i},
 {cls:'PROVIDER_UNAVAILABLE',detail:'PROVIDER_RATE_LIMITED',rx:/\b429\b|too many requests|rate limit(?:ed| reached| exceeded)/i},
 {cls:'PROVIDER_UNAVAILABLE',detail:'PROVIDER_TRANSPORT',rx:/stream disconnected|\b50[234]\b (?:Service Unavailable|Bad Gateway|Gateway Timeout)|\boverloaded\b|server_error|\bECONNRESET\b|\bENOTFOUND\b|\bEAI_AGAIN\b|error sending request|model (?:is )?not (?:found|available|supported)/i},
];
/** Only lines that are CLI-level fatal records are eligible; tool output and diffs are not. */
const fatalLine=(l:string)=>/^\s*(?:ERROR:|error:\s|Error:\s|\[\d{4}-\d\d-\d\dT[^\]]*\]\s+ERROR\b|\d{4}-\d\d-\d\dT\S+\s+ERROR\s+(?!rmcp::))/.test(l);

/** MCP tool calls the executor attempted and that were refused by policy or credentials. */
const MCP_DENIED=/MCP tool call requires approval, but approval policy is never/i;
/** Recurring background MCP transport noise. Observed in every historical log; never decisive alone. */
const MCP_NOISE=/rmcp::transport::worker: worker quit with fatal: .*AuthRequired/i;

/** Executor BLOCKER statements. Literal, bounded, untrusted. Specific cause signals decide
 * before `generic` symptom phrases (e.g. "tests fail", "verification could not start");
 * within a tier the cause stated FIRST wins and array order only breaks ties. */
const STATEMENT_RULES:Array<{cls:ExecutorFailureClass;detail:string;rx:RegExp;generic?:true}>=[
 {cls:'ENVIRONMENT_OR_DEPENDENCY',detail:'EXECUTOR_SANDBOX_SPAWN_DENIED',rx:/\bspawn\b[^.\n]{0,40}\bEPERM\b|\bEPERM\b[^.\n]{0,40}\bspawn\b|child[- ]process(?:es)? (?:are |is )?(?:not permitted|blocked|denied)/i},
 {cls:'MCP_AUTHORIZATION_FAILURE',detail:'MCP_CALL_REFUSED',rx:/MCP tool call requires approval|MCP (?:token|authori[sz]ation) (?:is )?(?:invalid|expired|missing|denied)/i},
 {cls:'SECURITY_OR_AUTHORITY',detail:'AUTHORITY_BOUNDARY_STATED',generic:true,rx:/security or authority boundary/i},
 {cls:'SECURITY_OR_AUTHORITY',detail:'CONTEXT_IDENTITY_MISMATCH',rx:/identity (?:is )?(?:unresolved|mismatch)|different (?:dirty )?checkout|resolves .* not the frozen|not the frozen (?:isolated )?workspace|candidate identity|does not match the (?:frozen|signed|registered)/i},
 {cls:'INVALID_EXECUTION_INSTRUCTIONS',detail:'SIGNED_SCOPE_EXCLUDES_REQUIRED_CHANGE',rx:/outside (?:the |that )?(?:signed |strict )?(?:allowed|authori[sz]ed|signed)[ -]?(?:paths?|scope|allowlist)|forbidden (?:native-test |path|`)|requires? (?:forbidden|separately authori[sz]ed)|owner must authori[sz]e|cannot be removed under current policy|would violate the signed allowlist/i},
 {cls:'INVALID_EXECUTION_INSTRUCTIONS',detail:'EXECUTOR_HELD_FOR_INDEPENDENT_VERIFICATION',rx:/independent verifier (?:was |has )?not (?:been )?run|independent verification (?:is )?(?:pending|not (?:yet )?run)/i},
 {cls:'INVALID_EXECUTION_INSTRUCTIONS',detail:'PROOF_DESTINATION_OUTSIDE_SANDBOX',rx:/outside the writable boundary|proof (?:handoff|creation)[^.]{0,30}unavailable due (?:to )?(?:filesystem |write )?restrictions/i},
 {cls:'VERIFICATION_INFRASTRUCTURE',detail:'VERIFIER_INPUT_OR_RUNNER_UNAVAILABLE',rx:/(?:independent )?verifier (?:omitted|was given no|lacks)|verification (?:runner|infrastructure) (?:is )?unavailable/i},
 {cls:'VERIFICATION_INFRASTRUCTURE',detail:'VERIFIER_COULD_NOT_START',generic:true,rx:/verifier (?:could not|failed to) start|native verification could not start|verifier (?:is )?unavailable/i},
 {cls:'ENVIRONMENT_OR_DEPENDENCY',detail:'MISSING_DEPENDENCY_OR_INPUT',rx:/dependency or input missing/i},
 {cls:'ENVIRONMENT_OR_DEPENDENCY',detail:'MISSING_DEPENDENCY_OR_INPUT',rx:/\bENOENT\b|\bTS2688\b|cannot find module|missing `?node_modules|(?:fixtures?|archive|corpus|dependenc(?:y|ies)|receipt evidence|proof root)\b[^.]{0,80}\b(?:unavailable|missing|not (?:found|present|available))|(?:unavailable|missing)\b[^.]{0,40}\b(?:fixtures?|archive|corpus|dependenc(?:y|ies))/i},
 {cls:'APPLICATION_DEFECT',detail:'PRE_EXISTING_BASELINE_DEFECT',rx:/pre-existing (?:repository )?(?:errors?|failures?|defects?)|baseline (?:typescript|test|typecheck) gate/i},
 {cls:'APPLICATION_DEFECT',detail:'CANDIDATE_TESTS_FAIL',generic:true,rx:/\b(?:tests?|typecheck|regression|assertions?)\b[^.]{0,40}\bfail(?:s|ed|ing)?\b/i},
];

const FIELD=/^\s*\**\s*(?:\d+\.\s*)?(?:BLOCKER|NEXT ACTION|RESULT|TOKEN_EFFICIENCY|GACM_GOVERNANCE|PRODUCTION PATH EQUIVALENCE)\s*\**\s*:/i;
function blockerText(finalText:string):string[]{
 // Prefer the explicit BLOCKER field. Executors commonly write `BLOCKER:` then a blank
 // line then the text, so collect up to 3 following non-empty lines until the next field.
 const ls=lines(finalText),out:string[]=[];
 for(let i=0;i<ls.length;i++){
  if(!/^\s*\**\s*(?:\d+\.\s*)?BLOCKER\s*\**\s*:/i.test(ls[i]))continue;
  if(ls[i].replace(/^[^:]*:/,'').trim())out.push(ls[i]);
  for(let j=i+1,n=0;j<ls.length&&n<3;j++){if(FIELD.test(ls[j]))break;if(ls[j].trim()){out.push(ls[j]);n++;}}
 }
 if(!out.length)for(const l of ls)if(/RESULT\s*:/i.test(l))out.push(l);
 return out;
}
/** Choose the cause the executor states FIRST; record every other evidenced cause as secondary. */
function firstStatedCause(stmt:string[]){
 const text=stmt.join('\n'),hits:Array<{rule:typeof STATEMENT_RULES[number];at:number;line:string}>=[];
 STATEMENT_RULES.forEach(rule=>{const m=rule.rx.exec(text);if(m){
  const start=text.lastIndexOf('\n',m.index)+1,end=text.indexOf('\n',m.index);
  hits.push({rule,at:m.index,line:text.slice(start,end<0?undefined:end)});}});
 hits.sort((a,b)=>Number(!!a.rule.generic)-Number(!!b.rule.generic)||a.at-b.at);
 return hits;
}

export function classifyExecutorOutcome(e:ExecutorOutcomeEvidence):ExecutorFailureClassification{
 const verdict=parseExecutorVerdict(e.finalText);
 const base={schema:'GACM_EXECUTOR_FAILURE_CLASSIFICATION_V1' as const,exitCode:e.exitCode,termination:e.termination??null,verdict};
 const all=[...lines(e.stderr),...lines(e.stdout)];
 const observations:string[]=[];
 const noise=all.filter(l=>MCP_NOISE.test(l));
 if(noise.length)observations.push(`MCP_TRANSPORT_AUTH_NOISE x${noise.length}: `+cap(noise[noise.length-1]));
 const make=(failureClass:ExecutorFailureClass,detail:string,source:EvidenceSource,evidence:string[],retryAfter?:string):ExecutorFailureClassification=>
  ({...base,failureClass,detail,source,evidence:evidence.map(cap).slice(0,6),observations,...(retryAfter?{retryAfter}:{})});

 // 1. Process termination is direct runtime evidence.
 if(e.termination==='TIMEOUT')return make('EXECUTION_TIMEOUT','SESSION_TIMEOUT','PROCESS_TERMINATION',['termination=TIMEOUT']);
 if(e.termination==='SIGNAL')return make('PROCESS_INTERRUPTED','TERMINATED_BY_SIGNAL','PROCESS_TERMINATION',['termination=SIGNAL']);
 if(e.termination==='SPAWN_ERROR')return make('ENVIRONMENT_OR_DEPENDENCY','EXECUTOR_CLI_NOT_STARTED','PROCESS_TERMINATION',['termination=SPAWN_ERROR']);

 // 2. CLI-level fatal records. Only decisive when the executor produced no valid terminal verdict,
 //    so a provider error quoted inside tool output cannot relabel a completed executor statement.
 const executorStated=verdict==='HOLD'||verdict==='BLOCKED'||verdict==='FAIL';
 // A genuine shell/tool diagnostic outranks the required generic BLOCKER prefix.
 const missingTool=all.filter(l=>/The term ['"][^'"]+['"] is not recognized|['"]?[^\s]+['"]? is not recognized as an internal or external command|(?:^|:\s)command not found|CommandNotFoundException/i.test(l));
 if(missingTool.length&&(executorStated||e.exitCode!==0))return make('ENVIRONMENT_OR_DEPENDENCY','EXECUTOR_REQUIRED_TOOL_UNAVAILABLE','RUNTIME_SIGNAL',missingTool.slice(-2));
 if(!executorStated){
  const fatal=all.filter(fatalLine);
  for(const rule of RUNTIME_RULES){
   const hit=fatal.filter(l=>rule.rx.test(l));
   if(hit.length){
    const retry=hit.map(l=>l.match(/try again (?:at|in) ([^.\r\n]{1,40})/i)?.[1]).find(Boolean);
    return make(rule.cls,rule.detail,'RUNTIME_SIGNAL',hit.slice(-2),retry?.trim());
   }
  }
  const denied=all.filter(l=>MCP_DENIED.test(l));
  if(denied.length&&e.exitCode!==0)return make('MCP_AUTHORIZATION_FAILURE','MCP_CALL_REFUSED','RUNTIME_SIGNAL',denied.slice(-2));
 }

 // 3. The executor's own terminal statement (exit 0 self-reported HOLD/BLOCKED/FAIL).
 if(executorStated){
  const stmt=blockerText(e.finalText);
  const hits=firstStatedCause(stmt);
  if(hits.length){
   const [first,...rest]=hits;
   const secondary=[...new Set(rest.map(h=>h.rule.cls+':'+h.rule.detail).filter(x=>x!==first.rule.cls+':'+first.rule.detail))];
   const c=make(first.rule.cls,first.rule.detail,'EXECUTOR_STATEMENT',[first.line]);
   return secondary.length?{...c,secondary}:c;
  }
  // Runtime log corroboration for an otherwise unmatched HOLD: sandbox spawn denial first, then refused MCP calls.
  const spawn=all.filter(l=>STATEMENT_RULES[0].rx.test(l)&&/EPERM/.test(l));
  if(spawn.length)return make('ENVIRONMENT_OR_DEPENDENCY','EXECUTOR_SANDBOX_SPAWN_DENIED','RUNTIME_SIGNAL',spawn.slice(-2));
  const denied=all.filter(l=>MCP_DENIED.test(l));
  if(denied.length)return make('MCP_AUTHORIZATION_FAILURE','MCP_CALL_REFUSED','RUNTIME_SIGNAL',denied.slice(-2));
  return make('UNKNOWN','EXECUTOR_REPORTED_'+verdict+'_UNCLASSIFIED','EXECUTOR_STATEMENT',stmt.length?stmt:['(no BLOCKER field)']);
 }

 // 4. No decisive evidence. Remain explicitly UNKNOWN; never infer from the exit code.
 if(!e.finalText.trim())return make('UNKNOWN','NO_FINAL_MESSAGE','NONE',['exitCode='+e.exitCode,'finalText=empty']);
 if(verdict==='UNKNOWN')return make('UNKNOWN','EXECUTOR_VERDICT_UNPARSEABLE','NONE',blockerText(e.finalText).slice(0,2).concat('exitCode='+e.exitCode));
 if(e.exitCode===0)return make('UNKNOWN','VERDICT_NOT_BLOCKING_UNDER_CURRENT_PARSER','NONE',['exitCode=0','verdict='+verdict]);
 return make('UNKNOWN','NONZERO_EXIT_WITHOUT_SIGNAL','NONE',['exitCode='+e.exitCode,'verdict='+verdict]);
}

/** Stable, charset-safe receipt reason: `<CLASS>:<DETAIL>`. Prefixed `EXECUTOR_BLOCKED:` by the coordinator. */
export function executorFailureReason(c:ExecutorFailureClassification):string{
 return (c.failureClass+':'+c.detail).replace(/[^A-Z0-9_:]/g,'_').slice(0,120);
}

/** Parse a persisted state reason. Legacy `EXECUTOR_EXIT_OR_HOLD_<n>` is reported as LEGACY_UNCLASSIFIED, never guessed. */
export function parseExecutorBlockedReason(reason:string|undefined):{failureClass:ExecutorFailureClass|'LEGACY_UNCLASSIFIED';detail:string}|null{
 if(!reason?.startsWith('EXECUTOR_BLOCKED:'))return null;
 const rest=reason.slice('EXECUTOR_BLOCKED:'.length);
 if(/^EXECUTOR_EXIT_OR_HOLD_-?\d+$/.test(rest))return {failureClass:'LEGACY_UNCLASSIFIED',detail:rest};
 const [cls,...detail]=rest.split(':');
 if((EXECUTOR_FAILURE_CLASSES as readonly string[]).includes(cls))return {failureClass:cls as ExecutorFailureClass,detail:detail.join(':')};
 return {failureClass:'UNKNOWN',detail:rest};
}

/**
 * Governed executor recovery (Charter systemic correction E). ONE rule, used by the
 * native coordinator (every entry point: CLI, PowerShell, scheduler) and by the
 * status-first continuation, so no launcher path can be stricter or looser than the other.
 *
 *  AUTOMATIC    transient causes; bounded native recovery without owner intervention.
 *  CONFIRMATION a human/environment change is needed first; the operator must name the
 *               exact class (`--confirm-recovery <CLASS>`) to assert it was corrected.
 *  REFUSED      a redispatch cannot fix it (scope/instructions, security/authority);
 *               requires a new signed plan or an owner decision.
 *
 * A second block of the same class in the same tranche is never automatic: no identical
 * retry without new diagnostic evidence or a material correction.
 */
export type RecoveryRequirement='AUTOMATIC'|'CONFIRMATION'|'REFUSED';
/** Exact class:detail pairs (as emitted by classifyExecutorOutcome) eligible for automatic recovery. */
const AUTOMATIC_DETAILS:Partial<Record<string,ReadonlySet<string>>>={
 PROCESS_INTERRUPTED:new Set(['TERMINATED_BY_SIGNAL']),
 EXECUTION_TIMEOUT:new Set(['SESSION_TIMEOUT']),
 PROVIDER_UNAVAILABLE:new Set(['PROVIDER_TRANSPORT']),
};
export function executorRecoveryRequirement(cls:ExecutorFailureClass|'LEGACY_UNCLASSIFIED',detail=''):RecoveryRequirement{
 if(cls==='INVALID_EXECUTION_INSTRUCTIONS'||cls==='SECURITY_OR_AUTHORITY')return 'REFUSED';
 // Automatic only for the exact transient details the classifier emits. Any other or
 // forged detail (e.g. PROVIDER_UNAVAILABLE:UNRECOGNIZED) needs confirmation (audit Obs 1).
 if(AUTOMATIC_DETAILS[cls]?.has(detail))return 'AUTOMATIC';
 return 'CONFIRMATION';
}
export type RecoveryDecision={allowed:boolean;requirement:RecoveryRequirement;failureClass:ExecutorFailureClass|'LEGACY_UNCLASSIFIED';
 detail:string;repeated:boolean;code:string};
/** Decide whether a persisted EXECUTOR_BLOCKED hold may be recovered now. Pure. */
export function executorRecoveryDecision(reason:string|undefined,priorBlocks:readonly string[]|undefined,confirmRecovery?:string):RecoveryDecision|null{
 const ex=parseExecutorBlockedReason(reason);
 if(!ex)return null;
 const base=executorRecoveryRequirement(ex.failureClass,ex.detail);
 const repeated=(priorBlocks??[]).filter(c=>c===ex.failureClass).length>=2;
 const requirement:RecoveryRequirement=base==='AUTOMATIC'&&repeated?'CONFIRMATION':base;
 const confirmed=confirmRecovery===ex.failureClass;
 const allowed=requirement==='AUTOMATIC'||(requirement==='CONFIRMATION'&&confirmed);
 const code=requirement==='REFUSED'?'EXECUTOR_RECOVERY_REFUSED:'+ex.failureClass:
  allowed?'EXECUTOR_RECOVERY_ALLOWED:'+ex.failureClass:'EXECUTOR_RECOVERY_CONFIRMATION_REQUIRED:'+ex.failureClass;
 return {allowed,requirement,failureClass:ex.failureClass,detail:ex.detail,repeated,code};
}
