# Signed scope preflight and bounded checklist correction

Rule: the signed allowed/forbidden paths are authoritative. A prose objective, historical checklist, example directory, or executor-authored scope statement cannot override them.

1. Derive exact checklist destinations from the signed plan; expose full repository-relative paths in the executor handoff. Check destination ancestors are physical directories before execution.
2. Preserve the pre-execution snapshot and independently compute changed paths. Never trust an executor's own scope declaration.
3. For an owner-attached local signed batch only, if exactly one changed path escapes the allowed set, it may be normalized only when all these facts are true: it is a newly created, untracked Markdown checklist, it was absent from the pre-execution change snapshot, it is not explicitly forbidden, its basename exactly matches one and only one exact authorized checklist path, and it was placed in an ancestor directory of the signed destination. The destination must be absent, physical, and within the same workspace. Other changed paths must be authorized.
4. Revalidate current approval and workspace identity. Save original bytes and normalization intent to the proof directory. Write the exact approved destination exclusively, replace only exact backtick-delimited self-path references, verify both byte hashes, remove the erroneous new file, and save the relocation receipt. Do not overwrite or discard existing data.
5. Re-snapshot, enforce the original unchanged allowed/forbidden contract, and run the independent verifier. Continue only if verification passes. Scope normalization alone is not acceptance.
6. Deny all ambiguous, tracked, pre-existing, forbidden, conflicting, unrelated, multiple-escape, unsafe or revoked cases. Preserve the candidate and evidence. No path widening, new grant, model escalation, repeated provider call, or production mutation.

The rule is deliberately limited to the demonstrated class of unambiguous documentation-placement mistake. It does not authorize arbitrary source relocation, modification of an existing approval, or reopening terminal batch state. Existing held batches require native, exact-candidate continuation under their applicable authority. Browser and test failures are distinct independent verification defects, not permission failures.
