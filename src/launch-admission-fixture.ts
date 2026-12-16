/** Synthetic-only native admission fixture. No provider or product credentials. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {canonical,frozenDigest,type BatchPlan} from './batch-coordinator.js';
import {snapshot,beginOwnerLaunchChecklist} from './batch-live.js';
import {reconcileExecutionWorkspace,workspaceBindingPath} from './workspace-bootstrap.js';
import {LAUNCH_PROBES} from './operational-readiness.js';
const sha=(b:string|Buffer)=>createHash('sha256').update(b).digest('hex');
const git=(cwd:string,...args:string[])=>execFileSync('git',['-C',cwd,...args],{encoding:'utf8',windowsHide:true}).trim();
export async function qualifySyntheticLivePlan(p:BatchPlan,root:string,source:string,execution:string){
 const d=path.join(root,'contracts',p.batchId+'-readiness'),plans=path.join(root,'plans');await fs.mkdir(d,{recursive:true});await fs.mkdir(plans,{recursive:true});
 const x=await reconcileExecutionWorkspace({runId:p.batchId,trancheId:p.batchId,repositoryRole:'SANDBOX_PROJECT',repositoryRoot:source,repositoryIdentity:p.repository,expectedRemote:p.repository,authoritativeRef:p.approvedBranch,authoritativeSha:p.startSha,executionRoot:execution},async(cwd,args)=>git(cwd,...args));
 const w=x.binding.workspacePath;
 p.existingWorkspace={workspacePath:w,executionBranch:x.binding.executionBranch!,bindingSha256:sha(await fs.readFile(workspaceBindingPath(w))),initialCandidateDigest:(await snapshot(w,p.startSha)).digest};
 p.originalObjective='Synthetic native live-adapter verification';p.requiredCriteria=p.tranches.map(t=>t.id);
 const refs:Array<{path:string;sha256:string}>=[];const put=async(f:string,v:unknown)=>{await fs.writeFile(f,JSON.stringify(v,null,2)+'\n');return ref(f);};const ref=async(f:string)=>{const h=sha(await fs.readFile(f));refs.push({path:f,sha256:h});return h;};
 const checks=[];for(const t of p.tranches){const cf=path.join(root,'contracts',t.id+'.json');await ref(cf);await ref(path.join(root,'recipes',t.id+'.json'));checks.push(...JSON.parse(await fs.readFile(cf,'utf8')).checks);}
 const probe=path.join(d,'probe.mjs');
 // The fixture executes its actual baseline check commands and positive/negative
 // controls in a disposable copy. It deliberately does not assert product PASS.
 await fs.writeFile(probe,[
 "import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {spawnSync} from 'node:child_process';",
 "const [mode,planDigest,sourceSha,candidateDigest]=process.argv.slice(2);assert.equal(mode,'--launch-preflight');",
 "const h=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');const checks="+JSON.stringify(checks)+";",
 "const run=(c,cwd)=>{const npm=c.executable==='npm'&&process.platform==='win32';const r=spawnSync(npm?process.execPath:c.executable,npm?[path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js'),...c.args]:c.args,{cwd,encoding:'utf8',timeout:c.timeoutSeconds*1000,windowsHide:true});assert.ifError(r.error);assert.equal(r.signal,null);return {status:r.status,stdout:r.stdout,stderr:r.stderr};};",
 "const baseline=checks.map(c=>({id:c.id,...run(c,process.cwd())}));assert.ok(baseline.every(r=>r.status===1));",
 "const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'launch-controls-'));let positive,negative;try{fs.mkdirSync(path.join(tmp,'src'));fs.copyFileSync('checker.mjs',path.join(tmp,'checker.mjs'));fs.copyFileSync('package.json',path.join(tmp,'package.json'));const c={executable:'node',args:['checker.mjs','T1'],timeoutSeconds:5};negative=run(c,tmp);fs.writeFileSync(path.join(tmp,'src','T1.txt'),'PASS');positive=run(c,tmp);assert.equal(positive.status,0);assert.equal(negative.status,1);}finally{fs.rmSync(tmp,{recursive:true,force:true});}",
 "const input=fs.readFileSync('checker.mjs','utf8'),pkg=fs.readFileSync('package.json','utf8');assert.ok(input.length>0&&JSON.parse(pkg).scripts);",
 "const data=[baseline,positive,negative,{input:h(input),pkg:h(pkg)},{baseline:h(baseline),candidateDigest},{negative:negative.status,positive:positive.status}];",
 "console.log(JSON.stringify({schema:'GACM_LAUNCH_PROBE_RESULT_V1',status:'PASS',planDigest,sourceSha,candidateDigest,checks:"+JSON.stringify(LAUNCH_PROBES)+".map((id,i)=>({id,status:'PASS',evidenceDigest:h(data[i])})),modelDispatched:false,providerCalls:0,productionMutation:false}));"
 ].join('\n'));
 const verifierHash=await ref(probe),policy=path.join(d,'policy.json'),policyDigest=await put(policy,{schema:'GACM_DESIGN_READINESS_PROTOCOL_V1',launchChecklist:{schema:'GACM_EXECUTABLE_LAUNCH_CHECKLIST_V1',verifier:{path:probe,sha256:verifierHash},timeoutSeconds:60,requiredProbes:LAUNCH_PROBES}});
 p.readinessProtocol={schema:'GACM_DESIGN_READINESS_PROTOCOL_V1',policyDigest,policyPath:path.relative(root,policy),receiptPath:'plans/'+p.batchId+'.readiness.json',minimumIndependentScore:97};p.approval.frozenDigest=frozenDigest(p);
 const planDigest=p.approval.frozenDigest;await put(path.join(plans,p.batchId+'.json'),p);
 const hardGates=['exact source authority','immutable independent verifier','no privileged candidate regression','adequate real integration acceptance coverage','bounded safe recovery','feasible execution budget','unchanged authorizations','separate genuine native post-candidate qualification before activation'].map(name=>({name,status:'PASS',reason:'synthetic test only'}));
 const reviewResultSha256=await put(path.join(d,'review.json'),{planDigest,reviewerRole:'INDEPENDENT_READ_ONLY_REVIEWER',scope:'DESIGN_READINESS_ONLY',noDevelopmentDispatch:true,verdict:'PASS',score:98,findings:[],hardGates});
 const reviewReceiptSha256=await put(path.join(d,'review-receipt.json'),{validation:'PASS',status:{code:0},model:p.model,effort:p.reasoningEffort,planDigest,reviewResultHash:reviewResultSha256,reviewScore:98,reviewVerdict:'PASS',developmentDispatched:false});
 const qualificationReceiptSha256=await put(path.join(d,'qualification.json'),{status:'PASS',syntheticFixture:true});
 const manifest=path.join(d,'REGISTERED-ARTIFACTS.json');await fs.writeFile(manifest,JSON.stringify({schema:'GACM_REGISTERED_READINESS_ARTIFACTS_V1',batchId:p.batchId,planDigest,files:refs}));
 await fs.writeFile(path.join(root,p.readinessProtocol.receiptPath),JSON.stringify({schema:'GACM_DESIGN_READINESS_RECEIPT_V1',batchId:p.batchId,planDigest,policyDigest,controllerSha:git(process.cwd(),'rev-parse','HEAD'),startSha:p.startSha,approvedBranch:p.approvedBranch,initialCandidateDigest:p.existingWorkspace.initialCandidateDigest,workspaceBindingSha256:p.existingWorkspace.bindingSha256,artifactManifestSha256:sha(await fs.readFile(manifest)),reviewResultSha256,reviewReceiptSha256,qualificationReceiptSha256,score:98,verdict:'PASS',hardGates,createdAt:new Date(Date.now()-1000).toISOString(),expiresAt:new Date(Date.now()+3600000).toISOString(),issuer:'OWNER_TRUSTED_PREPARATION'}));
 const gate=await beginOwnerLaunchChecklist(p,root);try{await gate.recheck();}finally{await gate.release();}
}
