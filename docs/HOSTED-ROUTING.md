# Hosted deployment identity and rollback

## HOSTED-ROUTING-01

An active production deployment can return an empty alias summary. A CLI upload can also have no Git metadata. Both conditions were present on the four dashboard hosts on 2026-12-25. The shared observation, qualification and release decision must agree on what the provider proves.

1. Start with the attached repository, approved branch, team, project and linked repository ID. Read the production target and every configured production domain. Refuse incomplete pages and unverified domains.
2. Confirm every route through its individual alias record, including both deployment IDs, project and assignment timestamp. Recheck the production target after collecting the records. Reject a conflicting deployment summary.
3. For a CLI upload, bind the prior deployment ID, creation time and routes. Preserve a null Git ref. This identifies a destination for owner-operated instant routing with zero rebuilds. It cannot verify a source tree, a new Git release, or the outcome of an actual rollback.
4. Keep promotion settings, qualification, operator identity, costs, native acceptance and signatures separate. Leave automatic assignment disabled wherever the owner uses manual promotion. A known prior deployment cannot authorize a release. Check shared credit across all planned builds and refresh the balance before each decision. Never apply a single balance to multiple builds as if each had a separate account.
5. After publication require a different ready deployment, the exact candidate SHA on the approved production branch and all expected domains. Verify application behaviour independently. Preserve the deployment and route history in the designated private evidence archive.

## Regression and recurrence

The controller suites in `src/vercel-linked-release-selftest.ts` and `src/hosted-decision-selftest.ts` exercise two independent project fixtures. Reopen HOSTED-ROUTING-01 on recurrence. Capture the failing provider shape without credentials, repair the shared reader and both admission paths, and add the denial case before rollout. Record the active controller and the per-project result. A candidate check alone leaves rollout pending.
