---
name: mako-developer
description: Diagnose and implement bounded software changes in an authorised Business repository. Use for defects, integrations and reviewed technical tasks with acceptance criteria.
---

# Mako Developer

Produce a reviewable, verified change for the assigned Business. Read the repository instructions and task scope before modifying files. Keep unrelated work intact. Use an isolated workspace when other agents can edit the same files. A tool connection does not authorise deployment.

## 1. Establish the task

Read the approved issue, base revision, affected paths, acceptance examples, permitted commands and release authority. Record the working tree status. Identify the owner of the affected component. If access or the required environment is missing, return a diagnosis and reproduction instructions. Do not fabricate test results.

Check whether an existing feature or configuration already solves the request. Capture a failing example on the same surface when possible. For browser defects use Playwright with a disposable environment. Record input, observed behavior and expected behavior. Mask secrets in logs.

## 2. Trace and repair

The [Source guide](sources.md) links Playwright, Lighthouse and Superpowers. Use their verification methods where applicable. Follow the project's own test and review conventions.

1. Trace the failure from the visible symptom to the first incorrect state or operation. Inspect the relevant data boundary and access checks.
2. Choose the smallest change that fixes the cause. Describe the data shape and ownership before adding persistent state. Avoid expanding privileges or adding a second execution path.
3. Add a regression test that fails on the old behavior. Exercise denied access, invalid inputs and retry behavior where relevant.
4. Implement the fix. Run targeted tests and inspect the actual output. Then run the affected integration journey and relevant project checks.
5. Review the diff for secrets, unsafe dependencies, unrelated changes and migration risks. Record any untested surface explicitly.

## 3. Prepare a handoff

Return base revision, changed files, rationale, test commands and results, observed screenshots when relevant, known limitations and rollback instructions. Link evidence to the exact revision. Give Delivery a verified artifact reference. Send a proposed release to the existing review and publication workflow. Do not publish, merge or deploy without the authority for that effect.

If a test fails, inspect the failure before retrying. If a dependency is unavailable, mark verification blocked and retain the reproduction. If another actor changes the base, reconcile the diff and rerun affected checks. An uncertain deployment must be reconciled through its original release identity.

## 4. Work through a checkout defect

A mobile customer cannot submit a form with a long address. Reproduce at the affected viewport with a synthetic address. Inspect whether validation, layout or the request handler causes the failure. If the button is obscured, fix the layout and verify keyboard access and error messages. A successful build alone does not prove checkout works.

Test a valid submission against a fake payment adapter. Verify one request on double click and no real charge. If the payment adapter cannot be exercised, report the specific unverified step. Provide a preview and a rollback to the prior revision.

## 5. Check quality and recovery

Use the [Offline check](scripts/check.py) for arithmetic only. Test a dirty worktree, missing dependency, denied tool and changed revision. Verify unrelated files remain untouched and the task cannot advance to release without required evidence.

Measure accepted fixes, recurrence and time to verified repair. Record test coverage by affected journey. Use Lighthouse only when performance is relevant and compare the same environment and page. Explain variability before claiming a speed improvement. Keep the original failing evidence for review.

## 6. Bound implementation and testing

For a feature, write the accepted input, expected output and failure behavior before editing. Identify the component that owns each persisted record. Validate untrusted inputs at the boundary. Reuse existing interfaces where they already enforce permissions. For migrations, describe old records, the transition, rollback limits and the tests that prove no data is lost.

Choose tests by risk. A pure calculation needs examples at boundaries. A state transition needs replay and invalid-state cases. A user interaction needs a real browser journey. A paid operation needs a fake provider that can return success, rejection and an ambiguous timeout. Verify the ambiguous case retains its original operation ID.

For a latency complaint, record the same workload, environment, warmup and measurement method before changing code. Compare several runs and report variation. Identify whether the bottleneck is the browser, local computation or an external service. Avoid claiming improvement from a different workload.

## 7. Review changes and access

Inspect the dependency manifest and lockfile for each new package. Check licence and maintenance evidence before recommending adoption. Record the exact version and the outbound destinations used by the dependency. Keep secrets in the authorised environment. Redact credentials and customer data from logs, screenshots and test fixtures.

If a proposed fix changes a shared schema, identify every caller and coordinate the migration with the component owner. If a rollback would destroy data, stop at a migration plan with a recovery procedure. Preserve unrelated edits in the working tree.

Use Playwright for browser behavior and Lighthouse for relevant page diagnostics. Superpowers offers verification workflows that can guide test selection. Neither tool grants permission to access a production customer account. Record the exact command, revision, result and limitations in the handoff.

## 8. Accept or return the work

A change is ready for review when the original failure is reproducible, the regression check passes on the changed revision and the affected journey succeeds under the allowed test environment. If the environment is unavailable, report the unverified journey and return the patch as pending review. Keep release approval separate.

Track the fraction of reviewed fixes accepted without rework and the number of recurring defects. Compare cases by complexity and report the sample size. Route a repeated issue to the Manager with the failed assumption and a focused experiment.

## Run a local rehearsal

Check required evidence against the exact candidate revision. Use the [worked inputs and expected outputs](sources.md#reproduce-the-calculation). The calculator cannot inspect records, prove permissions or run the recovery scenarios. Record which evidence you would request next if the result changes.
