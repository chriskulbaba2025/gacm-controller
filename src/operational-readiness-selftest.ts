import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, lstat, realpath, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { assertOperationalReadiness, executorBlocked, parseExecutorVerdict, physicalReadinessPath } from "./operational-readiness.js";
import { BatchCoordinator, JsonBatchStateStore, frozenDigest, type BatchAdapters, type BatchPlan } from "./batch-coordinator.js";
import { nextProduct, type ProductScheduleEntry } from "./product-scheduling.js";

const sha = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
const basePlan = (): BatchPlan => {
  const plan: BatchPlan = { schema: "GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1", batchId: "readiness-selftest",
    project: "gacm", repository: "https://example.invalid/repo.git", startSha: "a".repeat(40), approvedBranch: "candidate",
    model: "gpt-5.6-luna", reasoningEffort: "medium", maxExecutions: 2, maxDurationSeconds: 60,
    maxProviderSpendUsd: 0, permitsProductionMutation: false, permitsPushMergeDeployPublish: false, permitsSubagents: false,
    tranches: ["T1", "T2"].map((id, index) => ({ id, objective: id, verificationContractDigest: `${index + 1}`.repeat(64), executionRecipeDigest: "f".repeat(64), allowedPaths: ["src/**"], forbiddenPaths: [".env"], maxAttempts: 1 })),
    approval: { approverId: "owner", authorityRecord: "approval", frozenDigest: "" } };
  plan.approval.frozenDigest = frozenDigest(plan);
  return plan;
};

test("missing workspace-local dependencies block before executor readiness", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "gacm-readiness-"));
  await mkdir(path.join(root, "proof"));
  await writeFile(path.join(root,"package.json"),JSON.stringify({dependencies:{fixture:"1.0.0"}}));
  await writeFile(path.join(root,"package-lock.json"),JSON.stringify({lockfileVersion:3,packages:{"":{},"node_modules/fixture":{version:"1.0.0"}}}));
  await assert.rejects(assertOperationalReadiness({workspaceRoot:root,proofRoot:path.join(root,"proof")}),/REQUIRED_DEPENDENCY_WORKSPACE_UNAVAILABLE/);
});

async function stagedFixture(root:string){
  const mod=path.join(root,"node_modules","fixture");
  await mkdir(mod,{recursive:true});
  await writeFile(path.join(root,"package.json"),JSON.stringify({dependencies:{fixture:"1.0.0"}}));
  const pkg={version:"1.0.0"},locked={lockfileVersion:3,packages:{"":{},"node_modules/fixture":pkg}};
  await writeFile(path.join(root,"package-lock.json"),JSON.stringify(locked));
  await writeFile(path.join(root,"node_modules",".package-lock.json"),JSON.stringify(locked));
  await writeFile(path.join(mod,"package.json"),JSON.stringify({name:"fixture",version:"1.0.0"}));
}
test("verified workspace-local dependencies are accepted without an external stage",async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"gacm-local-deps-")),proof=path.join(root,"proof");
  await mkdir(proof);await stagedFixture(root);
  assert.equal((await assertOperationalReadiness({workspaceRoot:root,proofRoot:proof})).dependency,"OFFLINE_STAGED");
});
test("dependency-free fixture with no lockfile is accepted",async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"gacm-no-deps-")),proof=path.join(root,"proof");
  await mkdir(proof);await writeFile(path.join(root,"package.json"),JSON.stringify({scripts:{check:"node checker.mjs"}}));
  assert.equal((await assertOperationalReadiness({workspaceRoot:root,proofRoot:proof})).dependency,"NOT_REQUIRED");
  await writeFile(path.join(root,"package.json"),JSON.stringify({dependencies:{fixture:"1.0.0"}}));
  await assert.rejects(assertOperationalReadiness({workspaceRoot:root,proofRoot:proof}),/REQUIRED_DEPENDENCY_LOCKFILE_UNAVAILABLE/);
});
test("required identity without a positive receipt remains blocked",async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),"gacm-unproven-")),proof=path.join(root,"proof");
  await mkdir(proof);
  await assert.rejects(assertOperationalReadiness({workspaceRoot:root,proofRoot:proof,env:{GACM_REQUIRED_EXTERNAL_IDENTITY:"1"}}),/REQUIRED_EXTERNAL_IDENTITY_UNAVAILABLE/);
});
test("workspace-local dependency identity mismatch fails closed", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "gacm-dependency-mismatch-"));
  const proof = path.join(root, "proof"), module = path.join(root, "node_modules", "fixture-dependency");
  await mkdir(module, { recursive: true }); await mkdir(proof);
  await writeFile(path.join(root, "package.json"), "{\"private\":true,\"dependencies\":{\"fixture-dependency\":\"1.0.0\"}}\n");
  await writeFile(path.join(root, "package-lock.json"), "{\"lockfileVersion\":3,\"packages\":{\"\":{},\"node_modules/fixture-dependency\":{\"version\":\"1.0.0\"}}}\n");
  await writeFile(path.join(root, "node_modules", ".package-lock.json"), "{\"lockfileVersion\":3,\"packages\":{\"\":{}}}\n");
  await writeFile(path.join(module, "package.json"), "{\"name\":\"fixture-dependency\",\"version\":\"2.0.0\"}\n");
  await assert.rejects(assertOperationalReadiness({ workspaceRoot: root, proofRoot: proof }), /REQUIRED_DEPENDENCY_IDENTITY_MISMATCH/);
});

test("optional MCP startup error is not treated as required external identity", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "gacm-optional-mcp-"));
  await mkdir(path.join(root, "proof"));
  const result = await assertOperationalReadiness({ workspaceRoot: root, proofRoot: path.join(root, "proof"), env: { GACM_OPTIONAL_MCP_STARTUP_ERROR: "1" } });
  assert.equal(result.optionalMcp, "OPTIONAL_IDENTITY_UNAVAILABLE");
});

test("required external identity remains fail closed", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "gacm-required-mcp-"));
  await mkdir(path.join(root, "proof")); await mkdir(path.join(root, "node_modules"));
  await writeFile(path.join(root, "package.json"), "{\"private\":true}\n");
  await writeFile(path.join(root, "package-lock.json"), "{\"lockfileVersion\":3,\"packages\":{\"\":{}}}\n");
  await writeFile(path.join(root, "node_modules", ".package-lock.json"), "{\"lockfileVersion\":3,\"packages\":{\"\":{}}}\n");
  await assert.rejects(assertOperationalReadiness({ workspaceRoot: root, proofRoot: path.join(root, "proof"), env: {
    GACM_REQUIRED_EXTERNAL_IDENTITY: "1", GACM_OPTIONAL_MCP_STARTUP_ERROR: "1"
  } }), /REQUIRED_EXTERNAL_IDENTITY_UNAVAILABLE/);
});

test("structured executor result preserves genuine HOLD and nonzero exit", () => {
  assert.equal(parseExecutorVerdict("note: HOLD is still possible\nRESULT: READY_FOR_INDEPENDENT_VERIFICATION\n"), "READY_FOR_INDEPENDENT_VERIFICATION");
  assert.equal(parseExecutorVerdict("RESULT:\nPASS\nBLOCKER:\nNone\n"), "PASS");
  assert.equal(parseExecutorVerdict("RESULT:\nHOLD\n"), "HOLD");
  assert.equal(executorBlocked(0, "RESULT: HOLD\n"), true);
  assert.equal(executorBlocked(0, "RESULT:\nHOLD\n"), true);
  assert.equal(executorBlocked(0, "RESULT:\nPASS\n"), false);
  assert.equal(executorBlocked(1, "RESULT: PASS\n"), true);
  assert.equal(executorBlocked(0,"RESULT: PASS\nRESULT: HOLD\n"),true);
  assert.equal(executorBlocked(0,"RESULT: PASS trailing text"),true);
  assert.equal(parseExecutorVerdict("RESULT: READY_FOR_INDEPENDENT_VERIFICATION — local tests passed; independent gate pending.\nBLOCKER: None"),"READY_FOR_INDEPENDENT_VERIFICATION");
  assert.equal(executorBlocked(0,"RESULT: READY_FOR_INDEPENDENT_VERIFICATION — local tests passed"),false);
  assert.equal(executorBlocked(1,"RESULT: READY_FOR_INDEPENDENT_VERIFICATION — local tests passed"),true);
  assert.equal(executorBlocked(0,"RESULT: HOLD — approval missing"),true);
  assert.equal(executorBlocked(0,"RESULT: FAIL - checks failed"),true);
  assert.equal(executorBlocked(0,"RESULT: UNKNOWN — local tests passed"),true);
  assert.equal(executorBlocked(0,"RESULT: PASS — RESULT: HOLD"),true);
  assert.equal(executorBlocked(0,"RESULT: PASS — local tests passed\nRESULT: HOLD"),true);
});

test("successful readiness reaches coordinator COMPLETE with a scoped candidate", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "gacm-success-"));
  const proof = path.join(root, "proof"), stage = await mkdtemp(path.join(os.tmpdir(), "gacm-stage-"));
  await mkdir(path.join(stage, "node_modules"), { recursive: true }); await mkdir(proof);
  await stagedFixture(root);const lock=path.join(root,"package-lock.json");
  await writeFile(path.join(stage, "lockfile.sha256"), sha(await readFile(lock)) + "\n");
  const readiness = await assertOperationalReadiness({ workspaceRoot: root, proofRoot: proof, dependencyStage: stage });
  assert.equal(readiness.dependency, "OFFLINE_STAGED");
  const plan = basePlan();
  const candidate = { workspaceId: root, sourceSha: plan.startSha, changeDigest: "b".repeat(64), changedPaths: ["src/operational-readiness.ts"] };
  const adapters: BatchAdapters = {
    verifyApproval: async (p, digest) => ({ status: "PASS", authorityId: p.approval.authorityRecord, digest }), preflight: async () => {},
    execute: async (p) => ({ runId: "readiness-run", candidate, model: p.model, effort: p.reasoningEffort, status: "EXECUTED" }),
    verifyCandidateScope: async (_p, _t, receipt) => { assert.deepEqual(receipt.candidate.changedPaths, ["src/operational-readiness.ts"]); },
    verify: async (p, t, receipt) => ({ status: "PASS", issuerRole: "INDEPENDENT_VERIFIER", runId: receipt.runId, changeDigest: receipt.candidate.changeDigest, contractDigest: t.verificationContractDigest, evidenceRefs: ["local-proof"] }),
    revalidateAccepted: async (_p, s, c) => ({ status: "PASS", issuerRole: "INDEPENDENT_VERIFIER", candidateChangeDigest: c.changeDigest, acceptedTrancheIds: s.accepted.map(x => x.trancheId), evidenceRefs: ["recheck"] })
  };
  const state = await new BatchCoordinator(adapters, new JsonBatchStateStore(path.join(root, "state"))).run(plan);
  assert.equal(state.phase, "COMPLETE"); assert.equal(state.accepted.length, 2);
});

test("product-only blocker is preserved while shared blocker stops the sequence", () => {
  const entries: ProductScheduleEntry[] = [
    { product: "PRYSM", priority: 1, approved: true, state: "BLOCKED" as const, block: "PRODUCT_ONLY" as const, dispatchCount: 0 },
    { product: "GENSEN", priority: 2, approved: true, state: "ELIGIBLE" as const, dispatchCount: 0 }
  ];
  assert.deepEqual(nextProduct(entries, true), { action: "DISPATCH", product: "GENSEN", reason: "NEXT_APPROVED_NATIVE_PLAN" });
  entries[1].state = "BLOCKED"; entries[1].block = "SHARED";
  assert.deepEqual(nextProduct(entries, true), { action: "STOP_SHARED_BLOCK", reason: "SHARED_PREREQUISITE_BLOCKED:GENSEN" });
});


test("physical readiness rejects links and linked ancestors even in dependency-free trees",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"gacm-physical-"));
 try{
  const target=path.join(root,"target"),proof=path.join(root,"proof"),alias=path.join(root,"alias");
  await mkdir(path.join(target,"nested"),{recursive:true});await mkdir(proof);
  await symlink(target,alias,process.platform==="win32"?"junction":"dir");
  await assert.rejects(physicalReadinessPath(alias),/OPERATIONAL_READINESS_SYMLINK_DENIED/);
  await assert.rejects(physicalReadinessPath(path.join(alias,"nested")),/OPERATIONAL_READINESS_SYMLINK_DENIED/);
  await assert.rejects(assertOperationalReadiness({workspaceRoot:path.join(alias,"nested"),proofRoot:proof,env:{}}),/OPERATIONAL_READINESS_SYMLINK_DENIED/);
  await assert.rejects(assertOperationalReadiness({workspaceRoot:target,proofRoot:path.join(alias,"nested"),env:{}}),/OPERATIONAL_READINESS_SYMLINK_DENIED/);
  assert.equal(await physicalReadinessPath(path.join(target,"nested")),await realpath(path.join(target,"nested")));
 }finally{await rm(root,{recursive:true,force:true});}
});
test("dependency stage cannot overlap the physical workspace under a different spelling",async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),"gacm-physical-stage-"));
 try{
  const proof=path.join(root,"proof"),stage=path.join(root,"stage");
  await mkdir(proof);await mkdir(stage);await stagedFixture(root);
  await assert.rejects(assertOperationalReadiness({workspaceRoot:root,proofRoot:proof,dependencyStage:stage,env:{}}),/OFFLINE_DEPENDENCY_STAGE_MUST_BE_ISOLATED/);
 }finally{await rm(root,{recursive:true,force:true});}
});
test("Windows ordinary short-name aliases resolve physically without enabling junctions",{skip:process.platform!=="win32"},async t=>{
 // This is read-only; an existing standard OS directory may have an 8.3 name.
 // Hosted runners may also expose a short-name TEMP path. No hardcoded allowance.
 const drive=path.parse(process.execPath).root;
 const candidates=[os.tmpdir(),path.join(drive,"PROGRA~1"),path.join(drive,"PROGRA~2")];
 let exercised=0;
 for(const input of candidates){
  let actual:string;
  try{actual=await realpath(input);}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")continue;throw e;}
  if((await lstat(input)).isSymbolicLink()||path.normalize(input).toLowerCase()===path.normalize(actual).toLowerCase())continue;
  assert.equal(await physicalReadinessPath(input),actual);exercised++;
 }
 if(!exercised)t.diagnostic("8.3 aliases unavailable on this filesystem; real junction negative tests still ran");
 else t.diagnostic("Physical Windows aliases verified: "+exercised);
});
