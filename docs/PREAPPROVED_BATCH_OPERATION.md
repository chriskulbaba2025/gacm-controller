# GACM pre-approved sequential batches — candidate runtime

**Status:** isolated feature branch only. Existing Windows controller is unchanged until explicitly reconciled and installed. Production, release, and existing Telegram operations are not altered.

## Native components
- `src/batch-coordinator.ts` — durable decision loop, bounded repair, exact independent receipts, replay HOLD.
- `src/batch-live.ts` — signed Ed25519 approval verification, shared batch worktree, Codex Luna Medium, actual Git changed surfaces, independent check contracts, accepted-tranche revalidation.
- `src/execution-lock.ts` — one global cross-process lock, shared with the existing single-run Codex launcher.
- `src/batch-action-gate.ts` — per-action machine ALLOW/DENY against a frozen GACM execution recipe digest.
- `src/index.ts` — opt-in `run_approved_batch` and `batch_status`, separate from existing commands.

## Configuration (no secrets in Git)
- `GACM_BATCH_APPROVER_PUBLIC_KEY`: PEM Ed25519 public key. The corresponding private key stays with the human operator, never Codex.
- `GACM_BATCH_APPROVAL_DIR`: directory outside repository/workspace containing an authenticated signed record `<approval.authorityRecord>.json`.
- `GACM_BATCH_CONTRACT_DIR`: directory outside the workspace with each tranche's independent verifier contract `<tranche.id>.json`, content digest bound in the frozen envelope.
- `GACM_BATCH_RECIPE_DIR`: directory outside the workspace with each tranche's frozen `GACM_EXECUTION_RECIPE_V1` `<tranche.id>.json`; SHA-256 must match `executionRecipeDigest` in the signed envelope. The two-step recipe must explicitly allow `CODEX_EXECUTE` via `codex-cli`, then `INDEPENDENT_VERIFY` via `gacm-local-verifier`, with exact action/parameter constraints.
- Reuse the configured Codex CLI and existing controller project paths. Confirm the installed CLI reports `Logged in using ChatGPT`; API-key login is rejected.

The canonical approval record is Ed25519-signed UTF-8 canonical JSON of fields `schema`, `status`, `batchId`, `authorityId`, `approverId`, `frozenDigest`, `expiresAt`, excluding its `signature` base64 field. `schema` = `GACM_SIGNED_BATCH_APPROVAL_V1`; `status` must equal `APPROVED`. Tampering, expiry, deletion or revocation fails closed.

### Local Codex execution

For a new unsigned, attached, zero-spend local Codex draft, omit both duration fields and leave the approval digest empty. Native preparation freezes `"maxDurationSeconds":"UNTIL_OUTCOME_V1"` before independent review. An explicit marker is also valid. A session duration conflicts with this policy. A previously prepared numeric plan needs a fresh preparation and review before new local signing. Never edit or re-sign an existing grant. Never reset counters when preparing a successor.

The worker runs without a batch deadline, a session timer or a silence cutoff. Status reports `deadline: null`. Completion still requires independent verification and revalidation of accepted work. Failed repairs, exhausted attempts, sign-in requirements, unknown effects, scope or authority drift and cost violations still stop progress. Only confirmed and reconciled recovery may proceed where required. Probe, dependency and verifier limits still apply to their own operations.

The owner prompt displays the verified readiness expiry. The signer reuses it for the approval unless the owner specifies an earlier UTC value with `-ApprovalExpiresAtUtc`. The original strict 1,800-second admission buffer applies. No renewal occurs automatically. Expiry or revocation blocks further authorized actions, verification and acceptance at the existing gates. It does not schedule a process kill. A completed process alone cannot approve its result.

### Previously signed numeric plans and other execution types

Existing numeric approvals keep their signed limits. Business dispatch, standing authority, deterministic identity checks and paid plans cannot select the new policy.

The frozen batch duration may be at most `28,800` seconds (8 hours). The signed approval's `expiresAt` must be later than dispatch plus the complete frozen batch duration **and a 1,800-second signing/startup buffer**. The buffer does not increase the frozen execution budget. The common signer computes it after the owner's prompt and final launch recheck, adding a 300-second handoff margin to computed expiry. The native verifier enforces the same strict minimum at dispatch; the margin does not expand the execution budget. The native controller rechecks the exact signed authorization after executable readiness under its existing execution lock and uses that admission instant as the batch clock. A refused initial approval creates no batch proof or execution attempt. Existing proof is retained without replay. An approval that expires within this interval is rejected before execution. `maxSessionDurationSeconds` is a separate per-Codex-session timeout and defaults to the existing 900 seconds when omitted.

Independent verifier contract example:

```json
{
  "schema": "GACM_BATCH_VERIFIER_V1",
  "checks": [
    {"id": "typecheck", "executable": "npm", "args": ["run", "typecheck"], "timeoutSeconds": 120},
    {"id": "tests", "executable": "npm", "args": ["test", "--", "--runInBand"], "timeoutSeconds": 300}
  ]
}
```

Contracts are only examples; the operator must approve project-specific tests and browser/runtime gates. Invalid or missing contract digest stops. The controller does not infer missing tests or downgrade incomplete proof to PASS.

## Native operator command — one batch, no tranche-by-tranche prompts

After confirming the local **installed** controller's exact source and preserving its active/dirty state, use the existing controller code; do not create or start a second controller. Put the approved plan and independent contracts **outside** the worktree. Never copy private approval keys into Git, Downloads proof, or Codex's workspace.

Set `GACM_BATCH_APPROVAL_DIR`, `GACM_BATCH_APPROVER_PUBLIC_KEY`, `GACM_BATCH_CONTRACT_DIR` and `GACM_BATCH_RECIPE_DIR` in the trusted operator process environment. Only signed human authorization permits execution. Invalid, absent or expired approval is HOLD. In the **verified controller worktree**, run:

```powershell
npm run batch:run -- "C:\\Path\\To\\approved-batch.json"
npm run batch:status -- gacm MY-BATCH-ID
```

The first command stays active through all approved tranches, automatically repairs within frozen limits, and produces one terminal status. For example, a failed audit triggers an authorized retry; it does **not** request a new ChatGPT turn. The CLI returns nonzero for HOLD/FAIL and never self-grants new tranches. Status is written to the existing proof root under `BATCH-<batchId>`.

The optional MCP commands `run_approved_batch` and `batch_status` expose the same engine when the authorized MCP connection is available. Ordinary chat is **not** the unattended execution host. This code does not automatically install or restart the local Windows process.

**Acceptance boundary:** GitHub Actions verifies TypeScript and a signed three-tranche local-Git sandbox with a simulated Codex CLI on both Windows and Linux. A genuine authenticated Codex run and all project-specific browser/provider acceptance remain UNVERIFIED until performed on the exact installed candidate.

## Required acceptance before any operational reliance
1. Exact Windows installed-source and dirty-worktree reconciliation, preserving active controller and work.
2. Machine-checkable **per-action GACM execution recipe authorization** is connected in candidate source but still requires independent installed-controller verification; do not rely on operational execution until accepted.
3. Check typed and focused CI on exact branch SHA. Run a sandbox three-tranche batch with one intentional failed audit and automatic successful repair, with no paid models or production.
4. Test actual Codex launch, approval authenticity/revocation, same worktree and candidate digests, negative scope/model/production gates, shutdown/restart, independent browser checks where required.
5. Enable separately and preserve rollback only after independent exact-candidate acceptance.

No feature-branch CI or coordinator selftest proves live installed Windows behavior. **No production, push, merge or deployment is authorized by a batch envelope.**

## Reconciled installed-controller identity

The observed Windows controller runs branch `c1/status-integrity-20261014` at commit `076db8cc67c36d04804ad9563524ad6e3d825156`. This branch **diverged** from the main-based candidate. Never replace it with `e55f532133d7d83b130fb5240c428bea5dc34429`.

This integration branch is based on the exact C1 commit and retains C1's status-integrity, SQLite persistence, Telegram and progress protections. Only the shared execution lock and model effort, worktree physical path canonicalization, native batch commands and opt-in batch MCP are integrated. Existing running controller remains unchanged until verified Windows activation and restart authorization. No commit, push, merge, deployment or production writes are granted by any future batch envelope.

**Activation gate:** local original C1 HEAD and branch match; clean and no active run; candidate exact Git SHA and CI verify; controller source, Node, dependencies and Codex subscription login verified; changes staged safely; original branch remains intact; no partial install on HOLD. Real model calls only when explicitly authorized and bounded.

## Launch checklist
New one-shot signatures and fresh dispatch require the executable launch qualification defined in OPERATIONAL-RELIABILITY.md. Use the existing signer and native runner, not an alternate launcher. A missing or stale qualification is a pre-launch HOLD, never permission to replay or consume a builder attempt. Standing read-only invocation uses its already signed baseline verifier checks. Legacy public single-run launches must enter through an exact registered native plan.

### Deterministic unsigned preparation (attached local plans)

The existing native batch CLI now supports the preparation verb. Provide an absolute input directory containing draft-plan.json, preparation-settings.json (timeoutSeconds), launch-verifier.mjs, and contracts/<tranche-id>.json and recipes/<tranche-id>.json for every tranche. The draft must already specify the objective, criteria, workspace binding, reviewed verifier input policy, objective-family budget, and attached scope; missing authority is never invented. If the draft omits `model`, `reasoningEffort` and `executorPolicy` together, preparation freezes the default model policy below; naming any of them keeps exactly what the draft says. The trusted host environment selects the protected authority root. Preparation stages exact plan, policy, review schema, contract, recipe and verifier bytes in a new directory outside that root, with a preparation-only receipt. Existing batch identities or conflicting registered artifacts are refused. Before exposing the staged artifacts for independent AI review, preparation checks the frozen candidate digest and invokes the existing native verifier-integrity admission gate against every exact staged contract, then rechecks the candidate digest. Any gate failure refuses preparation and removes the temporary output; no reviewable output or receipt is published. The successful unsigned preparation receipt records `verifierIntegrity` with status, source SHA and candidate digest. This checks deterministic eligibility, not actual verifier execution or product acceptance. The staged receipt is not readiness, registration, an owner signature or execution permission. The existing independent readiness review, protected registration, executable launch qualification and repeated owner admission remain mandatory. No paid model call is required for preparation.

### Default model policy

An unsigned draft that names no model starts every tranche on `gpt-6.2-sol` (medium). After the first independent check failure that is a product defect, the remaining attempts for that tranche use `gpt-6.3-astra` (medium). With `maxAttempts: 3` that is one Sol attempt and at most two Astra attempts, then HOLD for the owner. The next tranche starts on Sol again.

- Give each tranche `maxAttempts: 3` and set `maxExecutions` and the objective budget high enough to use them. A plan whose tranches all allow one attempt gets no Astra step.
- Both models are part of the frozen digest. The signing prompt names both, and preflight stops if the installed Codex lacks either one.
- Usage limits, sign-in, sandbox, scope and verifier problems still stop the batch without moving to Astra.
- Charter's own repositories remain outside the product model policy. The only prospective non-default exception is an explicitly approved, zero-external-spend, canonically prepared local `charter-maintenance` attachment for `chriskulbaba2025/gacm-controller`, using an explicit `gpt-6.2-sol` Medium policy with no escalation. Reviewed inputs, exact binding, native readiness and the one-shot owner signature and launch gates still apply. Activate only with the approved governance pin. Historical Luna validation, other Charter repository restrictions, standing work and Business MCP are unchanged.
- Signed plans and drafts that name a model are unchanged. Codex helper agents are now switched off in every builder run, which enforces `permitsSubagents: false`.
