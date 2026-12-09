import { createHash, generateKeyPairSync, sign, verify, createPublicKey } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}
const planPath = arg("--plan");
const approvalPath = arg("--approval");
const privatePath = arg("--private-key");
const publicPath = arg("--public-key");
const expiresAt = arg("--expires-at");
if (!planPath || !approvalPath || !privatePath || !publicPath) throw new Error("OWNER_SIGN_USAGE");
const plan = JSON.parse(readFileSync(planPath, "utf8"));
const { approval, ...frozen } = plan;
const digest = createHash("sha256").update(canonical(frozen)).digest("hex");
if (approval.frozenDigest !== digest) throw new Error(`PLAN_DIGEST_MISMATCH:${digest}`);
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
  const payload=Buffer.from(canonical(record));
  const signature=sign(null,payload,readFileSync(privatePath)).toString("base64");
  if(!verify(null,payload,createPublicKey(readFileSync(publicPath)),Buffer.from(signature,"base64")))
    throw new Error("OWNER_KEY_PAIR_MISMATCH");
  writeFileSync(approvalPath,JSON.stringify({...record,signature})+"\n",{flag:"wx"});
  console.log("OWNER_STANDING_APPROVAL_CREATED:"+approvalPath);
  process.exit(0);
}
if(plan.standingAuthority!==undefined)throw new Error("STANDING_SIGN_MODE_REQUIRED");
let privatePem;
if (existsSync(privatePath)) privatePem = readFileSync(privatePath, "utf8");
else {
  const keys = generateKeyPairSync("ed25519");
  privatePem = keys.privateKey.export({ type: "pkcs8", format: "pem" });
  writeFileSync(privatePath, privatePem, { flag: "wx", mode: 0o600 });
  writeFileSync(publicPath, keys.publicKey.export({ type: "spki", format: "pem" }), { flag: "wx", mode: 0o644 });
  console.log(`OWNER_SIGNING_IDENTITY_INITIALIZED:${publicPath}`);
}
const rl = createInterface({ input, output });
const answer = await rl.question(`Authorize signing frozen batch ${plan.batchId} digest ${digest}. Type AUTHORIZE to continue: `);
rl.close();
if (answer.trim() !== "AUTHORIZE") throw new Error("OWNER_AUTHORIZATION_NOT_CONFIRMED");
if (!expiresAt || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now() + plan.maxDurationSeconds * 1000)
  throw new Error("OWNER_APPROVAL_EXPIRY_MUST_COVER_BATCH_WINDOW");
const record = { schema: "GACM_SIGNED_BATCH_APPROVAL_V1", status: "APPROVED", batchId: plan.batchId, authorityId: approval.authorityRecord, approverId: approval.approverId, frozenDigest: digest, expiresAt };
const signature = sign(null, Buffer.from(canonical(record)), privatePem).toString("base64");
writeFileSync(approvalPath, JSON.stringify({ ...record, signature }) + "\n", { flag: "wx" });
console.log(`OWNER_BATCH_APPROVAL_CREATED:${approvalPath}`);
