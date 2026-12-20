import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const root=process.cwd();
const powershell=await readFile(path.join(root,'scripts','authorize-and-run-signed-project.ps1'),'utf8');
const runner=await readFile(path.join(root,'scripts','run-signed-project.ps1'),'utf8');
const signer=await readFile(path.join(root,'scripts','owner-sign-batch.mjs'),'utf8');

assert.match(powershell,/owner-sign-batch\.mjs/);
assert.match(powershell,/run-signed-project\.ps1/);
assert.match(powershell,/--expiry-buffer-seconds/);
assert.match(powershell,/1800/);
assert.match(powershell,/RehearseOnly/);
assert.match(powershell,/\[string\]\$ApprovalExpiresAtUtc/);
assert.match(powershell,/--expires-at/);
assert.match(signer,/PREPARE_NEW_UNTIL_OUTCOME_PLAN_BEFORE_SIGNING/);
assert.ok(signer.indexOf('PREPARE_NEW_UNTIL_OUTCOME_PLAN_BEFORE_SIGNING')<signer.indexOf('await beginOwnerLaunchChecklist('));
assert.match(powershell,/OWNER_LAUNCH_REHEARSAL_PASS_NO_SIGNATURE_NO_ATTEMPT_PLAN_UNCHANGED/);
assert.doesNotMatch(powershell,/(?:^|\n)\s*&?\s*node\s+(?:-e|--eval)\b/i);
assert.doesNotMatch(runner,/node\s+(?:-e|--eval)\b/i);
assert.match(signer,/OWNER_REHEARSAL_CANCEL_REQUIRED/);
assert.match(signer,/OWNER_SIGN_REHEARSAL_COMPLETE_NO_SIGNATURE_NO_DISPATCH/);
assert.match(signer,/createOwnerApprovalExpiry/);

if(process.platform==='win32'){
 const windowsPowerShell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const scriptPath=path.join(root,'scripts','authorize-and-run-signed-project.ps1').replaceAll("'","''");
 const parseCommand="$tokens=$null;$errors=$null;[System.Management.Automation.Language.Parser]::ParseFile('"+
   scriptPath+"',[ref]$tokens,[ref]$errors)|Out-Null;if($errors.Count){$errors|ForEach-Object{$_.Message};exit 1};exit 0";
 const parsed=spawnSync(windowsPowerShell,['-NoProfile','-NonInteractive','-Command',parseCommand],
   {encoding:'utf8',timeout:15000});
 assert.ok(!parsed.error,String(parsed.error));
 assert.equal(parsed.status,0,(parsed.stdout??'')+'\n'+(parsed.stderr??''));
}

console.log(JSON.stringify({pass:true,windowsPowerShellParsed:process.platform==='win32',
  inlineJavaScript:false,rehearsalMode:true,bufferSeconds:1800}));
