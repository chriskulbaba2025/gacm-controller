import {useTestRepositories} from "./selftest-repositories.js";
import assert from "node:assert/strict";
import { PROJECTS } from "./config.js";
import { assertNamedCleanGitIdentity, assertAcceptedPrysmRun, assertPrysmAuthorityStatus, getProjectStatus, readGitIdentityAtRoot } from "./core.js";

async function verify() {
  assert.equal(PROJECTS.prysm.authoritativeSha, "aeb5a82cee9e915cc8846739b6d16e90990f6871");
  useTestRepositories("prysm");
  const cfg = PROJECTS.prysm;

  const expected = cfg.authoritativeSha!;
  assert.equal(cfg.authoritativeRef, "repair/prysm-staging-writer-20261115");

  const status = await getProjectStatus("prysm");
  const identity = await readGitIdentityAtRoot(cfg.root);
  assertNamedCleanGitIdentity(identity, "PRYSM launcher source");
  assert.equal(identity.branch, "repair/prysm-staging-writer-20261115");
  assert.equal(identity.sha, expected);
  assert.equal(identity.porcelain, "");
  assert.equal(status.sha, expected);
  assert.equal(status.branch, cfg.authoritativeRef);
  assert.equal(status.dirty, false);
  assert.equal(status.remote.replace(/\.git$/, ""), cfg.expectedRemote.replace(/\.git$/, ""));

  const authorized = { branch: cfg.authoritativeRef!, sha: expected };
  assert.doesNotThrow(() => assertAcceptedPrysmRun(authorized, status));
  assert.throws(() => assertAcceptedPrysmRun({ ...authorized, sha: "0ad1f183d86a0f4b6c066a9ef8f3c96bb8350813" }, status), /accepted authority/);
  assert.throws(() => assertAcceptedPrysmRun({ ...authorized, branch: "repair/unapproved" }, status), /accepted authority/);
  assert.throws(() => assertAcceptedPrysmRun(authorized, { ...status, dirty: true }), /dirty/);
  assert.throws(() => assertAcceptedPrysmRun(authorized, { ...status, branch: "" }), /exact named staging branch/);
  assert.throws(() => assertAcceptedPrysmRun(authorized, { ...status, remote: "https://github.com/other/repo.git" }), /origin/);

  assert.throws(() => assertNamedCleanGitIdentity({ ...identity, branch: "" }, "PRYSM launcher source"), /detached HEAD/);
  assert.throws(() => assertNamedCleanGitIdentity({ ...identity, sha: "not-a-sha" }, "PRYSM launcher source"), /missing or invalid HEAD SHA/);
  assert.throws(() => assertNamedCleanGitIdentity({ ...identity, porcelain: " M unrelated.txt" }, "PRYSM launcher source"), /dirty worktree/);
  assert.throws(() => assertNamedCleanGitIdentity({ ...identity, configuredRoot: "C:\\wrong", observedRoot: identity.observedRoot }, "PRYSM launcher source"), /configured root differs/);

  // Preserve the older main predicate coverage, under the newer exact named authority.
  assert.doesNotThrow(() => assertPrysmAuthorityStatus(status));
  assert.throws(() => assertPrysmAuthorityStatus({ ...status, remote: "https://github.com/example/old.git" }), /origin/);
  assert.throws(() => assertPrysmAuthorityStatus({ ...status, branch: "old-dirty-branch" }), /exact named staging branch/);
  assert.throws(() => assertPrysmAuthorityStatus({ ...status, branch: "" }), /exact named staging branch/);
  assert.throws(() => assertPrysmAuthorityStatus({ ...status, sha: "c0460142224fd6f9cfd8262dd8816aa6ccd89ac7" }), /requires SHA/);
  assert.throws(() => assertPrysmAuthorityStatus({ ...status, dirty: true }), /dirty/);
  console.log("PRYSM AUTHORITY CHECK PASS");
}

verify().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
