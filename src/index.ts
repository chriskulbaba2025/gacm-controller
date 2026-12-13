import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod/v4";
import { runApprovedBatch, verifyBatchApproval, inspectAttachedBatchProject } from "./batch-live.js";
import { batchProjectConfig } from "./config.js";
import { assertPlan, frozenDigest, type BatchPlan } from "./batch-coordinator.js";
import { loadBoundBatchState } from "./batch-proof.js";
import { configuredBusinessTransport, verifyBusinessTicket } from "./business-dispatch.js";
import {
  cancelCodexRun,
  configuredModel,
  getCodexTail,
  getGitDiff,
  getProjectStatus,
  readProjectFile,
  sendManualNotification,
  startCodexRun,
  webhookState
} from "./core.js";

const ProjectSchema = z.enum(["prysm", "gacm", "sandbox", "analytics"]);
const activeBatches = new Map<string, string>();
const batchErrors = new Map<string, string>();

function asText(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }]
  };
}

function asError(error: unknown) {
  return {
    content: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }],
    isError: true
  };
}

function createServer(): McpServer {
  const server = new McpServer(
    { name: "prysm-gacm-governed-execution", version: "0.1.0" },
    {
      instructions:
        "Use only for governed built-in projects or owner-attached signed local batches. Production is read-only. " +
        "Do not broaden project, model, tranche, or scope. One Codex run at a time."
    }
  );

  server.registerTool(
    "project_status",
    {
      description: "Return exact Git identity and dirty state for the authorized PRYSM or GACM repo.",
      inputSchema: z.object({ project: ProjectSchema })
    },
    async ({ project }) => {
      try { return asText(await getProjectStatus(project)); }
      catch (error) { return asError(error); }
    }
  );

  server.registerTool(
    "read_project_file",
    {
      description: "Read one text file inside the authorized PRYSM or GACM repo. Absolute paths and path escapes are rejected.",
      inputSchema: z.object({
        project: ProjectSchema,
        relativePath: z.string().min(1),
        maxBytes: z.number().int().positive().max(500_000).optional()
      })
    },
    async ({ project, relativePath, maxBytes }) => {
      try { return asText(await readProjectFile(project, relativePath, maxBytes)); }
      catch (error) { return asError(error); }
    }
  );

  server.registerTool(
    "git_diff",
    {
      description: "Return the current unstaged or staged diff from the authorized repo without changing it.",
      inputSchema: z.object({
        project: ProjectSchema,
        staged: z.boolean().optional().default(false)
      })
    },
    async ({ project, staged }) => {
      try {
        return {
          content: [{ type: "text" as const, text: await getGitDiff(project, staged) || "(no diff)" }]
        };
      } catch (error) {
        return asError(error);
      }
    }
  );

  server.registerTool(
    "run_codex",
    {
      description:
        "Start one governed Codex repair/update run in PRYSM, GACM, or Analytics. " +
        "Uses the fixed configured model, workspace-write sandbox, no shell network, no commit/push/deploy, and a dedicated proof folder.",
      inputSchema: z.object({
        project: ProjectSchema,
        tranche: z.string().min(1).max(120),
        objective: z.string().min(1).max(12_000),
        gacmRole: z.enum(["GACM_GOVERNANCE", "GACM_APPLICATION"]).optional(),
        prysmBranch: z.string().min(1).max(240).optional(),
        prysmSha: z.string().regex(/^[0-9a-f]{40}$/i).optional(),
        prysmBinding: z.enum(["prysm", "prysm_candidate_offline_test"]).optional()
      })
    },
    async ({ project, tranche, objective, gacmRole, prysmBranch, prysmSha, prysmBinding }) => {
      try {
        if ((prysmBranch && !prysmSha) || (!prysmBranch && prysmSha)) {
          throw new Error("PRYSM branch and full SHA must be supplied together.");
        }
        return asText(await startCodexRun(project, objective, tranche, gacmRole, project === "prysm" ? { binding: prysmBinding, branch: prysmBranch!, sha: prysmSha! } : undefined));
      }
      catch (error) { return asError(error); }
    }
  );

  server.registerTool(
    "codex_status",
    {
      description: "Return persisted status plus bounded stdout/stderr/final-message tails for a governed Codex run.",
      inputSchema: z.object({
        runId: z.string().min(1),
        maxChars: z.number().int().positive().max(50_000).optional()
      })
    },
    async ({ runId, maxChars }) => {
      try { return asText(await getCodexTail(runId, maxChars)); }
      catch (error) { return asError(error); }
    }
  );

  server.registerTool(
    "cancel_codex",
    {
      description: "Cancel the single active governed Codex run. Does not affect unrelated processes.",
      inputSchema: z.object({ runId: z.string().min(1) })
    },
    async ({ runId }) => {
      try { return asText(await cancelCodexRun(runId)); }
      catch (error) { return asError(error); }
    }
  );

  server.registerTool(
    "notification_status",
    {
      description: "Report whether the n8n/Telegram webhook environment variable is configured.",
      inputSchema: z.object({})
    },
    async () => asText({ ...webhookState(), model: configuredModel() })
  );

  server.registerTool(
    "send_notification",
    {
      description: "Send a generic Telegram alert only when a workflow errors or is waiting for the user. This alert layer is not restricted to PRYSM/GACM.",
      inputSchema: z.object({
        context: z.string().min(1).max(160),
        event: z.enum(["ERROR", "WAITING_FOR_USER"]),
        message: z.string().min(1).max(2_000)
      })
    },
    async ({ context, event, message }) => {
      try { return asText(await sendManualNotification(context, event, message)); }
      catch (error) { return asError(error); }
    }
  );

  server.registerTool(
    "run_approved_batch",
    {
      description: "Launch a signed, frozen, zero-substitution autonomous batch. Independent owner-attached zero-spend projects may run concurrently; conflicting resources remain locked. Poll batch_status for terminal acceptance.",
      inputSchema: z.object({ plan: z.unknown(), dispatchAssertion: z.unknown().optional() })
    },
    async ({ plan: raw, dispatchAssertion }) => {
      try {
        const plan = raw as BatchPlan;
        if (!plan || typeof plan.batchId !== "string" || typeof plan.project !== "string") throw new Error("INVALID_BATCH_ENVELOPE");
        assertPlan(plan);
        batchProjectConfig(plan.project,plan);
        const digest = frozenDigest(plan);
        const approval = await verifyBatchApproval(plan, digest);
        if (approval.status !== "PASS" || approval.authorityId !== plan.approval.authorityRecord) throw new Error("BATCH_HUMAN_APPROVAL_NOT_VERIFIED");
        if(plan.businessDispatch!==undefined||dispatchAssertion!==undefined)verifyBusinessTicket(plan,dispatchAssertion,await configuredBusinessTransport());
        if (activeBatches.has(plan.batchId)) throw new Error("BATCH_ALREADY_RUNNING");
        const statusKey = plan.project + ":" + plan.batchId;
        activeBatches.set(plan.batchId, plan.project); batchErrors.delete(statusKey);
        void runApprovedBatch(plan,dispatchAssertion).catch((error) => batchErrors.set(statusKey, String(error))).finally(() => activeBatches.delete(plan.batchId));
        return asText({ batchId: plan.batchId, state: "START_REQUESTED", approval: "VERIFIED", note: "Poll batch_status; request acknowledgement is not acceptance." });
      } catch (error) { return asError(error); }
    }
  );

  server.registerTool(
    "batch_status",
    {
      description: "Read durable autonomous batch state and terminal evidence references.",
      inputSchema: z.object({ project: z.string().regex(/^[a-z][a-z0-9-]{2,63}$/), batchId: z.string().regex(/^[A-Za-z0-9._-]{3,120}$/) })
    },
    async ({ project, batchId }) => {
      try {
        const stored = await loadBoundBatchState(project,batchId);
        return asText({ batchId, active: activeBatches.get(batchId) === project, state: stored ?? "NOT_FOUND", error: batchErrors.get(project + ":" + batchId) ?? null });
      } catch (error) { return asError(error); }
    }
  );

  server.registerTool(
    "attached_project_status",
    {
      description: "Resolve an owner-attached project and current remote branch/SHA for a signed local batch. Read-only; never grants execution.",
      inputSchema: z.object({project: z.string().regex(/^[a-z][a-z0-9-]{2,63}$/), branch: z.string().min(1).max(240).optional()})
    },
    async ({project,branch}) => {
      try { return asText(await inspectAttachedBatchProject(project,branch)); }
      catch(error) { return asError(error); }
    }
  );
  return server;
}

void serveStdio(createServer);
console.error("PRYSM/GACM governed MCP listening on stdio");
