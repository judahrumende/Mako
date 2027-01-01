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
a repository-relative script path with only case and repeat options. Error text
and report fields replace local repository, home, temporary, and absolute
paths. Invalid options, unknown case IDs and output write failures exit with
status 2 and a fixed message that does not repeat the argument. The revision is
always the `git rev-parse HEAD` result measured in the checkout; `GITHUB_SHA`
and other environment values never supply it. If `git` cannot report the revision or working-tree state, the report is
`incomplete`, `deterministicCriteriaMet` is false, the dirty state is `null`,
and the process exits nonzero. The runner builds the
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
