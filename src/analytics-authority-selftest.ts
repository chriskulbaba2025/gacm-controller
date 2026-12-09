import assert from "node:assert/strict";
import { assertAcceptedAnalyticsSource } from "./analytics-authority.js";
import { projectConfig } from "./config.js";
import { handleCommand, type ControllerDeps } from "./telegram-controller.js";

const authority = projectConfig("analytics");
const valid = {
  root: authority.root,
  remote: authority.expectedRemote,
  branch: authority.authoritativeRef!,
  sha: authority.authoritativeSha!,
  dirty: false
};

assert.doesNotThrow(() => assertAcceptedAnalyticsSource(valid));

for (const [label, override] of [
  ["wrong repository", { remote: "https://github.com/example/wrong.git" }],
  ["wrong SHA", { sha: "0000000000000000000000000000000000000000" }],
  ["dirty source", { dirty: true }],
  ["incorrect workspace", { root: "C:\\wrong\\workspace" }]
] as const) {
  assert.throws(
    () => assertAcceptedAnalyticsSource({ ...valid, ...override }),
    Error,
    `${label} must be rejected`
  );
}

let publishCalls = 0;
const unauthorizedPublishDeps = {
  publishSandboxRun: async () => {
    publishCalls += 1;
    throw new Error("must not execute");
  }
} as unknown as ControllerDeps;
const unauthorizedPublish = await handleCommand(
  "publish analytics :: unauthorized",
  { updateOffset: 0, initialized: true },
  unauthorizedPublishDeps
);
assert.match(unauthorizedPublish.reply, /Format: publish sandbox/);
assert.equal(publishCalls, 0);

console.log(JSON.stringify({
  pass: true,
  positiveCases: 1,
  negativeCases: 5,
  exactAuthority: {
    repository: authority.expectedRemote,
    ref: authority.authoritativeRef,
    sha: authority.authoritativeSha
  },
  unauthorizedExecutionRejected: true
}, null, 2));
