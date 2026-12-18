import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
const tempRoot = await mkdtemp(path.join(os.tmpdir(), "gacm-integrated-launch-"));
const repositoryRoot = path.join(tempRoot, "source");
const bareRemote = path.join(tempRoot, "source.git");
const controllerRoot = path.join(tempRoot, "controller");
const proofRoot = path.join(tempRoot, "proof");
const executionRoot = path.join(tempRoot, "execution");
const proofPrefix = proofRoot;
const originalControllerRoot = process.env.PRYSM_GACM_CONTROLLER_ROOT;
let childPid: number | null = null;
let promptBytes = 0;

function inertSpawn(): ChildProcess {
  const script = [
    "const {spawn}=require('node:child_process');",
    // Only Windows terminates the entire tree using taskkill /T.
    process.platform === "win32" ? "spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});" : "",
    "process.stdin.on('data',b=>process.stdout.write('PROMPT_RECEIVED\\n'));",
    "setInterval(()=>{},1000);"
  ].join("");
  const child = spawn(process.execPath, ["-e", script], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  childPid = child.pid ?? null;
  child.stdin?.on("data", (chunk) => { promptBytes += Buffer.byteLength(String(chunk)); });
  return child;
}

function processExists(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

try {
  await mkdir(repositoryRoot, { recursive: true });
  await mkdir(controllerRoot, { recursive: true });
  await mkdir(proofRoot, { recursive: true });
  await mkdir(executionRoot, { recursive: true });
  execFileSync("git", ["init", "--bare", bareRemote], { stdio: "ignore" });
  await writeFile(path.join(repositoryRoot, "fixture.txt"), "isolated integrated launch fixture\n");
  execFileSync("git", ["init", "-b", "main"], { cwd: repositoryRoot, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Qualification Test"], { cwd: repositoryRoot, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "qualification@example.invalid"], { cwd: repositoryRoot, stdio: "ignore" });
  execFileSync("git", ["add", "fixture.txt"], { cwd: repositoryRoot, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "isolated test fixture"], { cwd: repositoryRoot, stdio: "ignore" });
  execFileSync("git", ["remote", "add", "origin", bareRemote], { cwd: repositoryRoot, stdio: "ignore" });
  execFileSync("git", ["push", "-u", "origin", "main"], { cwd: repositoryRoot, stdio: "ignore" });

  await writeFile(path.join(controllerRoot, "fixture.txt"), "clean controller identity fixture\n");
  execFileSync("git", ["init", "-b", "qualification-fixture"], { cwd: controllerRoot, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Qualification Test"], { cwd: controllerRoot, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "qualification@example.invalid"], { cwd: controllerRoot, stdio: "ignore" });
  execFileSync("git", ["add", "fixture.txt"], { cwd: controllerRoot, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "isolated controller identity fixture"], { cwd: controllerRoot, stdio: "ignore" });
  execFileSync("git", ["remote", "add", "origin", "https://github.com/chriskulbaba2025/gacm-controller.git"], { cwd: controllerRoot, stdio: "ignore" });

  // Set the controller root before importing config/core so the normal source
  // identity checks read this clean, temporary Git repository.
  process.env.PRYSM_GACM_CONTROLLER_ROOT = controllerRoot;
  const { PROJECTS } = await import("./config.js");
  const { startCodexRun, getStartCodexRunTestState } = await import("./core.js");
  const originalSandbox = { ...PROJECTS.sandbox };
  const originalGacmProofRoot = PROJECTS.gacm.proofRoot;

  PROJECTS.sandbox.root = repositoryRoot;
  PROJECTS.sandbox.expectedRemote = bareRemote;
  PROJECTS.sandbox.proofRoot = proofRoot;
  PROJECTS.sandbox.executionRoot = executionRoot;
  PROJECTS.gacm.proofRoot = path.join(tempRoot, "gacm-locks");

  const before = getStartCodexRunTestState();
  let errorText = "";
  try {
    await startCodexRun(
      "sandbox",
      "INERT ACCEPTANCE: this child must never receive this prompt.",
      "GACM-TELEGRAM-ACTIVATION-001-R1",
      undefined,
      undefined,
      {
        spawn: inertSpawn,
        persistRunStatus: async () => { throw new Error("INJECTED SQLITE PERSISTENCE FAILURE"); }
      }
    );
  } catch (error) {
    errorText = error instanceof Error ? error.message : String(error);
  }

  await new Promise((resolve) => setTimeout(resolve, 1000));
  const after = getStartCodexRunTestState();
  const childAlive = childPid === null ? false : processExists(childPid);

  assert.match(errorText, /Codex prompt withheld because SQLite persistence failed/);
  assert.equal(promptBytes, 0, "prompt must not reach inert child");
  assert.equal(childAlive, false, "inert child must be terminated");
  assert.deepEqual(after, before, "active run/process registration must clear");

  console.log(JSON.stringify({
    pass: true,
    errorText,
    childPid,
    childAlive,
    promptBytes,
    activeBefore: before,
    activeAfter: after,
    proofPrefix,
    falsePass: true
  }, null, 2));
} finally {
  if (originalControllerRoot === undefined) delete process.env.PRYSM_GACM_CONTROLLER_ROOT;
  else process.env.PRYSM_GACM_CONTROLLER_ROOT = originalControllerRoot;
  await rm(tempRoot, { recursive: true, force: true });
}
