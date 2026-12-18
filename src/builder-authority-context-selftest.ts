import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {resolveBuilderAuthorityContext,formatBuilderAuthorityContext,builderAuthorityManifest} from './builder-authority-context.js';
import {buildCodexPrompt,cmd,LiveAdapters,type AuthorityHandoff} from './batch-live.js';
import {RESULT_FORMAT_INSTRUCTION} from './instruction-contract.js';
const charter='a'.repeat(40),gcu='b'.repeat(40);
const sha=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
function fixture(endpoint:string){
 if(endpoint.endsWith('/git/ref/heads/main'))return {ref:'refs/heads/main',object:{type:'commit',sha:gcu}};
 const match=endpoint.match(/^repos\/(.+)\/contents\/(.+)\?ref=([a-f0-9]{40})$/);
 assert.ok(match,endpoint);
 const [,repo,path,ref]=match;
 assert.equal(ref,repo.endsWith('/gacm-trial')?charter:gcu);
 const data=Buffer.from('Exact authoritative body for '+path+'\n'+'x'.repeat(3900));
 return {type:'file',path,size:data.length,encoding:'base64',content:data.toString('base64'),
  sha:createHash('sha1').update(Buffer.concat([Buffer.from('blob '+data.length+'\0'),data])).digest('hex')};
}
const api=async(e:string)=>fixture(e);
const authority:AuthorityHandoff={sourcePath:'C:\\ProgramData\\protected\\CANONICAL-AUTHORITY.md',repository:'chriskulbaba2025/gacm-trial',
 commit:charter,source:'GitHub connector, pinned commit',digest:'c'.repeat(64),excerpt:'snapshot'};
const plan:any={batchId:'b',projectAttachmentDigest:'d'.repeat(64),existingWorkspace:{workspacePath:'C:\\g\\w'},maxProviderSpendUsd:0,governanceCommit:charter,startSha:'e'.repeat(40)};
const tranche:any={id:'T1',objective:'Test the correction',allowedPaths:['src/**'],forbiddenPaths:['.env']};
test('native authority handoff contains every complete pinned doc, not host-only paths',async()=>{
 const ctx=await resolveBuilderAuthorityContext(charter,api);
 assert.equal(ctx.documents.length,9);
 assert.equal(ctx.gcuCommit,gcu);
 assert.equal(ctx.manifestSha256,sha(JSON.stringify(builderAuthorityManifest(ctx))));
 const prompt=buildCodexPrompt(plan,tranche,1,undefined,undefined,authority,undefined,undefined,ctx);
 for(const d of ctx.documents){assert.ok(prompt.includes(d.text));assert.ok(prompt.includes(d.sha256));}
 assert.ok(prompt.length>32767);
 assert.ok(!prompt.includes(authority.sourcePath));
 assert.match(prompt,/do not attempt network access or protected host file reads/i);
 assert.match(prompt,/Do not reset, stash, commit, push, deploy, publish, use network/);
 assert.ok(prompt.endsWith(RESULT_FORMAT_INSTRUCTION));
 const output=await cmd(process.execPath,['-e',"const h=require('node:crypto').createHash('sha256');process.stdin.on('data',b=>h.update(b));process.stdin.on('end',()=>console.log(h.digest('hex')))"],process.cwd(),10000,process.env,prompt);
 assert.equal(output.code,0);
 assert.equal(output.stdout.trim(),sha(prompt));
});
test('missing, corrupt or malformed sources fail closed',async()=>{
 await assert.rejects(resolveBuilderAuthorityContext(charter,async e=>e.includes('RED_QUEEN')?null:fixture(e)),/RESPONSE_INVALID/);
 await assert.rejects(resolveBuilderAuthorityContext(charter,async e=>e.includes('SKILL.md')?{...fixture(e),sha:'0'.repeat(40)}:fixture(e)),/BLOB_INTEGRITY_FAILED/);
 await assert.rejects(resolveBuilderAuthorityContext(charter,async e=>e.endsWith('/git/ref/heads/main')?{ref:'refs/heads/main',object:{type:'tag',sha:gcu}}:fixture(e)),/GCU_COMMIT_INVALID/);
 await assert.rejects(resolveBuilderAuthorityContext('main',api),/CHARTER_COMMIT_INVALID/);
});
test('tampering with an already verified body or manifest is rejected before dispatch',async()=>{
 const ctx=await resolveBuilderAuthorityContext(charter,api);
 assert.throws(()=>formatBuilderAuthorityContext({...ctx,documents:[{...ctx.documents[0],text:'changed'},...ctx.documents.slice(1)]}),/CONTEXT_DRIFT/);
 assert.throws(()=>formatBuilderAuthorityContext({...ctx,manifestSha256:'0'.repeat(64)}),/CONTEXT_DRIFT/);
});
test('native dispatch and direct execution refuse to proceed with no verified context',async()=>{
 const a=new LiveAdapters(plan,'','','');
 await assert.rejects(a.prepareDispatch(plan,tranche),/NATIVE_BUILDER_AUTHORITY_HANDOFF_MISSING/);
 await assert.rejects(a.execute(plan,tranche,1,'op',null),/NATIVE_BUILDER_AUTHORITY_HANDOFF_MISSING/);
});
