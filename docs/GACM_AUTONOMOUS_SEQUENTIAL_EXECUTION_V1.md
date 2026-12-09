# GACM Autonomous Sequential Execution Contract v1

This controller-side contract is additive to the accepted Charter/GACM methodology. It does not authorize remote promotion, deployment, activation, production mutation, provider substitution, or a new tranche.

## Frozen boundary

One signed, identity-bound tranche freezes the objective, acceptance and execution-recipe digests, repository/branch/start SHA, workspace, model (`gpt-5.6-luna`, medium), session/cost/time limits, writable policy, and three-repair diagnostic-reset limit. A changed recipe or identity is a hold, not an inferred continuation.

## Sequential lifecycle

`INTAKE → AUTHORITY_VERIFICATION → OUTCOME_FREEZE → SOLUTION_DISCOVERY → ROOT_CAUSE_DIAGNOSIS → IMPLEMENTATION → TARGETED_VERIFICATION → REQUIRED_REGRESSION → INDEPENDENT_AUDIT → ADVERSARIAL_CHALLENGE → REPAIR → REVERIFICATION → TERMINAL_ACCEPTANCE`

The coordinator persists this lifecycle, session receipts, candidate identity, pending action, repair-family counters, and terminal state. A pending action after restart is held for reconciliation and is never replayed blindly.

## Role separation and acceptance

Builder receipts are not acceptance. Auditor and adversarial receipts are candidate-bound and must identify the same workspace, start SHA, change digest, and evidence references. A repairable independent finding schedules a bounded Builder repair automatically; three findings in one family require diagnostic reset. Only independent terminal verification can close the tranche.

## Machine limits

The coordinator rejects model/effort drift, approval or frozen-digest drift, production/push/merge/deploy permissions, missing evidence, stale candidate identity, session exhaustion, and un-reconciled in-flight actions. The existing MCP, Telegram, workspace, lock, and SQLite status controls remain separate protected boundaries.

## Qualification status

The local simulated executor self-test proves the sequential repair and recovery semantics without a provider call. Genuine authenticated Codex runtime qualification remains a separately authorized acceptance boundary.
