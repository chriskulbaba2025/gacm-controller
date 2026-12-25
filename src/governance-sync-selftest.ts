import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compatibleGovernanceOnly,checkSnapshot} from './governance-sync.js';
test('compatible shared policy publication vs executable or unrelated edits',()=>{
 assert.ok(compatibleGovernanceOnly(['CHARTER.md','tranches/MA-12.json']));
 for(const paths of [[],['CHARTER.md','src/gacm/learning.py'],['tranches/MA-12.json','policy/risk_paths.json'],['README.md'],['../../CHARTER.md']])
  assert.equal(compatibleGovernanceOnly(paths),false);
});
test('snapshot pins exact old and new bytes for all apps, denies altered content or scope',()=>{
 const commit='a'.repeat(40),blob='b'.repeat(40);
 const names=['CURRENT_STATE.md','docs/GACM_MVP_AUTHORITY_MANIFEST_V1.md','docs/GACM_CROSS_PROJECT_CURRENTNESS_RECONCILIATION_2026-10-31.md','docs/GACM_EXECUTABLE_LAUNCH_ADMISSION_V1.md','CHARTER.md','README.md'];
 const head='Repository: chriskulbaba2025/gacm-trial\nCommit: '+commit+'\n';
 const snap=head+names.map(n=>'## '+n+'\nGit blob: '+blob+'\nSource: https://github.com/chriskulbaba2025/gacm-trial/blob/'+commit+'/'+n+'\n\n'+n+'\n').join('\n---\n\n');
 const read=(n:string)=>({blob,body:n+'\n'});
 checkSnapshot(snap,commit,read);
 assert.throws(()=>checkSnapshot(snap.replace('README.md\n','OTHER.md\n'),commit,read));
 assert.throws(()=>checkSnapshot(snap.replace('\n\nCHARTER.md\n','\n\nmodified\n'),commit,read));
 assert.throws(()=>checkSnapshot(snap,'c'.repeat(40),read));
});
