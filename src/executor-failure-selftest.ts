/** Charter D regression tests. Fixture lines are copied (redacted) from preserved
 * historical executor logs under Authority/proof; see evidence/historical-executor-holds.txt. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {classifyExecutorOutcome,executorFailureReason,parseExecutorBlockedReason,redactSecrets,EXECUTOR_FAILURE_CLASSES} from './executor-failure.js';
import {parseExecutorVerdict,executorBlocked} from './operational-readiness.js';

const NOISE='2026-12-16T20:53:23.663115Z ERROR rmcp::transport::worker: worker quit with fatal: Transport channel closed, when AuthRequired(AuthRequiredError { www_authenticate_header: "Bearer error=\\"invalid_token\\", error_description=\\"Invalid access token\\""';
const ev=(o:Partial<Parameters<typeof classifyExecutorOutcome>[0]>)=>({exitCode:0,stdout:'',stderr:'',finalText:'',...o});

test('PRYSM B-Terra: usage exhaustion is classified from the provider line, not the exit code',()=>{
 const c=classifyExecutorOutcome(ev({exitCode:1,stderr:NOISE+'\nERROR: You\u2019ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 7:49 PM.\n'}));
 assert.equal(c.failureClass,'USAGE_EXHAUSTED');assert.equal(c.source,'RUNTIME_SIGNAL');
 assert.equal(c.retryAfter,'7:49 PM');
 assert.match(c.observations.join(),/MCP_TRANSPORT_AUTH_NOISE x1/);
 assert.equal(executorFailureReason(c),'USAGE_EXHAUSTED:ACCOUNT_USAGE_LIMIT');
});

test('recurring MCP token noise alone never decides a class (negative control)',()=>{
 for(const code of [0,1,2,137]){
  const c=classifyExecutorOutcome(ev({exitCode:code,stderr:NOISE+'\n'+NOISE,finalText:code===0?'':''}));
  assert.equal(c.failureClass,'UNKNOWN',String(code));
  assert.notEqual(c.failureClass,'MCP_AUTHORIZATION_FAILURE');
 }
});

test('exit code alone is never a category',()=>{
 for(const code of [1,2,3,126,127,137,255]){
  const c=classifyExecutorOutcome(ev({exitCode:code,finalText:'RESULT: READY_FOR_INDEPENDENT_VERIFICATION'}));
  assert.equal(c.failureClass,'UNKNOWN');assert.equal(c.detail,'NONZERO_EXIT_WITHOUT_SIGNAL');assert.equal(c.exitCode,code);
 }
});

test('provider/auth text inside tool output or diffs is not a runtime signal',()=>{
 const c=classifyExecutorOutcome(ev({exitCode:1,stdout:'+ // returns 401 Unauthorized when token expired\n+ if(rate limit reached) retry();\n  stream disconnected handling\n'}));
 assert.equal(c.failureClass,'UNKNOWN');
});

test('runtime fatal classes: auth, rate limit, transport',()=>{
 assert.equal(classifyExecutorOutcome(ev({exitCode:1,stderr:'ERROR: 401 Unauthorized: refresh token was revoked'})).failureClass,'AUTHENTICATION_FAILURE');
 assert.equal(classifyExecutorOutcome(ev({exitCode:1,stderr:'ERROR: 429 Too Many Requests'})).detail,'PROVIDER_RATE_LIMITED');
 assert.equal(classifyExecutorOutcome(ev({exitCode:1,stderr:'ERROR: stream disconnected before completion'})).failureClass,'PROVIDER_UNAVAILABLE');
});

test('process termination evidence',()=>{
 assert.equal(classifyExecutorOutcome(ev({exitCode:-1,termination:'TIMEOUT'})).failureClass,'EXECUTION_TIMEOUT');
 assert.equal(classifyExecutorOutcome(ev({exitCode:-1,termination:'SIGNAL'})).failureClass,'PROCESS_INTERRUPTED');
 assert.equal(classifyExecutorOutcome(ev({exitCode:-1,termination:'SPAWN_ERROR'})).detail,'EXECUTOR_CLI_NOT_STARTED');
});

const hold=(blocker:string,extra='')=>ev({exitCode:0,stderr:NOISE,finalText:`RESULT: HOLD\nBLOCKER: ${blocker}\nNEXT ACTION: x\n${extra}`});
test('historical exit-0 self-reported HOLDs are separated by evidenced cause',()=>{
 const cases:Array<[string,string,string]>=[
  ['Native verification could not start; process spawn failed with EPERM.','ENVIRONMENT_OR_DEPENDENCY','EXECUTOR_SANDBOX_SPAWN_DENIED'],
  ['Required build and whole-app/closure gates are blocked by sandbox `spawn EPERM`.','ENVIRONMENT_OR_DEPENDENCY','EXECUTOR_SANDBOX_SPAWN_DENIED'],
  ['The required fix is in `services/worker/src/narrative-v2/writer-business-context.js`, outside the signed allowed paths. No authorized edit was made.','INVALID_EXECUTION_INSTRUCTIONS','SIGNED_SCOPE_EXCLUDES_REQUIRED_CHANGE'],
  ['Registered controller resolves PRYSM to C:\\g\\p001 at aeb5a82, not the frozen isolated workspace and HEAD f85e84a.','SECURITY_OR_AUTHORITY','CONTEXT_IDENTITY_MISMATCH'],
  ['Candidate identity is unresolved. Native PRYSM resolver reports a different path.','SECURITY_OR_AUTHORITY','CONTEXT_IDENTITY_MISMATCH'],
  ['Independent verifier omitted GENSEN_OFFLINE_TEST_PROOF_ROOT and required validator fixtures are unavailable.','VERIFICATION_INFRASTRUCTURE','VERIFIER_INPUT_OR_RUNNER_UNAVAILABLE'],
  ['Required immutable source ZIP/archive and audit-linked corpus are unavailable in this workspace.','ENVIRONMENT_OR_DEPENDENCY','MISSING_DEPENDENCY_OR_INPUT'],
  ['Typecheck could not start: missing `node_modules/@types/node` (`TS2688`).','ENVIRONMENT_OR_DEPENDENCY','MISSING_DEPENDENCY_OR_INPUT'],
  ['npm run typecheck fails on pre-existing repository errors outside the two-file scope.','APPLICATION_DEFECT','PRE_EXISTING_BASELINE_DEFECT'],
  ['Out-of-scope `.pnpm-store` artifact cannot be removed under current policy; `node --test` is blocked by `spawn EPERM`.','INVALID_EXECUTION_INSTRUCTIONS','SIGNED_SCOPE_EXCLUDES_REQUIRED_CHANGE'],
  ['Independent verifier was not run; full commercial qualification remains unproven.','INVALID_EXECUTION_INSTRUCTIONS','EXECUTOR_HELD_FOR_INDEPENDENT_VERIFICATION'],
 ];
 for(const [b,cls,detail] of cases){
  const c=classifyExecutorOutcome(hold(b));
  assert.equal(c.failureClass,cls,b);assert.equal(c.detail,detail,b);assert.equal(c.source,'EXECUTOR_STATEMENT');
 }
});

test('canonical layout with blank lines after BLOCKER: is read; first-stated cause wins, others are secondary',()=>{
 // Real layout from BATCH-prysm-north-star-20261210 (NS-01-2) and PFA-LOCAL-02-2.
 const ns=classifyExecutorOutcome(ev({stderr:NOISE,finalText:'RESULT:\n\nHOLD - consolidated duplicate tests.\n\nBLOCKER:\n\nSandbox child-process restriction (`spawn EPERM`). Downloads proof handoff was unavailable because that path is outside the writable boundary.\n\nNEXT ACTION:\n\nRun the verifier.'}));
 assert.equal(ns.failureClass,'ENVIRONMENT_OR_DEPENDENCY');assert.equal(ns.detail,'EXECUTOR_SANDBOX_SPAWN_DENIED');
 assert.deepEqual(ns.secondary,['INVALID_EXECUTION_INSTRUCTIONS:PROOF_DESTINATION_OUTSIDE_SANDBOX']);
 const pfa=classifyExecutorOutcome(ev({finalText:'RESULT:\n\nHOLD - no repair justified.\n\nBLOCKER:\n\nExisting-focused tests remain unavailable due incorrect local fixture paths (ENOENT).\n\nNEXT ACTION:\n\nx'}));
 assert.equal(pfa.detail,'MISSING_DEPENDENCY_OR_INPUT');
 const sf=classifyExecutorOutcome(hold('Out-of-scope `.pnpm-store` artifact cannot be removed under current policy; `node --test` is blocked by `spawn EPERM`.'));
 assert.deepEqual(sf.secondary,['ENVIRONMENT_OR_DEPENDENCY:EXECUTOR_SANDBOX_SPAWN_DENIED']);
});

test('refused MCP call corroborates an otherwise unmatched HOLD; it never overrides a matched statement',()=>{
 const refused='mcp: prysm_gacm/batch_status (failed)\nMCP tool call requires approval, but approval policy is never';
 const unmatched=classifyExecutorOutcome({...hold('Something novel happened.'),stdout:refused});
 assert.equal(unmatched.failureClass,'MCP_AUTHORIZATION_FAILURE');assert.equal(unmatched.source,'RUNTIME_SIGNAL');
 const matched=classifyExecutorOutcome({...hold('Process spawn failed with EPERM.'),stdout:refused});
 assert.equal(matched.failureClass,'ENVIRONMENT_OR_DEPENDENCY');
});

test('executor statement outranks a provider error it recovered from',()=>{
 const c=classifyExecutorOutcome({...hold('Process spawn failed with EPERM.'),stderr:'ERROR: 429 Too Many Requests'});
 assert.equal(c.failureClass,'ENVIRONMENT_OR_DEPENDENCY');
});

test('unmatched executor HOLD stays explicitly UNKNOWN',()=>{
 const c=classifyExecutorOutcome(hold('Exact candidate reasoning needs owner judgement.'));
 assert.equal(c.failureClass,'UNKNOWN');assert.equal(c.detail,'EXECUTOR_REPORTED_HOLD_UNCLASSIFIED');
});

test('unparseable or empty final messages are UNKNOWN, never guessed',()=>{
 assert.equal(classifyExecutorOutcome(ev({finalText:'1. RESULT: READY_FOR_INDEPENDENT_VERIFICATION'})).detail,'EXECUTOR_VERDICT_UNPARSEABLE');
 assert.equal(classifyExecutorOutcome(ev({finalText:'RESULT: IMPLEMENTED / INDEPENDENT VERIFICATION PENDING'})).detail,'EXECUTOR_VERDICT_UNPARSEABLE');
 assert.equal(classifyExecutorOutcome(ev({finalText:'   '})).detail,'NO_FINAL_MESSAGE');
});

test('diagnostic summaries redact secrets; classification records stay bounded',()=>{
 const c=classifyExecutorOutcome(ev({exitCode:1,stderr:'ERROR: 401 Unauthorized api_key=sk-abcdefghijklmnop Bearer eyJhbGciOi.secret.value'}));
 const text=JSON.stringify(c);
 assert.doesNotMatch(text,/sk-abcdefghijklmnop|eyJhbGciOi\.secret/);
 assert.match(text,/\[REDACTED\]/);
 assert.equal(redactSecrets('password: hunter2 token=ghp_1234567890abcdef'),'password: [REDACTED] token=[REDACTED]');
 assert.ok(c.evidence.every(l=>l.length<=300));
});

test('receipt reason round-trips, legacy reasons are reported unclassified',()=>{
 for(const cls of EXECUTOR_FAILURE_CLASSES){
  const r=parseExecutorBlockedReason('EXECUTOR_BLOCKED:'+cls+':DETAIL_X');
  assert.equal(r?.failureClass,cls);
 }
 assert.deepEqual(parseExecutorBlockedReason('EXECUTOR_BLOCKED:EXECUTOR_EXIT_OR_HOLD_1'),{failureClass:'LEGACY_UNCLASSIFIED',detail:'EXECUTOR_EXIT_OR_HOLD_1'});
 assert.equal(parseExecutorBlockedReason('TRANCHE_REPAIR_BOUND_EXHAUSTED'),null);
 assert.equal(parseExecutorBlockedReason('EXECUTOR_BLOCKED:SOMETHING_NEW')?.failureClass,'UNKNOWN');
});

test('verdict parser accepts blank lines after RESULT: and stays fail-closed otherwise',()=>{
 assert.equal(parseExecutorVerdict('RESULT:\n\nPASS \u2014 Read-only inspection completed.'),'PASS');
 assert.equal(parseExecutorVerdict('RESULT:\r\n\r\nHOLD \u2014 no files changed.'),'HOLD');
 assert.equal(parseExecutorVerdict('RESULT:\n\n\nREADY_FOR_INDEPENDENT_VERIFICATION'),'READY_FOR_INDEPENDENT_VERIFICATION');
 assert.equal(executorBlocked(0,'RESULT:\n\nREADY_FOR_INDEPENDENT_VERIFICATION'),false);
 // unchanged negative controls
 assert.equal(parseExecutorVerdict('RESULT:\n\nLocal migration packaging completed within scope.'),'UNKNOWN');
 assert.equal(parseExecutorVerdict('RESULT:\n\nPASS\nRESULT: HOLD'),'UNKNOWN');
 assert.equal(parseExecutorVerdict('Summary says PASS but no field'),'UNKNOWN');
 assert.equal(parseExecutorVerdict('RESULT: PASS \u2014 RESULT: HOLD'),'UNKNOWN');
 assert.equal(executorBlocked(1,'RESULT:\n\nPASS'),true);
});
