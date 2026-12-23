import { generateKeyPairSync, sign, verify, createPublicKey } from "node:crypto";
import { canonical, frozenDigest, assertPlan } from "../src/batch-coordinator.ts";
import { describeExecutors } from "../src/executor-policy.ts";
import { UNTIL_OUTCOME, approvalExpiryForSigning } from "../src/execution-timing.ts";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}
async function validateReadiness(plan) {
 const root=process.env.GACM_TRUSTED_AUTHORITY_ROOT;
 if(!root||!path.isAbsolute(root)||!plan.readinessProtocol)throw Error("READINESS_PROTOCOL_REQUIRED");
 const {validateReadinessReceipt}=await import("../src/operational-readiness.ts");
 // Reject invalid registered evidence before key access or Git identity discovery.
 await validateReadinessReceipt(plan,root);
 const controllerRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
 const currentSha=execFileSync("git",["-C",controllerRoot,"rev-parse","HEAD"],{encoding:"utf8"}).trim();
 const readiness=await validateReadinessReceipt(plan,root,new Date(),currentSha,plan.maxDurationSeconds===UNTIL_OUTCOME);
 if(typeof plan.originalObjective!=="string"||!plan.originalObjective.trim()||!Array.isArray(plan.requiredCriteria)||!plan.requiredCriteria.length||
 plan.requiredCriteria.some(x=>typeof x!=="string"||!x.trim())||new Set(plan.requiredCriteria).size!==plan.requiredCriteria.length)
 throw Error("READINESS_FROZEN_OBJECTIVE_CRITERIA_REQUIRED");
 return readiness;
}
const planPath = arg("--plan");
const approvalPath = arg("--approval");
const privatePath = arg("--private-key");
const publicPath = arg("--public-key");
const expiresAtArgument = arg("--expires-at");
const expiryBufferArgument = arg("--expiry-buffer-seconds");
const MIN_SIGNING_STARTUP_BUFFER_SECONDS = 1800;
if (!planPath || !approvalPath || !privatePath || !publicPath) throw new Error("OWNER_SIGN_USAGE");
if (expiresAtArgument && expiryBufferArgument) throw new Error("OWNER_SIGN_EXPIRY_ARGUMENTS_CONFLICT");
if (expiryBufferArgument !== null && (!/^\d+$/.test(expiryBufferArgument) || Number(expiryBufferArgument) < MIN_SIGNING_STARTUP_BUFFER_SECONDS))
  throw new Error("OWNER_APPROVAL_EXPIRY_BUFFER_TOO_SHORT");
const plan = JSON.parse(readFileSync(planPath, "utf8"));
const {approval}=plan;
const digest=frozenDigest(plan);
if (approval.frozenDigest !== digest) throw new Error(`PLAN_DIGEST_MISMATCH:${digest}`);
// This is intentionally before any private/public key read, generation, or approval write.
const readiness=await validateReadiness(plan);
assertPlan(plan);
const trustedRootValue = process.env.GACM_TRUSTED_AUTHORITY_ROOT;
const trustedRoot = trustedRootValue ? path.resolve(trustedRootValue) : "";
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
if (!trustedRoot || !same(path.dirname(planPath), path.join(trustedRoot, "plans")) ||
    path.basename(planPath) !== `${plan.batchId}.json` ||
    !same(approvalPath, path.join(trustedRoot, "approvals", `${approval.authorityRecord}.json`)) ||
    !same(publicPath, path.join(trustedRoot, "keys", "owner-public.pem")) ||
    !same(privatePath, path.join(trustedRoot, "keys", "owner-private.pem")))
  throw new Error("READINESS_IO_PATH_ROLE_INVALID");
const {beginOwnerLaunchChecklist,createOwnerApprovalExpiry}=await import("../src/batch-live.ts");
let signingExpiry=expiresAtArgument ?? undefined;
if (plan.projectAttachmentDigest && !plan.executionKind && plan.maxProviderSpendUsd === 0) {
  if (plan.maxDurationSeconds !== UNTIL_OUTCOME) throw new Error("PREPARE_NEW_UNTIL_OUTCOME_PLAN_BEFORE_SIGNING");
  signingExpiry=approvalExpiryForSigning(readiness?.readinessExpiresAt,signingExpiry);
  createOwnerApprovalExpiry(plan.maxDurationSeconds, Date.now(),
    expiryBufferArgument === null ? undefined : Number(expiryBufferArgument), signingExpiry);
  console.log(JSON.stringify({execution:UNTIL_OUTCOME,approvalExpiresAt:signingExpiry,
    maxExecutions:plan.maxExecutions,maxProviderSpendUsd:plan.maxProviderSpendUsd}));
}
const launch=await beginOwnerLaunchChecklist(plan,trustedRoot);
try {
if(process.argv.includes("--standing")){
  if(!plan.standingAuthority||!existsSync(privatePath)||!existsSync(publicPath)||existsSync(approvalPath))
    throw new Error("STANDING_SIGN_PREREQUISITE");
  const {standingRecordBody,standingDailyBatchId}=await import("../src/standing-approval.ts");
  if(plan.batchId!==standingDailyBatchId(approval.authorityRecord,new Date()))throw new Error("STANDING_SIGN_INVOCATION_DAY");
  const record=standingRecordBody(plan,new Date().toISOString());
  console.log(JSON.stringify({record,scope:plan},null,2));
  const confirm=createInterface({input,output});
  const answer=await confirm.question("Authorize this exact standing workflow until revoked or changed. One invocation per UTC day. Type AUTHORIZE: ");
  confirm.close();
  if(answer.trim()!=="AUTHORIZE")throw new Error("OWNER_AUTHORIZATION_NOT_CONFIRMED");
  await launch.recheck();
  const payload=Buffer.from(canonical(record));
  const signature=sign(null,payload,readFileSync(privatePath)).toString("base64");
  if(!verify(null,payload,createPublicKey(readFileSync(publicPath)),Buffer.from(signature,"base64")))
    throw new Error("OWNER_KEY_PAIR_MISMATCH");
  writeFileSync(approvalPath,JSON.stringify({...record,signature})+"\n",{flag:"wx"});
  console.log("OWNER_STANDING_APPROVAL_CREATED:"+approvalPath);
} else {
if(plan.standingAuthority!==undefined)throw new Error("STANDING_SIGN_MODE_REQUIRED");
const rehearsalOnly = process.argv.includes("--rehearse-only");
if(plan.objectiveBudget?.amendment){
  console.log(JSON.stringify({objectiveBudgetAmendment:plan.objectiveBudget.amendment,alreadyConsumed:plan.objectiveBudget.amendment.priorExecutions,remaining:plan.objectiveBudget.maxTotalExecutions-plan.objectiveBudget.amendment.priorExecutions,maxExecutionsInThisSuccessor:plan.maxExecutions},null,2));
}
const rl = createInterface({ input, output });
const answer = await rl.question(rehearsalOnly
  ? `REHEARSAL ONLY — batch ${plan.batchId} digest ${digest}. Type CANCEL to exit without signing or dispatching: `
  : `Authorize signing frozen batch ${plan.batchId} digest ${digest}, ${describeExecutors(plan)}. Type AUTHORIZE to continue: `);
rl.close();
if (rehearsalOnly) {
  if (answer.trim() !== "CANCEL") throw new Error("OWNER_REHEARSAL_CANCEL_REQUIRED");
  await launch.recheck();
  console.log("OWNER_SIGN_REHEARSAL_COMPLETE_NO_SIGNATURE_NO_DISPATCH");
} else {
if (answer.trim() !== "AUTHORIZE") throw new Error("OWNER_AUTHORIZATION_NOT_CONFIRMED");
await launch.recheck();
const expiresAt = createOwnerApprovalExpiry(
  plan.maxDurationSeconds,
  Date.now(),
  expiryBufferArgument === null ? undefined : Number(expiryBufferArgument),
  signingExpiry
);
let privatePem;
if (existsSync(privatePath)) privatePem = readFileSync(privatePath, "utf8");
else {
  const keys = generateKeyPairSync("ed25519");
  privatePem = keys.privateKey.export({ type: "pkcs8", format: "pem" });
  writeFileSync(privatePath, privatePem, { flag: "wx", mode: 0o600 });
  writeFileSync(publicPath, keys.publicKey.export({ type: "spki", format: "pem" }), { flag: "wx", mode: 0o644 });
  console.log(`OWNER_SIGNING_IDENTITY_INITIALIZED:${publicPath}`);
}
const record = { schema: "GACM_SIGNED_BATCH_APPROVAL_V1", status: "APPROVED", batchId: plan.batchId, authorityId: approval.authorityRecord, approverId: approval.approverId, frozenDigest: digest, expiresAt };
const signature = sign(null, Buffer.from(canonical(record)), privatePem).toString("base64");
writeFileSync(approvalPath, JSON.stringify({ ...record, signature }) + "\n", { flag: "wx" });
console.log(`OWNER_BATCH_APPROVAL_CREATED:${approvalPath}`);
}
}
} finally { await launch.release(); }
