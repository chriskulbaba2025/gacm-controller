# Windows candidate qualification

Run this procedure on the exact candidate commit before any adoption or release decision.

1. Create a clean, isolated checkout at the candidate SHA. Do not reuse an application workspace that may contain unrelated edits.
2. Install dependencies as a separate setup step. Record the Node, npm, Git, and Windows versions; do not hide setup failures inside the qualification run.
3. Confirm that no active application processes or owner workspaces will be modified. Tests that need a listening port must bind an ephemeral port. Never stop an unrelated listener to make a test pass.
4. Run `scripts/qualify-windows.ps1` with the exact checkout path and full 40-character SHA. It requires a clean worktree and `node_modules`, runs typecheck and each of the 43 checked-in selftests sequentially, and writes per-test logs plus environment and summary JSON outside the checkout.
5. Review every failed test against its log. Classify it as a product defect, test isolation defect, setup/environment defect, or inconclusive. Do not waive a failure as environmental without reproducing it or identifying a concrete platform limitation.
6. If any source or test changes, create a new candidate SHA and rerun the complete procedure against that SHA. Never attach the prior run's green result to a changed candidate.
7. Independently inspect the exact candidate diff and qualification evidence. Runtime qualification, approval to publish, and actual publication remain separate decisions.

Example from the repository root:

```powershell
& .\scripts\qualify-windows.ps1 `
  -CandidatePath 'C:\path\to\clean\candidate' `
  -ExpectedSha '0123456789abcdef0123456789abcdef01234567'
```

The script does not install dependencies, access provider credentials, make network calls intentionally, stop application processes, or publish changes. A test that itself requires a remote service must have that dependency declared and separately authorized; it must not be silently skipped.

## Pull request coverage and publication

The candidate workflow runs on pull requests to main and on the configured pushes. Both Ubuntu and Windows use Node 24. Run `node scripts/ci-selftests.mjs --list` to see the inventory and `node scripts/ci-selftests.mjs` to run it. Every top-level src file ending in selftest.ts runs in its own process, including plain assertion programs. Any failed child fails the workflow. The workflow retains the separate type check and missing-batch status check.

The CI runner passes --ci-fixtures to test programs. Tests tied to an operator checkout use isolated temporary Git repositories. The candidate-binding and integrated-launch tests use inert children and an existing executable path for the CLI availability check. No real executor runs. Catalog, elevated sandbox, junction and Windows alias tests report their platform or missing-tool skips. A green hosted job does not establish local machine readiness. Use the dedicated Windows script on a clean commit with the real installations and inspect skips and network evidence before activation.

After independent review and explicit owner approval, use a single pull request, require both jobs and squash under the owner's verified identity. Reference the reviewed candidate and private audit digest in the merge record. Keep the audit bundle private. Verify the merged tree and the new SHA, repeat exact-commit qualification, and rebind plan, policy, recipes where affected, readiness and all dependent evidence before signing. Preserve the prior checkout and rollback material.
