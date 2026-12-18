# Systemic execution reliability — proposed addendum

Status: CANDIDATE ONLY. This document grants no approval, changes no installed runtime and does not supersede the canonical launch contract.

## Proposed controls

- Bind a new plan to its project, repository, branch, source SHA, workspace binding and reviewed context sources. Preserve accepted checkpoints and document reuse. Validate before consuming an attempt.
- Retrieve project memory, applicable contracts and existing implementation before preparing the binding. A source-commit blob proves the pinned content, not freshness of an external repository. Independently reconcile external identities at preparation and admission.
- Recheck the clean controller identity and executable admission receipt at the native dispatch boundary. Preserve existing signatures, active leases, accepted evidence and rollback snapshots. Reconcile the live authority before any protected activation.
- Declare reviewed verifier inputs, including indirectly invoked tests and scripts. Bind the manifest in the signed verification contract. Dynamic imports, generated inputs and external dependencies require independent closure review or isolated verification. A declaration alone cannot prove completeness.
- Verify signed approval and canonical snapshot currentness at verification and use the native action gate. Preserve standing read-only and accepted-checkpoint revalidation boundaries.
- Prefer objective-specific negative controls where a check could pass without the requested product change. Record a reviewed exception for regression-only checks. Applicability and enforcement for existing contracts require an owner decision and qualification.
- Record failures, root causes, corrections, scope, evidence and remaining uncertainty in the existing project memory and governance records. Changes to authority and installation require separate owner authorization.

## Limits

The proposed context and input manifest fields are opt-in signed-plan extensions. Legacy signed plans are unchanged. No automatic external memory retrieval or full dependency-closure proof is implemented by these fields. Windows sandbox, live executor behavior, protected activation, real registered-plan replay and production acceptance remain unverified here.

### Continuation readiness expiry
Readiness receipt validity is evaluated at the current preflight time. A preserved PRYSM or GENSEN continuation with an expired readiness receipt must obtain and validate a fresh receipt through the existing authorized process before proceeding; preserve accepted work, execution counters and evidence. A fresh receipt alone does not grant execution authority or reset other limits.

### Current dependency snapshot limits
Frozen verifier controls cache a private root node_modules snapshot per adapter, keyed by lockfile and content digest. The source and cache are checked before reuse, and each control receives its own copy. Snapshot operations run in a child process with a deadline. Nested workspace node_modules and links whose targets are outside the root node_modules are not supported and can hold; do not classify that HOLD as a product defect. This cache does not establish OS-enforced read-only permissions; integrity is checked and the cache is not directly passed to the verifier.

The performance candidate uses bounded parallel scanning and a provisional four-minute upper bound, limited by the remaining batch window. Single-run Windows measurements were 128.2 seconds initial and 64.6 seconds reuse for the GENSEN portal, 92.7 and 74.3 seconds for the worker, and 7.4 and 4.1 seconds for Site Factory. These are diagnostic measurements, not proof of worst-case timing or permission to consume an attempt when the remaining window is inadequate. The scanner limits entries and must be independently reviewed for path races, snapshot consistency and memory use. Plans need sufficient independently qualified time before dispatch.

Proposed Windows protected-junction route: a disposable verifier workspace links the project's dependencies; the control is executed in the elevated workspace sandbox after a disposable write-denial probe. Sources physically under system temp and nested dependency links are refused because the Windows sandbox can write to system temp. Lockfiles and the link target are rechecked, but lockfile hashes alone do not prove every dependency byte stayed unchanged. This route requires independent review of sandbox enforcement, ACLs, link races, nested links, budget, input closure and restart behavior before release. Other platforms retain the private-copy path. No installation or standing-plan authority is granted here.
