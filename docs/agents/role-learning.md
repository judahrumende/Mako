# Role guidance from Job evidence

The first supported lesson is an approved supplier catalog comparison. The
real Job verifier records the Business, role, Job, input fingerprint,
whether the comparison tool ran, and the verification result. A failed
comparison followed by a verified tool-based comparison, or two verified
tool-based comparisons with distinct inputs, can produce a candidate.

Candidate guidance uses a fixed procedure derived from the observed tool.
Model-written text never becomes role guidance. Suspected unsafe drafts are
quarantined without retaining their text in the lesson record. The isolated
checks compare known changed, added and removed entries, reject duplicate
SKUs, and replay reordered inputs. The record includes the source Jobs,
applicability, confidence, counterexample and check results.

Approved guidance has one vetted revision, the base procedure plus an
instruction to check every changed, added and removed SKU. It becomes a
candidate when a Job that read the active version fails verification and a
later run is verified. Failures by Jobs that never loaded the guidance do
not count. A body already on record, including a rejected one, is not
proposed again. The revision needs the same Manager review, changes no
authority, and can be rolled back to the earlier version. Both bodies are
fixed in source, so further revisions require a code change.

A Job assigned to the Manager role in the same approved role manifest can
use `review_role_guidance` to list Business agents, inspect evidence, promote
or reject a candidate, and restore a previously approved version. Decisions
and reasons are recorded. The agent settings page displays the evidence and
review history. A promoted lesson occupies one of the existing twelve role
skill slots and follows the same three-loaded-skills limit. Jobs pin the
verified body and origin before execution. Restarting or changing the active
version leaves an existing Job's snapshot intact.

This implementation covers the catalog recipe. Other workflows require
their own evidence verifier and isolated counterexamples before they can
produce guidance. Guidance supplies no tools, spending authority, contact
permission or approval. Cross-Business sharing is outside this contract.
The verification uses a local fixture provider and disposable databases.
No live sends, charges, publication or Owner canvas writes occur.

Run the focused acceptance checks under Node 22

```sh
pnpm exec vitest run src/__tests__/role-learning.test.ts src/__tests__/autonomy.test.ts --maxWorkers=1
pnpm typecheck
pnpm build:workspace
```
