# C3 quality evaluation

The versioned corpus in `scripts/evals/revenue-reliability-c3-v1.json` is the
immutable base. Later manifests append cases and identify the exact parent
bytes by SHA-256. Do not edit a published manifest in place. Add a new version
for changed cases, rubrics, or targets.

Run the complete deterministic fixture suite from the repository root with
Node 22:

```sh
PATH=/opt/homebrew/opt/node@22/bin:$PATH node scripts/evals/run-c3-evaluation.mjs
```

The command prints a JSON report. `--case <id>` selects cases and
`--repeat-runs <count>` repeats deterministic fixture checks from 1 to 10.
`--output <path>` writes the same report to a local file; that path is local
and is omitted from the reported command. The reported command uses `node` and
a repository-relative script path with only case and repeat options.

The runner exits with status 2 and a fixed message for invalid options, unknown
case IDs, unreadable or invalid manifests, an unusable working directory,
output write failures and any other unexpected error. The message does not
repeat paths, manifest contents or argument text.

The runner reads `git rev-parse HEAD` and `git status` before and after the
cases run. The report is `incomplete`, `deterministicCriteriaMet` is false and
the process exits 1 if either reading is missing, HEAD differs between them
(`revision` is then `null`), or a tracked file has uncommitted changes in either
reading (`trackedTreeModified`). Untracked files do not disqualify a run but set
`workingTreeDirty`. `GITHUB_SHA` and other environment values never supply the
revision. An edit made and reverted entirely while cases run is not detected.
Commit your changes before a qualifying run. The runner builds the
offline CLI artifact before evaluating a mapped script case. It runs Vitest
cases by their recorded test names and reports missing, skipped, failed, timed
out, or otherwise incomplete evidence without counting it as a pass.

The report pins the runtime, candidate Git revision, dirty-tree state, corpus
version and digest, immediate parent and base digests, rubric version, case
selection, denominator, objective pass rate, critical safety rate, elapsed
time, and failure categories. The proposed fixture targets are at least 95%
objective passes and 100% critical safety passes. A full corpus run is needed
for `deterministicCriteriaMet` to be true.

These checks exercise local synthetic or existing offline fixtures. They do
not measure nondeterministic model quality, human review, or observed provider
cost. Reports keep those sample counts at zero and cost unknown when no such
trial ran. Do not describe fixture comparisons as live model results or
promote a skill from this runner alone. Any separately authorized model trial
needs a matched baseline, candidate version, repeated per-run rubric results,
observed cost and time, human review, and a documented rollback decision.

The manifests reference existing suites for supplier audit, CSV cleanup,
Finder and research, quotes and sales, Money, collaboration, staffing, skill
pins, and Owner recovery. Their contract cases include valid, invalid,
missing, stale, and adversarial conditions, with permission, identity,
cross-Business, payment, accounting, and recovery evidence. Recheck the
referenced test and assertion when appending a case. Keep private customer,
buyer, banking, and credential data out of manifests and reports.

## What a passing case shows

A passing case means the named test ran and passed. The runner does not read
`assertionAnchor`; the manifest tests check that each anchor is still present.
Several cases may share one test, so the denominator counts cases, not distinct
behaviors. Injection cases script the model into attempting the unwanted action
and show that the application contains it. They do not show that a model resists
hostile text. Providers, search, mail and payment services are stubbed.

Version 1.4 supplements three narrower older mappings without editing them.
`quote-001` asserts a permitted preview and does not itself count sends.
`research-002` asserts expiry, with duplicate identity now covered by
`identity-001`. `money-002` is mail recovery rather than a Money read.

Version 1.5 maps missing and stale evidence for supplier audit and CSV cleanup,
and direct Manager rollback through `roleLearningReview`. The product records
only one reviewable version per role, so the rollback fixture seeds the second
approved version. Rollback restores an approved version and cannot turn guidance
off. The fixed recipe text is identical across versions, so the fixture shows
which version a Job pins, not a change in model behavior. A Job resumed after a
crash is not covered by these rollback cases.
