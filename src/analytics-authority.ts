import { projectConfig } from "./config.js";

export interface AnalyticsSourceStatus {
  root: string;
  remote: string;
  branch: string;
  sha: string;
  dirty: boolean;
}

function normalizePath(value: string): string {
  return value.trim().replaceAll("/", "\\").replace(/[\\]+$/g, "").toLowerCase();
}

function normalizeRemote(value: string): string {
  return value.trim().replace(/\.git$/i, "").replace(/\/$/, "").toLowerCase();
}

export function assertAcceptedAnalyticsSource(status: AnalyticsSourceStatus): void {
  const authority = projectConfig("analytics");

  if (normalizePath(status.root) !== normalizePath(authority.root)) {
    throw new Error("Analytics source workspace does not match the authorized repository root.");
  }
  if (normalizeRemote(status.remote) !== normalizeRemote(authority.expectedRemote)) {
    throw new Error("Analytics source remote does not match the authorized repository.");
  }
  if (status.branch !== authority.authoritativeRef) {
    throw new Error("Analytics source branch does not match the authorized reference.");
  }
  if (status.sha !== authority.authoritativeSha) {
    throw new Error("Analytics source SHA does not match the authorized pinned SHA.");
  }
  if (status.dirty) {
    throw new Error("Analytics source checkout is dirty; no governed run can launch.");
  }
}
