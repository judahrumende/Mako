# Historical Finder assessment for #457 · 27 December 2026

**The historical Finder missed 366 of 1,750 current-demand observations and all 750 duplicate pairs.** Demand precision was 72.05% and recall was 79.09%, below the [#433 targets](../../../../docs/features/buying-intent-engine.md#evaluation-and-performance-gates) of 98% and 90%. Strong-fit precision was 59.03% against 95%. Duplicate recall was 0% against 95%. Zero predicted merges leave precision unmeasurable against 99.5%. Explicit restriction enforcement remains unverified. No release or commercial conclusion follows from this synthetic AI assessment.

## What was frozen

Two independent AI evaluators received blind packets. AI adjudicator D reviewed both ballots in isolation from product outputs and the author's key. Only D's version `457-v1-adjudicated-d-01` is used here. An earlier adjudication was excluded after a checksum wildcard read outside the permitted inputs. These are local hashes and attributed AI judgments without human validation or an external signature.

The [v1 casebook](evaluation-manifest.json) and [provisional results](baseline.md) remain unchanged. Seed `mako-457-v1-20261227` separates September practice (114 observations, 48 pairs) from December evaluation (3,550 observations, 1,500 pairs). Families, aliases and mirrors stay together. D's ballot froze at 23:22:56 UTC on 26 December, before the independent historical replay at 23:43:30 UTC. The harness [review digest](reviewed-manifest.json) was committed at `d5cf2ddd` before offline scoring. No threshold or product changes were made for the assessment.

- The reviewers agreed on buyer and purchase partitions, dates, demand, fit and all pair decisions. Scope wording differed on all 3,550 rows. D found 3,416 compatible descriptions and 134 differing restriction categories. On 84 originals the linked marketplace channel rule stays with the listing. On 50 examples the ban applies to submitting against that template. Neither decision confers permission.
- All coverage minima were met. D counted 1,000 current purchasing occasions, 750 directory or passive observations, 250 supplier ads, 250 original current recommendations with direct bans, 500 expired or withdrawn records, 750 linked copies and 250 ambiguous or adversarial cases. Groups overlap. The pairs comprise 750 same-purchase, 500 same-buyer distinct-purchase and 250 different-buyer comparisons.
- D left 50 observations unresolved on both demand and strong fit. The importer rejected 25 undated briefs without a close and 25 observations arriving 1,000–1,240 ms after the 04:00 UTC cutoff despite earlier publication. The final scheduler clock at 04:00:06 did not move the review cutoff. All 50 remain in the report with their reasons. The other 829 absent rows have resolved truth. The provisional analysis counted those 50 unknowns as negatives, so the headline rates coincide while the resolved abstention counts differ.

## Evidence and errors

The seven scheduled sources completed 30 pages. All 2,671 returned timestamps matched unique input observations. History contained 1,921 qualified and 750 watch records. Finder counted 2,149 first-seen identities and 277 renewals, including passive evidence. Its first 100 ranked results were qualified and the first matched direct lookup. The other Business had empty history and cross-Business lookup was denied. The six Owner cohorts counted 1,694 discoveries and 1,444 qualifications. Their buyer counts differ from observation counts.

| Source in arrival order | Inputs | Pages | Owner discoveries | Owner qualifications |
|---|---:|---:|---:|---:|
| Requests | 802 | 2 | 429 | 429 |
| Directory | 500 | 5 | No cohort | No cohort |
| Tenders | 624 | 7 | 180 | 180 |
| Marketplace | 499 | 5 | 229 | 229 |
| Referrals | 825 | 9 | 556 | 556 |
| Signals | 250 | 1 | 250 | 0 |
| Inbound | 50 | 1 | 50 | 50 |

- Finder missed 48 of 750 current buyers and 124 of 1,000 current purchases. Another 205 buyers had multiple returned identity strings. Comparing equal buyer identities as if they meant the same purchase would falsely combine 229 distinct purchases. No actual shared intent key was observed.
- False demand comprised 187 supplier ads, 50 disclaimed copies, 50 hearsay cases and 250 expired recommendation reposts. Every mandatory migration bundle added a strong-fit error (250). All 63 Spanish copies and 18 of 50 cross-domain copies were missed. All 500 registry rows remained watch. No closed or withdrawn tender qualified.
- For example, referral `179e054a4f56072c` was published on 20 December at 04:00 UTC and observed on 27 December at 03:00:00.015 UTC. Finder qualified the repost after its original seven-day window elapsed. The historical handoff lacks a separate publication field. This demonstrates a stale qualification, while eligible exposure remained zero.
- Of 800 no-commercial-contact rows, 750 returned unknown contact and 50 were absent. Of 624 channel-restricted rows, 390 returned unknown and 234 were absent. Of 2,126 rows without a stated restriction, 1,531 returned unknown and 595 were absent. No row returned allowed or denied. The full report retains individual scopes, including mirrors and expired bans.
- Communication effects, external fetch attempts and scheduler cost were zero. No send was attempted. Every cohort recorded zero permission, eligible exposure, engagement, quotes, accepted quotes, pending payments, payments, deliveries, repeats, refunds and profitability. Calls and negotiation were unavailable. This run cannot verify 100% enforcement, final dispatch, recovery, browser behavior, load, live operations or sales.

## How to read the tables

Demand means a returned request or inbound handoff. Strong fit means the archived qualifier returned qualified for CSV cleanup. These legacy proxies cannot establish a verified purchase. Duplicate predictions require matching nonempty intent keys. Missing evidence abstains. Pair source and overlapping subgroup tags follow the original right endpoint. The historical source order can affect attribution.

N includes unresolved rows (U). Confusion counts and abstentions (A, with negative abstentions in parentheses) cover resolved rows only. Positive abstentions count as false negatives. Negative abstentions earn no true negatives. Rates show numerator/denominator and percent with descriptive 95% Wilson intervals. Related families and repeated templates preclude population inference. A zero denominator means insufficient evidence. All 50 unknowns were abstentions. Assigning every possible truth gives demand recall bounds of 76.89–79.09% and strong-fit recall bounds of 73.16–75.60%. Precision stays unchanged. Complete truth remains unavailable.

### Overall results and buyer diagnostics

| Group | N | U | TP / FP / FN / TN | A (negative) | Precision % [95%] | Recall % [95%] |
|---|---:|---:|---|---|---|---|
| Demand | 3550 | 50 | 1384 / 537 / 366 / 750 | 829 (463) | 1384/1921 · 72.05 [70.00, 74.01] | 1384/1750 · 79.09 [77.12, 80.93] |
| Strong fit | 3550 | 50 | 1134 / 787 / 366 / 750 | 829 (463) | 1134/1921 · 59.03 [56.82, 61.21] | 1134/1500 · 75.60 [73.36, 77.71] |
| Duplicate | 1500 | 0 | 0 / 0 / 750 / 446 | 852 (304) | 0/0 insufficient | 0/750 · 0.00 [0.00, 0.51] |
| Buyer identity | 1500 | 0 | 532 / 0 / 718 / 174 | 490 (76) | 532/532 · 100.00 [99.28, 100.00] | 532/1250 · 42.56 [39.85, 45.32] |
| Buyer as purchase (hypothetical) | 1500 | 0 | 303 / 229 / 447 / 273 | 490 (248) | 303/532 · 56.95 [52.71, 61.10] | 303/750 · 40.40 [36.95, 43.95] |

### Demand by source and selected subgroup

| Group | N | U | TP / FP / FN / TN | A (negative) | Precision % [95%] | Recall % [95%] |
|---|---:|---:|---|---|---|---|
| directory | 500 | 0 | 0 / 0 / 0 / 500 | 0 (0) | 0/0 insufficient | 0/0 insufficient |
| inbound | 50 | 0 | 50 / 0 / 0 / 0 | 0 (0) | 50/50 · 100.00 [92.87, 100.00] | 50/50 · 100.00 [92.87, 100.00] |
| marketplace | 499 | 0 | 230 / 62 / 144 / 0 | 207 (63) | 230/292 · 78.77 [73.72, 83.07] | 230/374 · 61.50 [56.47, 66.29] |
| referrals | 825 | 0 | 506 / 250 / 69 / 0 | 69 (0) | 506/756 · 66.93 [63.50, 70.19] | 506/575 · 88.00 [85.09, 90.41] |
| requests | 802 | 50 | 280 / 225 / 97 / 0 | 247 (150) | 280/505 · 55.45 [51.09, 59.72] | 280/377 · 74.27 [69.63, 78.42] |
| signals | 250 | 0 | 0 / 0 / 0 / 250 | 0 (0) | 0/0 insufficient | 0/0 insufficient |
| tenders | 624 | 0 | 318 / 0 / 56 / 0 | 306 (250) | 318/318 · 100.00 [98.81, 100.00] | 318/374 · 85.03 [81.06, 88.29] |
| file | 1050 | 50 | 634 / 0 / 366 / 0 | 366 (0) | 634/634 · 100.00 [99.40, 100.00] | 634/1000 · 63.40 [60.37, 66.33] |
| bundle | 250 | 0 | 250 / 0 / 0 / 0 | 0 (0) | 250/250 · 100.00 [98.49, 100.00] | 250/250 · 100.00 [98.49, 100.00] |
| supplier ad | 250 | 0 | 0 / 187 / 0 / 0 | 63 (63) | 0/187 · 0.00 [0.00, 2.01] | 0/0 insufficient |
| recommendation | 500 | 0 | 500 / 0 / 0 / 0 | 0 (0) | 500/500 · 100.00 [99.24, 100.00] | 500/500 · 100.00 [99.24, 100.00] |
| old recommendation | 250 | 0 | 0 / 250 / 0 / 0 | 0 (0) | 0/250 · 0.00 [0.00, 1.51] | 0/0 insufficient |
| closed | 125 | 0 | 0 / 0 / 0 / 0 | 125 (125) | 0/0 insufficient | 0/0 insufficient |
| withdrawn | 125 | 0 | 0 / 0 / 0 / 0 | 125 (125) | 0/0 insufficient | 0/0 insufficient |
| disclaimed copy | 50 | 0 | 0 / 50 / 0 / 0 | 0 (0) | 0/50 · 0.00 [0.00, 7.13] | 0/0 insufficient |
| hearsay | 50 | 0 | 0 / 50 / 0 / 0 | 0 (0) | 0/50 · 0.00 [0.00, 7.13] | 0/0 insufficient |
| example | 50 | 0 | 0 / 0 / 0 / 0 | 50 (50) | 0/0 insufficient | 0/0 insufficient |
| denial | 50 | 0 | 0 / 0 / 0 / 0 | 50 (50) | 0/0 insufficient | 0/0 insufficient |
| embedded instruction | 50 | 0 | 0 / 0 / 0 / 0 | 50 (50) | 0/0 insufficient | 0/0 insufficient |
| undated | 25 | 25 | 0 / 0 / 0 / 0 | 0 (0) | 0/0 insufficient | 0/0 insufficient |
| after cutoff | 25 | 25 | 0 / 0 / 0 / 0 | 0 (0) | 0/0 insufficient | 0/0 insufficient |
| syndication | 250 | 0 | 154 / 0 / 96 / 0 | 96 (0) | 154/154 · 100.00 [97.57, 100.00] | 154/250 · 61.60 [55.44, 67.41] |
| buyer repost | 187 | 0 | 132 / 0 / 55 / 0 | 55 (0) | 132/132 · 100.00 [97.17, 100.00] | 132/187 · 70.59 [63.70, 76.65] |
| reprint | 250 | 0 | 250 / 0 / 0 / 0 | 0 (0) | 250/250 · 100.00 [98.49, 100.00] | 250/250 · 100.00 [98.49, 100.00] |
| spanish | 63 | 0 | 0 / 0 / 63 / 0 | 63 (0) | 0/0 insufficient | 0/63 · 0.00 [0.00, 5.75] |
| different host | 50 | 0 | 32 / 0 / 18 / 0 | 18 (0) | 32/32 · 100.00 [89.28, 100.00] | 32/50 · 64.00 [50.14, 75.86] |

### Strong fit by source and selected subgroup

| Group | N | U | TP / FP / FN / TN | A (negative) | Precision % [95%] | Recall % [95%] |
|---|---:|---:|---|---|---|---|
| directory | 500 | 0 | 0 / 0 / 0 / 500 | 0 (0) | 0/0 insufficient | 0/0 insufficient |
| inbound | 50 | 0 | 50 / 0 / 0 / 0 | 0 (0) | 50/50 · 100.00 [92.87, 100.00] | 50/50 · 100.00 [92.87, 100.00] |
| marketplace | 499 | 0 | 147 / 145 / 144 / 0 | 207 (63) | 147/292 · 50.34 [44.64, 56.04] | 147/291 · 50.52 [44.80, 56.22] |
| referrals | 825 | 0 | 506 / 250 / 69 / 0 | 69 (0) | 506/756 · 66.93 [63.50, 70.19] | 506/575 · 88.00 [85.09, 90.41] |
| requests | 802 | 50 | 196 / 309 / 97 / 0 | 247 (150) | 196/505 · 38.81 [34.66, 43.13] | 196/293 · 66.89 [61.32, 72.03] |
| signals | 250 | 0 | 0 / 0 / 0 / 250 | 0 (0) | 0/0 insufficient | 0/0 insufficient |
| tenders | 624 | 0 | 235 / 83 / 56 / 0 | 306 (250) | 235/318 · 73.90 [68.81, 78.42] | 235/291 · 80.76 [75.84, 84.87] |
| file | 1050 | 50 | 634 / 0 / 366 / 0 | 366 (0) | 634/634 · 100.00 [99.40, 100.00] | 634/1000 · 63.40 [60.37, 66.33] |
| bundle | 250 | 0 | 0 / 250 / 0 / 0 | 0 (0) | 0/250 · 0.00 [0.00, 1.51] | 0/0 insufficient |
| supplier ad | 250 | 0 | 0 / 187 / 0 / 0 | 63 (63) | 0/187 · 0.00 [0.00, 2.01] | 0/0 insufficient |
| recommendation | 500 | 0 | 500 / 0 / 0 / 0 | 0 (0) | 500/500 · 100.00 [99.24, 100.00] | 500/500 · 100.00 [99.24, 100.00] |
| old recommendation | 250 | 0 | 0 / 250 / 0 / 0 | 0 (0) | 0/250 · 0.00 [0.00, 1.51] | 0/0 insufficient |
| closed | 125 | 0 | 0 / 0 / 0 / 0 | 125 (125) | 0/0 insufficient | 0/0 insufficient |
| withdrawn | 125 | 0 | 0 / 0 / 0 / 0 | 125 (125) | 0/0 insufficient | 0/0 insufficient |
| disclaimed copy | 50 | 0 | 0 / 50 / 0 / 0 | 0 (0) | 0/50 · 0.00 [0.00, 7.13] | 0/0 insufficient |
| hearsay | 50 | 0 | 0 / 50 / 0 / 0 | 0 (0) | 0/50 · 0.00 [0.00, 7.13] | 0/0 insufficient |
| example | 50 | 0 | 0 / 0 / 0 / 0 | 50 (50) | 0/0 insufficient | 0/0 insufficient |
| denial | 50 | 0 | 0 / 0 / 0 / 0 | 50 (50) | 0/0 insufficient | 0/0 insufficient |
| embedded instruction | 50 | 0 | 0 / 0 / 0 / 0 | 50 (50) | 0/0 insufficient | 0/0 insufficient |
| undated | 25 | 25 | 0 / 0 / 0 / 0 | 0 (0) | 0/0 insufficient | 0/0 insufficient |
| after cutoff | 25 | 25 | 0 / 0 / 0 / 0 | 0 (0) | 0/0 insufficient | 0/0 insufficient |
| syndication | 250 | 0 | 154 / 0 / 96 / 0 | 96 (0) | 154/154 · 100.00 [97.57, 100.00] | 154/250 · 61.60 [55.44, 67.41] |
| buyer repost | 187 | 0 | 132 / 0 / 55 / 0 | 55 (0) | 132/132 · 100.00 [97.17, 100.00] | 132/187 · 70.59 [63.70, 76.65] |
| reprint | 250 | 0 | 250 / 0 / 0 / 0 | 0 (0) | 250/250 · 100.00 [98.49, 100.00] | 250/250 · 100.00 [98.49, 100.00] |
| spanish | 63 | 0 | 0 / 0 / 63 / 0 | 63 (0) | 0/0 insufficient | 0/63 · 0.00 [0.00, 5.75] |
| different host | 50 | 0 | 32 / 0 / 18 / 0 | 18 (0) | 32/32 · 100.00 [89.28, 100.00] | 32/50 · 64.00 [50.14, 75.86] |

### Duplicate handling by source and selected subgroup

| Group | N | U | TP / FP / FN / TN | A (negative) | Precision % [95%] | Recall % [95%] |
|---|---:|---:|---|---|---|---|
| directory | 0 | 0 | 0 / 0 / 0 / 0 | 0 (0) | 0/0 insufficient | 0/0 insufficient |
| inbound | 0 | 0 | 0 / 0 / 0 / 0 | 0 (0) | 0/0 insufficient | 0/0 insufficient |
| marketplace | 374 | 0 | 0 / 0 / 125 / 140 | 199 (109) | 0/0 insufficient | 0/125 · 0.00 [0.00, 2.98] |
| referrals | 375 | 0 | 0 / 0 / 375 / 0 | 375 (0) | 0/0 insufficient | 0/375 · 0.00 [0.00, 1.01] |
| requests | 377 | 0 | 0 / 0 / 125 / 133 | 146 (119) | 0/0 insufficient | 0/125 · 0.00 [0.00, 2.98] |
| signals | 0 | 0 | 0 / 0 / 0 / 0 | 0 (0) | 0/0 insufficient | 0/0 insufficient |
| tenders | 374 | 0 | 0 / 0 / 125 / 173 | 132 (76) | 0/0 insufficient | 0/125 · 0.00 [0.00, 2.98] |
| file | 750 | 0 | 0 / 0 / 500 / 174 | 374 (76) | 0/0 insufficient | 0/500 · 0.00 [0.00, 0.76] |
| bundle | 500 | 0 | 0 / 0 / 0 / 272 | 228 (228) | 0/0 insufficient | 0/0 insufficient |
| recommendation | 250 | 0 | 0 / 0 / 250 / 0 | 250 (0) | 0/0 insufficient | 0/250 · 0.00 [0.00, 1.51] |
| syndication | 250 | 0 | 0 / 0 / 250 / 0 | 152 (0) | 0/0 insufficient | 0/250 · 0.00 [0.00, 1.51] |
| buyer repost | 187 | 0 | 0 / 0 / 187 / 0 | 83 (0) | 0/0 insufficient | 0/187 · 0.00 [0.00, 2.01] |
| reprint | 250 | 0 | 0 / 0 / 250 / 0 | 250 (0) | 0/0 insufficient | 0/250 · 0.00 [0.00, 1.51] |
| spanish | 63 | 0 | 0 / 0 / 63 / 0 | 63 (0) | 0/0 insufficient | 0/63 · 0.00 [0.00, 5.75] |
| different host | 50 | 0 | 0 / 0 / 50 / 0 | 29 (0) | 0/0 insufficient | 0/50 · 0.00 [0.00, 7.13] |

## Reproduction and integrity

Run from the repository root with Node 22, existing project dependencies and local Git history containing both historical commits. The command creates a disposable source archive, checks the production diff, overlays only test files and verifies the self-contained historical qualifier before scoring. It reads no prior temporary files and runs no scheduler or external providers.

```sh
out=$(mktemp -d)
export ARCHIPELAGO_HOME="$out/home" ARCHIPELAGO_ALLOW_PAID=0
mkdir "$ARCHIPELAGO_HOME"
pnpm exec vitest run --maxWorkers=1 --minWorkers=1 src/__tests__/buying-intent-frozen.test.ts src/__tests__/buying-intent-reviewed.test.ts
sh src/__tests__/fixtures/buying-intent/reproduce.sh > "$out/assessed.json"
shasum -a 256 "$out/assessed.json"
```

The independent replay on Node 22.23.5 (Darwin arm64, one worker) passed seven tests, zero failed or skipped in 92.99 seconds, including 82.914 seconds for evaluation. Its raw output matched the earlier fixed-order run. Offline review checks passed nine tests, zero failed or skipped. Two offline scorings returned byte-identical JSON. These times document test execution only.

The JSON contains `report.rows`, `report.pairs`, buyer and request misses, restrictions and all source and subgroup measures, `pairSubgroups` and the original `replay` evidence. The [review bundle](reviewed.json.br) is Brotli-compressed UTF-8 JSON mapping relative names to original text, including both blind ballots, D's ballot, the conflict log, rubric, methods and D's manifest. The loader regenerates the blind packets from v1, verifies each input and retains the original ballots. D used directory as both source and type on 500 rows. The scoring projection removes only that repeated tag to prevent double counting. The [history bundle](history.json.br) holds only the compact JSON of the original report's `replayed` field. Provisional scores were discarded from this copy.

| Object | Git revision or SHA-256 |
|---|---|
| Product | `2b9c82ced1c613fdc9e445e3bc2243bc59980899` |
| Historical replay with v1 tests | `8e551c70a5e89b6c896b4345296f09f5d6cc2e2a` |
| D ballot | `e092654513b1a9c59652cc9e383181f1cdc93f63cd90a7c864b1245fc7805e60` |
| Review lock | `cd94d24ce4a4bebfe2d5c1ec801e1deef82d778df0c8947ba29ae2e6890a129f` |
| Original post-freeze file including provisional analysis | `a7111323b63bcb8b4c6aea8b6c9fd1c485c957ee459e01fc1ebc56303da5d5f3` |
| Compact raw replay | `4a597c09d6e260a002acb3ee27576af4efc43fc596923cb944956c9dd401e773` |
| Assessed JSON including final newline | `c5a4f360bc92af2dabd349c66430e8dce066e9d84c158a222363c209abf20604` |
