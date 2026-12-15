import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateReliabilityEvidenceReuse,type ReliabilityEvidenceReuseInput} from './batch-proof.js';
const base:ReliabilityEvidenceReuseInput={receiptValid:true,authorityCurrent:true,dependencyClosureKnown:true,affectedByChangedDependency:false,
 priorContract:{digest:'contract'},currentContract:{digest:'contract'},priorVerifier:{digest:'verifier'},currentVerifier:{digest:'verifier'},
 priorEnvironment:{node:'v6',platform:'win32'},currentEnvironment:{platform:'win32',node:'v6'},priorInputs:{'src/z.ts':'z','src/a.ts':'a'},currentInputs:{'src/a.ts':'a','src/z.ts':'z'}};
test('reuses only a fully identical validated evidence closure',()=>assert.equal(evaluateReliabilityEvidenceReuse(base),'REUSE'));
for(const [name,change] of [['invalid receipt',{receiptValid:false}],['stale authority',{authorityCurrent:false}],['unknown closure',{dependencyClosureKnown:false}],['affected dependency',{affectedByChangedDependency:true}],['contract drift',{currentContract:{digest:'new'}}],['verifier drift',{currentVerifier:{digest:'new'}}],['environment drift',{currentEnvironment:{node:'new',platform:'win32'}}],['input drift',{currentInputs:{'src/a.ts':'changed','src/z.ts':'z'}}]] as const)
 test(`revalidates on ${name}`,()=>assert.equal(evaluateReliabilityEvidenceReuse({...base,...change}),'REVERIFY'));
test('path-to-digest equality is complete and order independent',()=>{assert.equal(evaluateReliabilityEvidenceReuse({...base,currentInputs:{'src/a.ts':'a'}}),'REVERIFY');assert.equal(evaluateReliabilityEvidenceReuse({...base,priorInputs:{'src/a.ts':'a','src/z.ts':'z','src/new.ts':'n'}}),'REVERIFY');});
