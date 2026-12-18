import {useTestRepositories} from "./selftest-repositories.js";
import assert from "node:assert/strict";
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import {
  assertAcceptedPrysmRun,
  getProjectStatus,
  getStartCodexRunTestState,
  startCodexRun,
  type RepoStatus
} from "./core.js";
import { PRYSM_BINDINGS } from "./config.js";

assert.equal(PRYSM_BINDINGS.prysm.root.toLowerCase(), "c:\\g\\p001");
useTestRepositories("prysm","candidate");
const normal = await getProjectStatus("prysm");
assert.equal(normal.root.toLowerCase(), PRYSM_BINDINGS.prysm.root.toLowerCase());
assert.equal(normal.branch, PRYSM_BINDINGS.prysm.authoritativeRef);
assert.equal(normal.sha, PRYSM_BINDINGS.prysm.authoritativeSha);
assert.equal(normal.dirty, false);
assertAcceptedPrysmRun({ branch: normal.branch, sha: normal.sha }, normal);

const candidate = await (async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const run = promisify(execFile);
  const root = PRYSM_BINDINGS.prysm_candidate_offline_test.root;
  const [topLevel, remote, branch, sha, porcelain] = await Promise.all([
    run("git", ["-C", root, "rev-parse", "--show-toplevel"]),
    run("git", ["-C", root, "remote", "get-url", "origin"]),
    run("git", ["-C", root, "branch", "--show-current"]),
    run("git", ["-C", root, "rev-parse", "HEAD"]),
    run("git", ["-C", root, "status", "--porcelain=v1"])
  ]);
  const status: RepoStatus = {
    project: "prysm",
    root,
    topLevel: String(topLevel.stdout).trim(),
    remote: String(remote.stdout).trim(),
    expectedRemote: PRYSM_BINDINGS.prysm_candidate_offline_test.expectedRemote,
    remoteParity: true,
    branch: String(branch.stdout).trim(),
    sha: String(sha.stdout).trim(),
    dirty: Boolean(String(porcelain.stdout).trim()),
    porcelain: String(porcelain.stdout).trim(),
    authoritativeRef: PRYSM_BINDINGS.prysm_candidate_offline_test.authoritativeRef,
    authoritativeSha: PRYSM_BINDINGS.prysm_candidate_offline_test.authoritativeSha
  };
  return status;
})();

assertAcceptedPrysmRun({
  binding: "prysm_candidate_offline_test",
  branch: PRYSM_BINDINGS.prysm_candidate_offline_test.authoritativeRef,
  sha: PRYSM_BINDINGS.prysm_candidate_offline_test.authoritativeSha
}, candidate);

assert.throws(() => assertAcceptedPrysmRun({
  binding: "prysm_candidate_offline_test",
  branch: candidate.branch,
  sha: "0000000000000000000000000000000000000000"
}, candidate), /accepted authority/);
assert.throws(() => assertAcceptedPrysmRun({
  binding: "prysm_candidate_offline_test",
  branch: candidate.branch,
  sha: candidate.sha
}, { ...candidate, root: normal.root }), /requires workspace root/);
assert.throws(() => assertAcceptedPrysmRun({
  binding: "prysm_candidate_offline_test",
  branch: candidate.branch,
  sha: candidate.sha
}, { ...candidate, branch: "" }), /detached HEAD/);
assert.throws(() => assertAcceptedPrysmRun({
  binding: "prysm_candidate_offline_test",
  branch: candidate.branch,
  sha: candidate.sha
}, { ...candidate, dirty: true }), /clean tree/);

let launchCwd = "";
let launchArgs: string[] = [];
function inertChild(_file: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  launchCwd = typeof options.cwd === "string" ? options.cwd : "";
  launchArgs = [...args];
  return spawn(process.execPath, ["-e", "process.stdin.on('data',()=>process.exit(0))"], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"]
  });
}

const before = getStartCodexRunTestState();
const launched = await startCodexRun(
  "prysm",
  "INERT CANDIDATE BINDING SEAM CHECK; do not run candidate tests.",
  "PRYSM-CANDIDATE-OFFLINE-BINDING-SELFTEST",
  undefined,
  {
    binding: "prysm_candidate_offline_test",
    branch: PRYSM_BINDINGS.prysm_candidate_offline_test.authoritativeRef,
    sha: PRYSM_BINDINGS.prysm_candidate_offline_test.authoritativeSha
  },
  {
    spawn: inertChild,
    persistRunStatus: async () => {}
  }
);

for (let attempt = 0; attempt < 50 && getStartCodexRunTestState().activeProcessCount !== 0; attempt++) {
  await new Promise((resolve) => setTimeout(resolve, 20));
}
const after = getStartCodexRunTestState();
assert.equal(launched.workspaceBinding?.workspacePath.toLowerCase(), PRYSM_BINDINGS.prysm_candidate_offline_test.root.toLowerCase());
assert.equal(launched.workspaceAuthority?.authoritativeSha, PRYSM_BINDINGS.prysm_candidate_offline_test.authoritativeSha);
assert.equal(launchCwd.toLowerCase(), PRYSM_BINDINGS.prysm_candidate_offline_test.root.toLowerCase());
assert.ok(launchArgs.includes("read-only"));
assert.deepEqual(after, before);

console.log(JSON.stringify({
  pass: true,
  normalRoot: normal.root,
  candidateRoot: candidate.root,
  candidateSha: candidate.sha,
  inertLaunchReached: true,
  sandbox: "read-only",
  wrongShaRejected: true,
  wrongRootRejected: true,
  detachedRejected: true,
  dirtyRejected: true,
  activeBefore: before,
  activeAfter: after
}, null, 2));
