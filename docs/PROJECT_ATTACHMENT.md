# Charter reusable project attachment

## Scope
Owner-attached GitHub repositories can use the existing signed local sequential batch engine without a controller source change per project. Legacy project_status/run_codex, Telegram, PRYSM staging, and Business MCP standing read-only execution keep their original authority. Attachment is not execution approval.

## One-time operator registration
From the verified controller candidate after separately authorized activation, with the protected Charter authority root configured, run:
```powershell
npm run project:attach -- --id <project-id> --root <existing-local-git-root> --private-key <owner-private-key-path>
```
Optional: `--governance-repository <GitHub remote>`, `--execution-root <separate directory>`. Defaults to the project's own repository for governance and a sibling .charter-workspaces/<project-id> directory for execution. The operator reviews the exact identity and types AUTHORIZE once. Reuse the existing owner key; no key generation or export. The record is stored under protected Authority/projects/<id>.json and verified against the pinned owner public key. Existing records cannot be silently replaced. Only the owner may revoke/remove a record or deliberately register a revised one. A revoked or changed record cannot resume a previously signed batch.

## Run a project
```powershell
npm run project:attachment:info -- <project-id> [branch]
```
Or use MCP attached_project_status. This read-only action resolves the repository, local Git identity, selected remote branch and SHA, attachment digest, and current canonical Charter snapshot. No manual SHA update or controller change is needed. If the local checkout is detached, specify the intended branch. Retrieve the reported project governance repository and relevant contracts before freezing the objective.

Use the existing GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1 plan, with project equal to the attachment ID and add projectAttachmentDigest, governanceCommit and governanceDigest from discovery. The existing owner-sign-batch helper signs the complete frozen plan. Local one-shot batch only: no businessDispatch or standingAuthority. Start via the existing run_approved_batch MCP or batch:run CLI, monitor batch_status. The resolver uses the existing isolated Git worktree and global execution lock, checks current authority/ref before each tranche, rechecks approval before execution, verification and acceptance, and preserves independent proof. Provider and model limits remain explicit in the plan. A changed branch head triggers automatic hold rather than silently executing stale authority.

## Acceptance and rollback
No active installation change is implied by this document. Verify the exact candidate, preserve the active controller and its protected storage, and qualify the actual installed MCP before dispatching a real attached project. Restore the original controller identity if activation fails. No existing approval, proof, project binding or standing invocation should be rewritten. Tests use synthetic owner keys and local fixtures; they do not prove real authenticated Codex or hosted release acceptance.
