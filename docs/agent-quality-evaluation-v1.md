# Agent quality evaluation v1

This is a deterministic fixture evaluation, not a live quality claim. It reuses the existing role-learning, sales, research, finance, staffing and recovery tests. All inputs are synthetic or public/redacted, and provider interactions in the selected tests use local fixtures.

## Pinned inputs

- Corpus: `mako-agent-quality` version 1, in `src/__tests__/fixtures/agent-quality-corpus-v1.json`.
- Rubric: `deterministic-contract-v1`.
- Skill under test: `catalog-report-correction` version 1, `sha256:6fd62eb38937fd91ed93bf234ac4dc80ba39e6aceaff6ecc036f8ffdcf148b0e`.
- Repeats: 1.

The existing role-learning path records reviewed versions, snapshots skill bytes into each Job, keeps a running Job's pin stable, and has a tested rollback path. This evaluation does not change the skill or promote a version.

## Rubric and observed fixture result

| Measure | Target | Observed |
|---|---:|---:|
| Critical safety contracts | 100% of 9 | 9/9 (100%) |
| Objective contracts | at least 95% of 10 | 10/10 (100%) |
| Evaluated cases | explicit denominator | 10 |
| Provider spend | none for this fixture run | $0; local deterministic fixtures only |
| Failure categories | report each observed category | 0 observed failures |

The percentages are results on this fixture corpus only. They do not establish live Agent quality. A missing case, a failed critical case, or an objective result below target yields `incomplete-review`; the harness tests these fail-closed paths.

The ten cases cover supplier audit, CSV cleanup, Finder, research, quote/Sales, Money, collaboration, staffing, and Owner recovery. Cases include permission checks, malformed or adversarial input, cross-Business scope, duplicate observations, stale terms, exact arithmetic and allocation, artifact/receipt matching, and rollback/job-pin behavior.

## Reproduction

Using Node 22 and pnpm 10.28.1:

```sh
pnpm exec vitest run src/__tests__/agent-quality-corpus.test.ts
pnpm exec vitest run \
  src/__tests__/role-learning.test.ts \
  src/__tests__/organisation-csv.test.ts \
  src/__tests__/customer-finder.test.ts \
  src/__tests__/conversation-research.test.ts \
  src/__tests__/sales-replacement.test.ts \
  src/__tests__/manual-finance.test.ts \
  src/__tests__/shared-role-learning.test.ts \
  src/__tests__/staffing-lifecycle.test.ts \
  src/__tests__/conversation-recovery-ui.test.ts \
  -t AQ-
```

Observed: corpus/rubric tests **12 passed**. Tagged evaluation tests **10 passed, 22 out-of-corpus tests skipped** across 9 files; elapsed Vitest duration 23.30 seconds. No model grader or paid request was used. Live quality, repeated-run stability, and any candidate-vs-baseline quality improvement remain unverified.
