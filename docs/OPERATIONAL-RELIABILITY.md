# Operational reliability boundary

This tranche keeps the controller fail-closed at the executor boundary.

- Readiness checks proof-root write capability and, when `package-lock.json` is present, verify either workspace-local `node_modules` package identities against `package.json`/`package-lock.json` or an isolated offline dependency stage whose `lockfile.sha256` matches the candidate lockfile.
- Optional MCP startup failure is classified separately from required external identity failure. It never grants authority or bypasses a required identity check.
- Executor completion is accepted only from an exact `RESULT:` field. Narrative mentions of `HOLD` do not convert a genuine `READY_FOR_INDEPENDENT_VERIFICATION` result; nonzero exit, missing result, `HOLD`, `BLOCKED`, and `FAIL` remain blocked.
- Executor recovery reconciles the exact in-flight effect before retry. An unresolved effect remains `HOLD`; accepted work and counters are not replayed or reset.
- Product scheduling preserves priority, the global lock, terminal states, duplicate-dispatch prevention, shared blockers, and product-only blockers under explicit operator policy.

This is source-level readiness evidence only. Independent verification, runtime identity, provider authentication, and product acceptance remain outside this tranche.

## Deterministic recovery and local scheduling
- Test environments must be isolated and the baseline verifier runnable before dispatch. A missing dependency, inaccessible proof destination or harness failure is a readiness/verification blocker, not evidence of application failure. Do not spend a repair attempt merely to diagnose an unavailable verifier.
- A dependency-free Node fixture (or non-Node tree without npm files) has no npm dependency-staging prerequisite. A declared dependency requires a matching lockfile and actual workspace-installed identity. Unsupported dependency layouts fail closed. Required external identity remains unavailable until a native trusted receipt mechanism supplies proof.
- Local operator command: `node --import tsx src/batch-cli.ts schedule-next <absolute-schedule.json>`. The JSON contains exactly three absolute existing signed plan paths in `plans`. No authorization is manufactured. Only attached, zero-provider-spend PRYSM (production-prysm), GENSEN Voice (gensen-voice) and EMANATE (emanate) plans are eligible. One fresh native dispatch at most per invocation; existing proofs are not replayed. A new invocation must inspect actual prior status. Default HOLD classification is shared. Product-only continuation requires explicit operator policy and exact prior batch ID, frozen digest and HOLD reason. Operators must establish isolation before using that policy. No unattended queue, no paid or release dispatch.
- The native lock is acquired by the existing runner, not a second scheduler. A proof existence guard inside the lock prevents stale eligibility from restarting an existing batch. All existing signed identity, currentness, preflight and acceptance checks remain authoritative.
- Rollback: the installed controller is untouched. Preserve both historical HOLD proofs and the corrected candidate; no activation until independent regression and exact runtime approval.

- The controller checks the unique approved verifier executable(s) with version probes before consuming a model attempt. Test fixture isolation and baseline verification remain operator preflight responsibilities where a verifier depends on candidate-specific data. Native spawn failures, killed processes and timeouts are evidence-bearing verifier infrastructure HOLD, not code-repair failures. An actual test process's ordinary nonzero exit still fails acceptance.
- Local snapshot equality cannot settle a paid or business-dispatch side effect. Those recovery paths remain HOLD until authoritative external effect/cost reconciliation exists.
