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
