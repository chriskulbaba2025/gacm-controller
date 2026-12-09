import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export const AUTONOMOUS_CONTRACT = "GACM_AUTONOMOUS_SEQUENTIAL_EXECUTION_V1" as const;
export type AutonomousPhase =
  | "INTAKE" | "AUTHORITY_VERIFICATION" | "OUTCOME_FREEZE" | "SOLUTION_DISCOVERY"
  | "ROOT_CAUSE_DIAGNOSIS" | "IMPLEMENTATION" | "TARGETED_VERIFICATION"
  | "REQUIRED_REGRESSION" | "INDEPENDENT_AUDIT" | "ADVERSARIAL_CHALLENGE"
  | "REPAIR" | "REVERIFICATION" | "TERMINAL_ACCEPTANCE"
  | "COMPLETE" | "HOLD" | "CANCELLED";
export type ReceiptStatus = "PASS" | "FAIL" | "HOLD";
export type SessionRole = "BUILDER" | "AUDITOR";

export type AutonomousPlan = {
  schema: typeof AUTONOMOUS_CONTRACT;
  trancheId: string;
  projectId: string;
  repository: string;
  branch: string;
  startSha: string;
  workspaceId: string;
  objective: string;
  acceptanceDigest: string;
  executionRecipeDigest: string;
  model: "gpt-5.6-luna";
  reasoningEffort: "medium";
  maxSessions: number;
  maxDurationSeconds: number;
  maxProviderSpendUsd: 0;
  maxRepairAttemptsPerFamily: 3;
  permitsProductionMutation: false;
  permitsPushMergeDeployPublish: false;
  approval: { authorityId: string; frozenDigest: string };
};

export type SessionReceipt = {
  sessionId: string;
  role: SessionRole;
  actionId: string;
  status: "EXECUTED" | "BLOCKED";
  model: string;
  reasoningEffort: string;
  candidateSha: string;
  workspaceId: string;
  changeDigest: string;
  evidenceRefs: string[];
  defectFamily?: string;
  reason?: string;
};

export type AutonomousState = {
  schema: "GACM_AUTONOMOUS_STATE_V1";
  trancheId: string;
  frozenDigest: string;
  phase: AutonomousPhase;
  sessionCount: number;
  repairAttempts: Record<string, number>;
  sessions: SessionReceipt[];
  candidate: { sha: string; workspaceId: string; changeDigest: string } | null;
  pendingAction: { actionId: string; role: SessionRole; phase: AutonomousPhase } | null;
  reason?: string;
  startedAt: string;
  finishedAt?: string;
};

export type AutonomousAdapters = {
  verifyApproval(plan: AutonomousPlan, digest: string): Promise<boolean>;
  builder(plan: AutonomousPlan, actionId: string, repair: boolean): Promise<SessionReceipt>;
  auditor(plan: AutonomousPlan, actionId: string, candidate: SessionReceipt): Promise<SessionReceipt>;
  challenge(plan: AutonomousPlan, actionId: string, candidate: SessionReceipt): Promise<SessionReceipt>;
  terminalVerify(plan: AutonomousPlan, state: AutonomousState): Promise<SessionReceipt>;
};

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function frozenDigest(plan: AutonomousPlan): string {
  const { approval: _approval, ...frozen } = plan;
  return createHash("sha256").update(canonical(frozen)).digest("hex");
}

function failClosed(plan: AutonomousPlan, state: AutonomousState, reason: string): AutonomousState {
  state.phase = "HOLD";
  state.reason = reason;
  state.pendingAction = null;
  return state;
}

function validatePlan(plan: AutonomousPlan): void {
  if (plan.schema !== AUTONOMOUS_CONTRACT || !plan.trancheId || !plan.projectId || !plan.repository || !plan.branch ||
      !/^[a-f0-9]{40}$/i.test(plan.startSha) || !plan.workspaceId || !plan.objective ||
      !/^[a-f0-9]{64}$/.test(plan.acceptanceDigest) || !/^[a-f0-9]{64}$/.test(plan.executionRecipeDigest)) {
    throw new Error("INVALID_AUTONOMOUS_PLAN");
  }
  if (plan.model !== "gpt-5.6-luna" || plan.reasoningEffort !== "medium") throw new Error("UNAUTHORIZED_MODEL_OR_EFFORT");
  if (plan.maxProviderSpendUsd !== 0 || plan.permitsProductionMutation || plan.permitsPushMergeDeployPublish) {
    throw new Error("UNAUTHORIZED_SIDE_EFFECT_OR_COST");
  }
  if (!Number.isSafeInteger(plan.maxSessions) || plan.maxSessions < 2 || plan.maxSessions > 100 ||
      !Number.isSafeInteger(plan.maxDurationSeconds) || plan.maxDurationSeconds < 1 ||
      plan.maxRepairAttemptsPerFamily !== 3 || !plan.approval?.authorityId || plan.approval.frozenDigest !== frozenDigest(plan)) {
    throw new Error("INVALID_AUTONOMOUS_BOUNDS_OR_APPROVAL");
  }
}

export class DurableAutonomousStore {
  constructor(private readonly directory: string) {}
  private file(id: string) { return path.join(this.directory, `${id}.json`); }
  async load(id: string): Promise<AutonomousState | null> {
    try { return JSON.parse(await readFile(this.file(id), "utf8")) as AutonomousState; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  }
  async save(state: AutonomousState): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const target = this.file(state.trancheId);
    const temporary = `${target}.tmp-${process.pid}-${Date.now()}`;
    await writeFile(temporary, `${canonical(state)}\n`, { flag: "wx" });
    await rename(temporary, target);
  }
  async withLock<T>(id: string, action: () => Promise<T>): Promise<T> {
    await mkdir(this.directory, { recursive: true });
    const lock = await open(`${this.file(id)}.lock`, "wx");
    try { return await action(); } finally { await lock.close(); await rm(`${this.file(id)}.lock`, { force: true }); }
  }
}

export class AutonomousCoordinator {
  constructor(private readonly adapters: AutonomousAdapters, private readonly store: DurableAutonomousStore,
    private readonly now: () => Date = () => new Date()) {}

  async run(plan: AutonomousPlan): Promise<AutonomousState> {
    validatePlan(plan);
    return this.store.withLock(plan.trancheId, async () => {
      const state = await this.runLocked(plan);
      if (["HOLD", "CANCELLED", "COMPLETE"].includes(state.phase)) await this.store.save(state);
      return state;
    });
  }

  async cancel(trancheId: string, reason = "OWNER_REQUESTED_CANCELLATION"): Promise<AutonomousState | null> {
    const state = await this.store.load(trancheId);
    if (!state || state.phase === "COMPLETE" || state.phase === "CANCELLED") return state;
    state.phase = "CANCELLED"; state.reason = reason; state.pendingAction = null; state.finishedAt = this.now().toISOString();
    await this.store.save(state); return state;
  }

  private async runLocked(plan: AutonomousPlan): Promise<AutonomousState> {
    const digest = frozenDigest(plan);
    let state = await this.store.load(plan.trancheId) ?? {
      schema: "GACM_AUTONOMOUS_STATE_V1", trancheId: plan.trancheId, frozenDigest: digest, phase: "INTAKE",
      sessionCount: 0, repairAttempts: {}, sessions: [], candidate: null, pendingAction: null,
      startedAt: this.now().toISOString()
    } satisfies AutonomousState;
    if (state.frozenDigest !== digest || state.schema !== "GACM_AUTONOMOUS_STATE_V1") return failClosed(plan, state, "FROZEN_CONTRACT_DRIFT");
    if (["COMPLETE", "HOLD", "CANCELLED"].includes(state.phase)) return state;
    if (state.pendingAction) return failClosed(plan, state, "UNRECONCILED_IN_FLIGHT_ACTION");
    if (this.now().getTime() - Date.parse(state.startedAt) > plan.maxDurationSeconds * 1000) return failClosed(plan, state, "DURATION_LIMIT");
    if (!await this.adapters.verifyApproval(plan, digest)) return failClosed(plan, state, "APPROVAL_MISSING_REVOKED_OR_STALE");
    try {
      while (state.phase !== "COMPLETE") {
        if (state.sessionCount >= plan.maxSessions) return failClosed(plan, state, "SESSION_LIMIT");
        const actionId = createHash("sha256").update(`${digest}:${state.phase}:${state.sessionCount + 1}`).digest("hex");
        let receipt: SessionReceipt;
        state.pendingAction = { actionId, role: state.phase === "INDEPENDENT_AUDIT" || state.phase === "ADVERSARIAL_CHALLENGE" ? "AUDITOR" : "BUILDER", phase: state.phase };
        await this.store.save(state);
        if (state.phase === "IMPLEMENTATION" || state.phase === "REPAIR") receipt = await this.adapters.builder(plan, actionId, state.phase === "REPAIR");
        else if (state.phase === "INDEPENDENT_AUDIT" || state.phase === "REVERIFICATION") receipt = await this.adapters.auditor(plan, actionId, state.sessions[state.sessions.length - 1]);
        else if (state.phase === "ADVERSARIAL_CHALLENGE") receipt = await this.adapters.challenge(plan, actionId, state.sessions[state.sessions.length - 1]);
        else if (state.phase === "TERMINAL_ACCEPTANCE") receipt = await this.adapters.terminalVerify(plan, state);
        else { state.phase = state.phase === "INTAKE" ? "AUTHORITY_VERIFICATION" : state.phase === "AUTHORITY_VERIFICATION" ? "OUTCOME_FREEZE" : state.phase === "OUTCOME_FREEZE" ? "SOLUTION_DISCOVERY" : state.phase === "SOLUTION_DISCOVERY" ? "ROOT_CAUSE_DIAGNOSIS" : state.phase === "ROOT_CAUSE_DIAGNOSIS" ? "IMPLEMENTATION" : "TARGETED_VERIFICATION"; state.pendingAction = null; await this.store.save(state); continue; }
        state.sessionCount++; state.pendingAction = null; state.sessions.push(receipt);
        if (receipt.status !== "EXECUTED" || receipt.model !== plan.model || receipt.reasoningEffort !== plan.reasoningEffort || receipt.workspaceId !== plan.workspaceId || receipt.candidateSha !== plan.startSha) return failClosed(plan, state, "SESSION_IDENTITY_OR_EXECUTION_FAILURE");
        state.candidate = { sha: receipt.candidateSha, workspaceId: receipt.workspaceId, changeDigest: receipt.changeDigest };
        if (state.phase === "INDEPENDENT_AUDIT" || state.phase === "REVERIFICATION") {
          if (receipt.evidenceRefs.length === 0) return failClosed(plan, state, "AUDIT_EVIDENCE_MISSING");
          if (receipt.status === "EXECUTED" && receipt.defectFamily) {
            const family = receipt.defectFamily; state.repairAttempts[family] = (state.repairAttempts[family] ?? 0) + 1;
            if (state.repairAttempts[family] >= plan.maxRepairAttemptsPerFamily) return failClosed(plan, state, "THREE_REPAIRS_REQUIRE_DIAGNOSTIC_RESET");
            state.phase = "REPAIR";
          } else state.phase = "ADVERSARIAL_CHALLENGE";
        } else if (state.phase === "ADVERSARIAL_CHALLENGE") state.phase = receipt.defectFamily ? "REPAIR" : "TERMINAL_ACCEPTANCE";
        else if (state.phase === "TERMINAL_ACCEPTANCE") state.phase = "COMPLETE";
        else state.phase = "INDEPENDENT_AUDIT";
        await this.store.save(state);
      }
      state.finishedAt = this.now().toISOString(); await this.store.save(state); return state;
    } catch (error) { return failClosed(plan, state, `BLOCKED:${error instanceof Error ? error.message : String(error)}`); }
  }
}
