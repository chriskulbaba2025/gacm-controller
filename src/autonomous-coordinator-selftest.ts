import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AutonomousCoordinator, DurableAutonomousStore, frozenDigest, type AutonomousAdapters, type AutonomousPlan, type SessionReceipt } from "./autonomous-coordinator.js";
import { validateProjectAuthorityRecord } from "./project-authority-registry.js";

const sha = "a".repeat(40);
const base: AutonomousPlan = { schema: "GACM_AUTONOMOUS_SEQUENTIAL_EXECUTION_V1", trancheId: "sandbox-tranche", projectId: "sandbox", repository: "sandbox", branch: "approved", startSha: sha, workspaceId: "same-workspace", objective: "bounded outcome", acceptanceDigest: "b".repeat(64), executionRecipeDigest: "c".repeat(64), model: "gpt-5.6-luna", reasoningEffort: "medium", maxSessions: 12, maxDurationSeconds: 60, maxProviderSpendUsd: 0, maxRepairAttemptsPerFamily: 3, permitsProductionMutation: false, permitsPushMergeDeployPublish: false, approval: { authorityId: "approval-1", frozenDigest: "" } };
base.approval.frozenDigest = frozenDigest(base);
function receipt(role: "BUILDER" | "AUDITOR", actionId: string, defectFamily?: string): SessionReceipt { return { sessionId: actionId, role, actionId, status: "EXECUTED", model: "gpt-5.6-luna", reasoningEffort: "medium", candidateSha: sha, workspaceId: "same-workspace", changeDigest: actionId.padStart(64, "0"), evidenceRefs: ["evidence:" + actionId], defectFamily }; }
async function run(auditorDefect = true) {
  let audit = 0; const calls: string[] = [];
  const adapters: AutonomousAdapters = { verifyApproval: async () => true, builder: async (_p, id, repair) => { calls.push(repair ? "REPAIR" : "BUILD"); return receipt("BUILDER", id); }, auditor: async (_p, id) => { calls.push("AUDIT"); audit++; return receipt("AUDITOR", id, auditorDefect && audit === 1 ? "TYPECHECK" : undefined); }, challenge: async (_p, id) => { calls.push("CHALLENGE"); return receipt("AUDITOR", id); }, terminalVerify: async (_p, id) => { calls.push("TERMINAL"); return receipt("AUDITOR", "terminal"); } };
  const dir = await mkdtemp(path.join(os.tmpdir(), "gacm-autonomous-"));
  const state = await new AutonomousCoordinator(adapters, new DurableAutonomousStore(dir)).run(base);
  return { state, calls, dir };
}
const completed = await run();
assert.equal(completed.state.phase, "COMPLETE");
assert.ok(completed.calls.includes("REPAIR"));
assert.equal(completed.state.repairAttempts.TYPECHECK, 1);
assert.equal(new Set(completed.state.sessions.map((s) => s.workspaceId)).size, 1);
const clean = await run(false);
assert.equal(clean.state.phase, "COMPLETE");
assert.ok(!clean.calls.includes("REPAIR"));
const interruptedDir = await mkdtemp(path.join(os.tmpdir(), "gacm-autonomous-interrupted-"));
const interruptedStore = new DurableAutonomousStore(interruptedDir);
await interruptedStore.save({ schema: "GACM_AUTONOMOUS_STATE_V1", trancheId: base.trancheId, frozenDigest: frozenDigest(base), phase: "IMPLEMENTATION", sessionCount: 0, repairAttempts: {}, sessions: [], candidate: null, pendingAction: { actionId: "already-dispatched", role: "BUILDER", phase: "IMPLEMENTATION" }, startedAt: new Date().toISOString() });
const interrupted = await new AutonomousCoordinator({ verifyApproval: async () => { throw new Error("must not replay"); }, builder: async () => { throw new Error("must not execute"); }, auditor: async () => { throw new Error("must not execute"); }, challenge: async () => { throw new Error("must not execute"); }, terminalVerify: async () => { throw new Error("must not execute"); } }, interruptedStore).run(base);
assert.equal(interrupted.phase, "HOLD");
assert.match(interrupted.reason ?? "", /UNRECONCILED_IN_FLIGHT_ACTION/);
const unauthorizedModel = { ...base, model: "gpt-5.6-luna" as const, reasoningEffort: "medium" as const, approval: { ...base.approval } };
unauthorizedModel.approval.frozenDigest = frozenDigest(unauthorizedModel);
const badAdapter: AutonomousAdapters = { verifyApproval: async () => true, builder: async (_p, id) => ({ ...receipt("BUILDER", id), model: "unauthorized-model" }), auditor: async () => { throw new Error("not reached"); }, challenge: async () => { throw new Error("not reached"); }, terminalVerify: async () => { throw new Error("not reached"); } };
const bad = await new AutonomousCoordinator(badAdapter, new DurableAutonomousStore(await mkdtemp(path.join(os.tmpdir(), "gacm-autonomous-bad-")))).run(unauthorizedModel);
assert.equal(bad.phase, "HOLD");
const registry = { projectId: "sandbox", repository: "https://example.invalid/repo", repositoryRole: "PROJECT" as const, authorizedBranch: "approved", authorizedSha: sha, localAuthoritativeCheckout: "C:\\sandbox", executionWorkspace: "C:\\workspace", governanceRepository: "https://example.invalid/gacm", approvedProviders: [{ provider: "codex", credentialProvenanceRef: "credential-ref-1" }], verificationContract: "contract-1", releaseContract: "release-1", modelPolicy: { model: "gpt-5.6-luna" as const, reasoningEffort: "medium" as const } };
validateProjectAuthorityRecord(registry);
console.log(JSON.stringify({ autonomous: completed.state.phase, sessions: completed.state.sessionCount, repair: completed.state.repairAttempts, registry: "VALID" }));
