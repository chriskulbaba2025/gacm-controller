import "dotenv/config";
import path from "node:path";
import {trustedProofRoot} from "./trusted-storage.js";
import {readProjectAttachment,attachedBatchStorage,sameProjectRemote} from "./project-authority-registry.js";
import type {BatchPlan} from "./batch-coordinator.js";

export type ProjectKey = "prysm" | "gacm" | "sandbox" | "analytics";
export type GacmRepositoryRole = "GACM_GOVERNANCE" | "GACM_APPLICATION";

export interface ProjectConfig {
  key: ProjectKey;
  root: string;
  expectedRemote: string;
  proofRoot: string;
  executionRoot: string;
  authoritativeRef?: string;
  authoritativeSha?: string;
  allowDetachedHead?: boolean;
}

export type PrysmBindingName = "prysm" | "prysm_candidate_offline_test";

export interface PrysmBindingConfig {
  name: PrysmBindingName;
  root: string;
  expectedRemote: string;
  authoritativeRef: string;
  authoritativeSha: string;
  offlineReadOnly: boolean;
}

export interface GacmRepositoryConfig {
  role: GacmRepositoryRole;
  root: string;
  expectedRemote: string;
  authoritativeRef: string;
  authoritativeSha: string;
  authoritativeParentSha?: string;
  acceptedBoundary: "FOUNDATION_13_ACCEPTED";
}

export const GACM_REPOSITORIES: Record<GacmRepositoryRole, GacmRepositoryConfig> = {
  GACM_GOVERNANCE: {
    role: "GACM_GOVERNANCE",
    root: "C:\\Users\\kulba\\Desktop\\gacm-trial",
    expectedRemote: "https://github.com/chriskulbaba2025/gacm-trial.git",
    authoritativeRef: "governance/gacm-graph-foundation-13-repair-planning-20261004",
    authoritativeSha: "3904adb8c46e16e72880106faf13e5f967983afc",
    acceptedBoundary: "FOUNDATION_13_ACCEPTED"
  },
  GACM_APPLICATION: {
    role: "GACM_APPLICATION",
    root: "C:\\Users\\kulba\\Desktop\\gacm-qualification-sandbox",
    expectedRemote: "https://github.com/chriskulbaba2025/gacm-qualification-sandbox.git",
    authoritativeRef: "candidate/foundation13-graph-repair-planning-20261004",
    authoritativeSha: "df2ede96481f13905fe1dc9459a096cbebe329cc",
    authoritativeParentSha: "f20cf367e8611025ffa1cb5e698db37350537c2c",
    acceptedBoundary: "FOUNDATION_13_ACCEPTED"
  }
};

export const PROJECTS: Record<ProjectKey, ProjectConfig> = {
  prysm: {
    key: "prysm",
    root: "C:\\g\\p001",
    expectedRemote: "https://github.com/chriskulbaba2025/prysm-staging-isolated.git",
    authoritativeRef: "repair/prysm-staging-writer-20261115",
    authoritativeSha: "aeb5a82cee9e915cc8846739b6d16e90990f6871",
    allowDetachedHead: false,
    proofRoot: "C:\\Users\\kulba\\Downloads\\PRYSM-MCP-RUNS",
    executionRoot: "C:\\g\\p"
  },
  gacm: {
    key: "gacm",
    root: "C:\\Users\\kulba\\Desktop\\gacm-trial",
    expectedRemote: "https://github.com/chriskulbaba2025/gacm-trial.git",
    proofRoot: trustedProofRoot() ?? "C:\\Users\\kulba\\Downloads\\GACM-MCP-RUNS",
    executionRoot: "C:\\Users\\kulba\\Downloads\\GACM-MCP-EXECUTION-WORKSPACES"
  },
  sandbox: {
    key: "sandbox",
    root: "C:\\Users\\kulba\\Desktop\\telegram-control-sandbox",
    expectedRemote: "https://github.com/chriskulbaba2025/telegram-control-sandbox.git",
    proofRoot: "C:\\Users\\kulba\\Downloads\\TELEGRAM-CONTROL-SANDBOX-RUNS",
    executionRoot: "C:\\Users\\kulba\\Downloads\\TELEGRAM-CONTROL-SANDBOX-EXECUTION-WORKSPACES"
  },
  analytics: {
    key: "analytics",
    root: "C:\\Users\\kulba\\Desktop\\omnipressence-web-analytics",
    expectedRemote: "https://github.com/chriskulbaba2025/omnipressence-web-analytics.git",
    authoritativeRef: "acceptance/oa-mvp-006",
    authoritativeSha: "edf10d33e08cc5f1926c5f4cc4a92a5570753419",
    proofRoot: "C:\\Users\\kulba\\Downloads\\ANALYTICS-GACM-ONBOARD-001\\controller-runs",
    executionRoot: "C:\\Users\\kulba\\Downloads\\ANALYTICS-GACM-ONBOARD-001\\controller-workspaces"
  }
};

export const PRYSM_BINDINGS: Record<PrysmBindingName, PrysmBindingConfig> = {
  prysm: {
    name: "prysm",
    root: PROJECTS.prysm.root,
    expectedRemote: PROJECTS.prysm.expectedRemote,
    authoritativeRef: PROJECTS.prysm.authoritativeRef!,
    authoritativeSha: PROJECTS.prysm.authoritativeSha!,
    offlineReadOnly: false
  },
  prysm_candidate_offline_test: {
    name: "prysm_candidate_offline_test",
    root: "C:\\Users\\kulba\\Downloads\\PRYSM-STAGING-WRITER-REPAIR",
    expectedRemote: "https://github.com/chriskulbaba2025/prysm-staging-isolated.git",
    authoritativeRef: "repair/prysm-staging-writer-20261115",
    authoritativeSha: "24a1a82fb9a8a4ab48e819079b7eec8dc07f9c5a",
    offlineReadOnly: true
  }
};

export const CODEX_MODEL = process.env.PRYSM_GACM_CODEX_MODEL || "gpt-5.6-luna";
export const CONTROLLER_ROOT = process.env.PRYSM_GACM_CONTROLLER_ROOT || "C:\\Users\\kulba\\Desktop\\prysm-gacm-mcp";
export const CODEX_CLI_JS =
  process.env.PRYSM_GACM_CODEX_CLI_JS ||
  "C:\\Users\\kulba\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js";
export const WEBHOOK_URL = process.env.PRYSM_GACM_N8N_WEBHOOK_URL || "";

export function projectConfig(project: ProjectKey): ProjectConfig {
  return PROJECTS[project];
}

/** Resolve a registered project only at the signed sequential-batch boundary.
 * Legacy single-run/Telegram project scopes remain unchanged. */
export type BatchProjectConfig = Omit<ProjectConfig,"key"> & {key:string};
export function batchProjectConfig(project:string,plan?:BatchPlan):BatchProjectConfig {
  if(plan && plan.project!==project)throw Error("BATCH_PROJECT_ID_MISMATCH");
  if(Object.hasOwn(PROJECTS,project)){
    if(plan?.projectAttachmentDigest!==undefined)throw Error("BUILTIN_PROJECT_ATTACHMENT_OVERRIDE_DENIED");
    return projectConfig(project as ProjectKey);
  }
  const attached=readProjectAttachment(project);
  const r=attached.record;
  if(plan && (plan.projectAttachmentDigest!==attached.digest ||
    !sameProjectRemote(plan.repository,r.repository) || plan.businessDispatch!==undefined || plan.standingAuthority!==undefined))
    throw Error("ATTACHED_BATCH_AUTHORITY_MISMATCH");
  return {key:project,root:r.repositoryRoot,expectedRemote:r.repository,
    executionRoot:r.executionRoot,proofRoot:attachedBatchStorage().proof};
}

export function safeProjectPath(project: ProjectKey, relativePath: string): string {
  if (!relativePath || path.isAbsolute(relativePath)) {
    throw new Error("Path must be a non-empty relative path.");
  }
  const root = path.resolve(PROJECTS[project].root);
  const resolved = path.resolve(root, relativePath);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (resolved !== root && !resolved.startsWith(prefix)) {
    throw new Error("Path escapes the authorized project root.");
  }
  return resolved;
}
