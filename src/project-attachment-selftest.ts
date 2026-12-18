import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import {mkdir,mkdtemp,writeFile,readFile,rm,realpath} from "node:fs/promises";
import {execFileSync,spawnSync} from "node:child_process";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {canonical,frozenDigest,assertPlan,type BatchPlan} from "./batch-coordinator.js";
import {PROJECT_ATTACHMENT_V1,ATTACHED_PROJECT_SCOPE,readProjectAttachment,inspectProjectAttachment,
  assertAttachmentBody,assertAttachmentPaths,type ProjectAttachmentBody} from "./project-authority-registry.js";
import {reconcileExecutionWorkspace,workspaceBindingPath} from "./workspace-bootstrap.js";

test("owner-enrolled projects use signed, current, isolated batch authority without controller edits",async(t)=>{
 const temp=await mkdtemp(path.join(os.tmpdir(),"charter-attach-"));
 const root=await realpath(temp);
 const authority=path.join(root,"authority"),projects=path.join(authority,"projects");
 for(const child of ["projects","keys","approvals","contracts","recipes","proof","authority"])await mkdir(path.join(authority,child),{recursive:true});
 await writeFile(path.join(authority,"authority","CANONICAL-AUTHORITY.md"),
  "# Canonical Charter read-only source snapshot\nRepository: chriskulbaba2025/gacm-trial\nCommit: "+"a".repeat(40)+"\nSource: GitHub connector, pinned commit.\n");
 const owner=generateKeyPairSync("ed25519");
 const privatePath=path.join(root,"owner-private-fixture.pem");
 await writeFile(privatePath,owner.privateKey.export({format:"pem",type:"pkcs8"}));
 await writeFile(path.join(authority,"keys","owner-public.pem"),owner.publicKey.export({format:"pem",type:"spki"}));
 const saved={...process.env};
 process.env.GACM_TRUSTED_AUTHORITY_ROOT=authority;
 // Avoid any ambient real provider or proof root.
 delete process.env.GACM_AUTONOMOUS_PROOF_ROOT;
 const git=(cwd:string,args:string[])=>execFileSync("git",["-C",cwd,...args],{encoding:"utf8",windowsHide:true}).trim();
 const register=async(id:string)=>{
  const source=path.join(root,id),work=path.join(root,"workspaces",id);
  await mkdir(source,{recursive:true});
  git(source,["init","-b","main"]);git(source,["config","user.name","Fixture"]);
  git(source,["config","user.email","fixture@example.invalid"]);
  await writeFile(path.join(source,"README.md"),"# Fixture\n");
  git(source,["add","README.md"]);git(source,["commit","-m","fixture"]);
  const repo="https://github.com/example-org/"+id+".git";
  git(source,["remote","add","origin",repo]);
  const cli=spawnSync(process.execPath,["--import","tsx","scripts/owner-attach-project.ts","--id",id,
   "--root",source,"--execution-root",work,"--private-key",privatePath],
   {input:"AUTHORIZE\n",encoding:"utf8",cwd:process.cwd(),env:process.env,timeout:30000,windowsHide:true});
  assert.equal(cli.status,0,cli.stdout+"\n"+cli.stderr);
  const attachment=readProjectAttachment(id);
  assert.match(cli.stdout,/ATTACHED/);
  assert.ok(!cli.stdout.includes("PRIVATE KEY"));
  return {id,source,work,repo,attachment,head:git(source,["rev-parse","HEAD"])};
 };
 try{
  const first=await register("first-app"),second=await register("second-app");
  const {batchProjectConfig,PROJECTS}=await import("./config.js");
  const {runApprovedBatch,verifyBatchApproval,validateSignedExistingWorkspace,snapshot}=await import("./batch-live.js");
  const {batchProofLocation,loadBoundBatchState}=await import("./batch-proof.js");
  await t.test("two projects registered through real owner CLI, legacy bindings unchanged",()=>{
   assert.equal(batchProjectConfig(first.id).expectedRemote,first.repo);
   assert.equal(batchProjectConfig(second.id).root,second.source);
   assert.equal(batchProjectConfig("prysm").expectedRemote,PROJECTS.prysm.expectedRemote);
   assert.throws(()=>readProjectAttachment("prysm"),/RESERVED/);
   assert.throws(()=>batchProjectConfig("unknown-app"));
  });
  await t.test("remote branch SHA resolved automatically with actual Git identity",async()=>{
   const observed=await inspectProjectAttachment(first.id,undefined,async(cwd,args)=>
    args[0]==="ls-remote"?first.head+"\trefs/heads/main":git(cwd,args));
   assert.equal(observed.approvedBranch,"main");assert.equal(observed.startSha,first.head);
   assert.equal(observed.projectAttachmentDigest,first.attachment.digest);
   assert.equal(observed.executionAuthorized,false);
   await assert.rejects(()=>inspectProjectAttachment(first.id,"missing",async(cwd,args)=>
    args[0]==="ls-remote"?"":git(cwd,args)),/REMOTE_REF_NOT_FOUND/);
   await assert.rejects(()=>inspectProjectAttachment(first.id,"main",async(cwd,args)=>
    args[0]==="remote"?second.repo:git(cwd,args)),/SOURCE_IDENTITY_DRIFT/);
  });
  const plan:BatchPlan={schema:"GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1",batchId:"attached-fixture-001",
   project:first.id,repository:first.repo,startSha:first.head,approvedBranch:"main",
   projectAttachmentDigest:first.attachment.digest,governanceCommit:"a".repeat(40),governanceDigest:"b".repeat(64),
   model:"gpt-5.6-luna",reasoningEffort:"medium",maxExecutions:2,maxDurationSeconds:60,maxProviderSpendUsd:0,
   permitsProductionMutation:false,permitsPushMergeDeployPublish:false,permitsSubagents:false,
   tranches:["ONE","TWO"].map(id=>({id,objective:"fixture-only",allowedPaths:["README.md"],
     forbiddenPaths:[".env"],verificationContractDigest:"c".repeat(64),executionRecipeDigest:"d".repeat(64),maxAttempts:1})),
   approval:{approverId:"fixture-owner",authorityRecord:"attached-fixture-approval",frozenDigest:""}};
  const freeze=(p:BatchPlan)=>{p.approval.frozenDigest=frozenDigest(p);return p;};
  freeze(plan);
  await t.test("only exact signed enrollment can bind a batch; business/standing remain isolated",()=>{
   assertPlan(plan);
   assert.equal(batchProjectConfig(first.id,plan).executionRoot,first.work);
   assert.throws(()=>batchProjectConfig(first.id,{...plan,repository:second.repo}),/AUTHORITY_MISMATCH/);
   assert.throws(()=>batchProjectConfig(first.id,{...plan,projectAttachmentDigest:"e".repeat(64)}),/AUTHORITY_MISMATCH/);
   assert.throws(()=>batchProjectConfig(first.id,{...plan,projectAttachmentDigest:undefined}),/AUTHORITY_MISMATCH/);
   assert.throws(()=>batchProjectConfig("prysm",{...plan,project:"prysm"}),/OVERRIDE_DENIED/);
   assert.throws(()=>assertPlan(freeze({...structuredClone(plan),businessDispatch:"BUSINESS_MCP_V1"})),/INVALID_ATTACHED_BATCH_AUTHORITY/);
   assert.throws(()=>assertPlan(freeze({...structuredClone(plan),governanceCommit:undefined})),/INVALID_ATTACHED_BATCH_AUTHORITY/);
  });
  await t.test("existing native workspace bootstrap works for new project, preserves source checkout",async()=>{
   const cfg=batchProjectConfig(first.id,plan);
   const w=await reconcileExecutionWorkspace({
    runId:"registered-fixture-run",trancheId:"registered-fixture",repositoryRole:first.id.toUpperCase()+"_PROJECT",
    repositoryRoot:cfg.root,repositoryIdentity:cfg.expectedRemote,expectedRemote:cfg.expectedRemote,
    authoritativeRef:plan.approvedBranch,authoritativeSha:plan.startSha,executionRoot:cfg.executionRoot
   },async(cwd,args)=>args[0]==="ls-remote"?first.head+"\trefs/heads/main":git(cwd,args));
   assert.equal(w.sha,first.head);assert.equal(w.dirty,false);
   assert.ok(w.binding.workspacePath.toLowerCase().startsWith(first.work.toLowerCase()+path.sep));
   assert.equal(git(first.source,["rev-parse","HEAD"]),first.head);
   assert.equal(git(first.source,["status","--porcelain=v1"]),"");
   assert.equal(git(second.source,["status","--porcelain=v1"]),"");
   const workspacePath=w.binding.workspacePath, executionBranch=w.binding.executionBranch; assert.ok(executionBranch);
   const adopted=freeze({...structuredClone(plan),existingWorkspace:{workspacePath,executionBranch,
     bindingSha256:createHash("sha256").update(await readFile(workspaceBindingPath(workspacePath))).digest("hex"),
     initialCandidateDigest:(await snapshot(workspacePath,first.head)).digest}});
   const readGit=async(cwd:string,...args:string[])=>args[0]==="ls-remote"?first.head+"\trefs/heads/main":git(cwd,args);
   git(first.source,["switch","-c","unrelated-local-branch"]);
   try{
    await writeFile(path.join(first.source,"README.md"),"# Unrelated source checkout\n");
    git(first.source,["add","README.md"]);git(first.source,["commit","-m","unrelated branch"]);
    const unrelated=git(first.source,["rev-parse","HEAD"]);assert.notEqual(unrelated,first.head);
    assert.equal((await validateSignedExistingWorkspace(adopted,readGit)).executionBranch,w.binding.executionBranch);
    assert.equal(git(first.source,["rev-parse","HEAD"]),unrelated);
    await assert.rejects(validateSignedExistingWorkspace(adopted,async(cwd,...args)=>args[0]==="ls-remote"?"f".repeat(40)+"\trefs/heads/main":readGit(cwd,...args)),/SIGNED_WORKSPACE_GIT_IDENTITY_DRIFT/);
    await assert.rejects(validateSignedExistingWorkspace(adopted,async(cwd,...args)=>cwd===workspacePath&&args[0]==="rev-parse"&&args[1]==="HEAD"?"f".repeat(40):readGit(cwd,...args)),/SIGNED_WORKSPACE_GIT_IDENTITY_DRIFT/);
    await assert.rejects(validateSignedExistingWorkspace(adopted,async(cwd,...args)=>cwd===workspacePath&&args[0]==="rev-parse"&&args.includes("--git-common-dir")?path.join(root,"foreign.git"):readGit(cwd,...args)),/SIGNED_WORKSPACE_GIT_IDENTITY_DRIFT/);
   }finally{git(first.source,["switch","main"]);}
  });
  await t.test("attachment is not execution approval; native batch holds before any executor",async()=>{
   const unsigned=await runApprovedBatch(plan);
   assert.equal(unsigned.phase,"HOLD",unsigned.reason??"");
   assert.match(unsigned.reason??"",/APPROVAL_MISSING_STALE_OR_UNTRUSTED/);
   assert.equal(unsigned.executionCount,0);
   assert.equal(batchProofLocation(first.id,plan.batchId).root,path.join(authority,"proof"));
   assert.equal((await loadBoundBatchState(first.id,plan.batchId))?.executionCount,0);
   await assert.rejects(()=>loadBoundBatchState(second.id,plan.batchId),/SCOPE_OR_IDENTITY_DENIED/);
  });
  await t.test("batch approval uses pinned owner key, not ambient key; governance drift holds",async()=>{
   const signed=freeze({...structuredClone(plan),batchId:"attached-fixture-002",
    approval:{...plan.approval,authorityRecord:"attached-fixture-approval-002"}});
   const record={schema:"GACM_SIGNED_BATCH_APPROVAL_V1",status:"APPROVED",batchId:signed.batchId,
    authorityId:signed.approval.authorityRecord,approverId:signed.approval.approverId,
    frozenDigest:signed.approval.frozenDigest,expiresAt:new Date(Date.now()+3600000).toISOString()};
   const other=generateKeyPairSync("ed25519");
   process.env.GACM_BATCH_APPROVER_PUBLIC_KEY=other.publicKey.export({format:"pem",type:"spki"}).toString();
   const approvalPath=path.join(authority,"approvals",record.authorityId+".json");
   const body=Buffer.from(canonical(record));
   await writeFile(approvalPath,JSON.stringify({...record,signature:sign(null,body,other.privateKey).toString("base64")}));
   assert.equal((await verifyBatchApproval(signed,signed.approval.frozenDigest)).status,"HOLD");
   await writeFile(approvalPath,JSON.stringify({...record,signature:sign(null,body,owner.privateKey).toString("base64")}));
   assert.equal((await verifyBatchApproval(signed,signed.approval.frozenDigest)).status,"PASS");
   // The new boundary rejects governance drift before creating any batch proof.
   await assert.rejects(runApprovedBatch(signed),/ATTACHED_GOVERNANCE_SCOPE_DRIFT/);
   assert.equal(await loadBoundBatchState(first.id,signed.batchId),null);
   // A valid current governance snapshot must still not bypass preparation.
   const current=freeze({...structuredClone(signed),governanceDigest:createHash("sha256").update(await readFile(path.join(authority,"authority","CANONICAL-AUTHORITY.md"))).digest("hex")});
   const currentRecord={...record,frozenDigest:current.approval.frozenDigest};
   await writeFile(approvalPath,JSON.stringify({...currentRecord,signature:sign(null,Buffer.from(canonical(currentRecord)),owner.privateKey).toString("base64")}));
   assert.equal((await verifyBatchApproval(current,current.approval.frozenDigest)).status,"PASS");
   await assert.rejects(runApprovedBatch(current),/CANONICAL_PREPARATION_REQUIRED/);
   assert.equal(await loadBoundBatchState(first.id,current.batchId),null);
  });
  await t.test("tampered, revoked, overlapping and unsafe attachments fail closed",async()=>{
   const file=path.join(projects,first.id+".json"),raw=await readFile(file,"utf8");
   const changed=JSON.parse(raw);changed.repository=second.repo;
   await writeFile(file,JSON.stringify(changed));
   assert.throws(()=>readProjectAttachment(first.id),/SIGNATURE_INVALID/);
   await writeFile(file,raw);
   const {signature,...body}=JSON.parse(raw);
   const invalid={...body,executionRoot:first.source} as ProjectAttachmentBody;
   assertAttachmentBody(invalid);
   assert.throws(()=>assertAttachmentPaths(invalid,authority),/ROOTS_OVERLAP/);
   const unsafe={...body,repository:"https://github.com/example-org/../other.git"};
   assert.throws(()=>assertAttachmentBody(unsafe),/GITHUB_REMOTE_REQUIRED/);
   await rm(file);
   assert.throws(()=>batchProjectConfig(first.id,plan));
   assert.equal(batchProjectConfig(second.id).expectedRemote,second.repo);
  });
 }finally{
  for(const name of Object.keys(process.env))if(!(name in saved))delete process.env[name];
  Object.assign(process.env,saved);
  await rm(root,{recursive:true,force:true});
 }
});
