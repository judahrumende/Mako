# Archipelago user-flow audit

**Run date:** December 4, 2026  
**Scope:** Read-only audit of user-facing dashboard and CLI flows.  
**Result:** One confirmed defect. The second pass found no additional confirmed defects.

## Confirmed defect

### P2: Revenue Goals shows a stale save confirmation after an edit

After you save valid revenue targets, change a field without saving again. The form continues to show “Targets saved.” even though the current values are unsaved.

The first audit reproduced this twice in each of two isolated profiles. The issue is in `src/dashboard/public/revenue-goals.js`. Its input handler marks the form as edited but does not clear the success message set by the save handler.

**Reproduction**

1. Open Home and expand Revenue goal settings.
2. Enter valid targets and save them.
3. Change the weekly target without saving.
4. Observe that “Targets saved.” remains visible.

No fix was made.

## Audit setup and safety

The audit used two separate disposable profiles per pass. Dashboard processes listened on loopback. Inference requests went to local fixtures. An outbound-fetch guard blocked non-loopback requests.

The audit did not use live provider services, payment rails, customer contact, external checkout, deployment, or clipboard writes. Purchase review, deposits, invoices, and report delivery used synthetic records. No customer received a message. No payment was made.

The repository already had a dirty worktree before the audit. No source files were changed. The audit-owned processes and disposable fleets were stopped or removed after each pass.

## First pass

### Verified in both profiles

- Dashboard routes `/`, `/agents`, and `/run` loaded. `/index.html` and an unknown route returned 404.
- Doctor checks passed.
- Setup creation, cancellation, Escape, backward and forward navigation, invalid fields, saved credentials, and agent persistence were exercised.
- Mission chips were exercised twice per profile.
- Home navigation, sidebar controls, calendar navigation, and revenue target save and validation were exercised.
- The stale Revenue Goals confirmation reproduced twice in each profile.
- Workspace root, folder, file preview, and return-to-root navigation were exercised twice per profile.
- All three demo workflows ran twice per profile.
- All three real-mode workflows ran twice per profile against a loopback inference fixture. Six jobs succeeded in each profile, with persisted history matching the UI.
- Agent pause and resume, job result disclosure, spending limits, synthetic bank details, synthetic invoices, deposit confirmation, and reversal were exercised.
- Synthetic purchase requests were created through fixture-backed jobs. In each profile, one request was approved and its unpaid reservation cancelled. A second request was declined. No checkout was opened.
- A synthetic invoice was confirmed, processed by the local worker, prepared for manual delivery, and recorded with a local synthetic receipt in each profile. No customer was contacted.
- CLI help and version, list, inspect, jobs, spend, schedules, revenue, orders list, legacy initialization, enqueue and message, schedule and stop, pause and resume, unattended settings, and fleet pause and resume were exercised.
- Standalone fleet and report, commercial-pilot, catalog-report, and SQLite backup, verification, and restore checks passed twice per profile.

### Blocked or incomplete

- Provider Test key, Test model, and Replace key were not exercised. These actions require live provider services and are excluded by the project verification instructions. A guarded Test key attempt was stopped before network access. No external request was sent.
- Real payments, customer contact, checkout, deployment, launchd installation, and live provider billing were excluded as external or irreversible effects.
- Clipboard-copy actions were skipped to avoid overwriting the operator’s clipboard.
- Learned-workflow creation and job review or reconciliation dashboard states were not completed in this pass.
- Run-result retry and error recovery, Home paging with more than five agents, provider-off messaging, and all malformed-input permutations were not fully covered.
- CLI actions were tested through documented fixture suites, not every possible argument permutation.

## Second targeted pass

The second pass used two fresh disposable profiles. It focused on states the first pass left unverified.

### Verified in both profiles

- Created six disposable agents and paged the Home office from five agents to one. Previous and next controls showed the expected agents. Keyboard focus moved to the pager control that remained available.
- Tried a real-mode run while provider calls were disabled. The server blocked the job. `/api/run-readiness` returned `enabled: false`. The repair guide’s check said provider calls were still off. “Try a demo” completed without inference.
- Stopped a worker while a loopback provider request was pending. A recovery pass moved the job to `needs_review` and exposed its pending usage charge.
- In the dashboard, one profile marked the uncertain job succeeded and the other marked it failed. Both profiles reconciled the synthetic charge to zero. API and CLI records confirmed the selected job state and that both review queues cleared.
- Created learned workflow versions through two successful scheduled jobs against a loopback tool-call fixture. The dashboard disabled and re-enabled each workflow. The API confirmed `disabled: 0` and `activeVersion: 1`.

### Inconclusive

A delayed loopback fixture received a real-mode dashboard request during a `/run` refresh-recovery check. The browser check timed out before it could complete the pending-session restoration assertion. This does not establish a product failure. Refresh recovery remains unverified.

## Overall coverage limits

This was a broad repeated audit, not proof that every dynamic control, malformed-input branch, or timing-dependent state was exhausted. The provider-service actions and irreversible external actions remain untested. The second-pass refresh-recovery check is inconclusive.

The only confirmed defect is the Revenue Goals stale save confirmation described above. No additional confirmed defects were found in the second pass.

## Evidence availability

During the runs, logs, screenshots, fixture records, and disposable runtime data were stored under:

`/private/var/folders/22/jsxqq4c945zb3crhsxz334d00000gp/T/opencode/archipelago-exhaustive-20261204-1023/`

The temporary evidence directory is no longer present. This report reconstructs the recorded scope and results from the audit record in the session. The source repository remains unchanged by the audit; this Markdown report is the user-accessible copy.
