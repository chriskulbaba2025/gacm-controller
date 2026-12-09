# GACM standing workflow authority V1 - local candidate

Status: OWNER-AUTHORIZED DEVELOPMENT / LOCAL CANDIDATE. No standing grant, hosted configuration or operational activation is implied.

## Authority boundary
Preserve the accepted Charter one-shot batch approval contract. Add a distinct GACM_SIGNED_STANDING_WORKFLOW_V1 owner signature for an exact workflow, valid until revoked or materially changed. This is an additive proposed contract pending exact-candidate release acceptance; it does not reinterpret an existing expiring signature.

A standing signature covers all frozen workflow fields except the invocation batch ID and its per-invocation approval wrapper. The signed record includes its authority ID, approver, workflow digest, issue time and fixed invocation ceiling. The scope includes principal ID, governance commit/digest, repository/ref/SHA, existing workspace binding and candidate digest, objectives, recipes, independent verifier contracts, model, time, expenditure and mutation restrictions. Changing any scope field requires a fresh owner decision. No wildcard or unsigned expansion.

## Initial bounded profile
Only the already-established Business MCP owner and PRYSM read-only profile are supported in this first candidate. Two sequential Luna Medium executions, one attempt each, 0 additional provider spend, max one hour per invocation, max ten minutes per model command, all source changes forbidden, no production, deployment, push, publish or subagents. A deliberately conservative ceiling of one requested invocation per UTC day is signed; no automatic scheduling or recurring execution is enabled. Other team identities/projects and write-enabled workflows require separate policy and operational verification.

Each invocation receives a deterministic date-bound batch ID and its own frozen digest and proof directory. The existing authenticated WorkOS Business MCP path must issue a fresh short-lived dispatch assertion; the existing local transport signature and replay gate remain mandatory. No automatic renewal of a human signature is performed. The controller checks the standing grant at intake, before/after preflight, before executor and verifier actions, and before acceptance; the canonical governance snapshot and current remote governance ref are checked before execution. The existing global execution lock and coordinator persist each run. A separate durable day claim under the existing controller proof root refuses replay if the state is missing or the proof directory changed. Previous-day runs are not silently replayed after midnight; interrupted claims without matching state require reconciliation.

## Operator controls
Use the existing owner signing helper, with the new opt-in mode:
node --import tsx scripts/owner-sign-batch.mjs --standing --plan <current-day frozen template> --approval <trusted approval dir/standing-...json> --private-key <owner key> --public-key <owner public key>

The existing interactive confirmation remains required once per standing workflow. No expiry argument is required. The private signing key must remain in the owner's protected custody, outside source, proofs, agent workspaces and provider configuration.

For later invocations, use the existing trusted controller environment and the local operator utility:
node --import tsx scripts/standing-workflow.ts prepare --template <absolute template> --out <absolute new plan>

This prepares a current-day plan only after the standing signature verifies. It does not dispatch. The existing authenticated transport and run_approved_batch remain the only shared execution path. A new transport assertion is acquired for each invocation; short-lived transport credentials are not replaced with permanent bearer credentials.

Revoke from the trusted local operator environment:
node --import tsx scripts/standing-workflow.ts revoke --authority standing-prysm-readonly-inspection-v1

The durable revocation marker must be preserved even if the old grant is restored. Protect the existing approval and proof roots with operator-only write permissions. Removing the grant file also fails closed. The next governed action/acceptance is denied; already-running subprocess termination is not independently proven or promised. WorkOS account revocation denies subsequent authenticated transport requests; continuous live revocation of an already issued assertion is not proven. Emergency stop of an in-flight process remains a separate runtime verification gate.

## Protected storage at activation
Set the trusted operator process environment GACM_TRUSTED_AUTHORITY_ROOT to the owner-protected physical directory. The existing GACM shared proof root and all new batch proof, dispatch nonce and standing invocation records resolve below its proof/ directory. Configure the existing approval, contracts, recipes, pinned owner and transport public-key and governance snapshot inputs at the exact protected paths; standing dispatch rejects unconfigured, divergent or linked paths. Existing legacy proof roots remain unchanged when no protected root is configured. Operating-system ACLs and exclusive installed-controller migration must be verified separately. Do not run the old and new controllers concurrently with different lock roots. No claim of OS protection is made solely by path validation.

## Required acceptance
Targeted signature, scope, cross-day, missing-state replay, revocation and action-boundary regressions; existing one-shot coordinator regression; exact-candidate CI before activation; actual operator directory ACL/retention and live authenticated transport/revocation; one standing workflow run and subsequent distinct authorized invocation, independent terminal receipt and restart reconciliation. Do not consume the existing one-shot pilot signature or replay Batch 04. No production activation or model calls are authorized by this document.
