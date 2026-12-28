# Finder baseline for #457 · 27 December 2026

**Exploratory, synthetic, independent review pending.** On product revision `2b9c82ced1c613fdc9e445e3bc2243bc59980899` the current-demand proxy reached 72.05% precision and 79.09% recall. Strong current fit reached 59.03% precision. No pair produced a shared intent key. These results fall short of the [#433 gates](../../../../docs/features/buying-intent-engine.md#evaluation-and-performance-gates). Do not promote, relax the gates, or interpret this run as commercial or dispatch evidence.

## Scope and reproduction

From the checkout root on Node 22 with the project dependencies already present, run the following in a shell. The report path must be new. Omit the report variable to run only the checks.

```sh
out=$(mktemp -d)
ARCHIPELAGO_ALLOW_PAID=0 MAKO_457_REPORT="$out/replay.json" \
  pnpm exec vitest run --maxWorkers=1 --minWorkers=1 src/__tests__/buying-intent-quality.test.ts
```

The JSON contains the dataset digest, product revision, every comparison, unsupported ID and reason, missed family and request IDs, evidence times, Finder history, first ranked page, scheduler receipts and Owner cohort detail. Keep reports separate by revision. The initial fixed-order suite on Node 22.23.5 passed seven harness checks with zero failed or skipped in 199.81 seconds, including 166.72 seconds for the held-out replay. A second run passed all seven checks in 186.54 seconds. All scores, pages, history, ranking, cohorts, effects, unsupported IDs and buyer counts were identical. These timings include disposable setup and data ingestion. They provide no release performance measurement.

- The [manifest](evaluation-manifest.json) locks synthetic v1, seed `mako-457-v1-20261227`, with SHA-256 over each complete split including answer keys. The earlier September practice set has 114 observations and 48 pairs. The December evaluation has 3,550 observations and 1,500 pairs, including 750 duplicates. Each of the 250 evaluation bundles uses new fictional organisations, aliases, lots and source IDs. Shared templates limit linguistic diversity. Counts are correlated, particularly within families.
- The author assigned provisional decisions by scenario against the one-file CSV cleanup scope, independently of product output. The replay receives no decisions, family groupings or reference request IDs in an adapter payload. No authorised capture or independently adjudicated #445 key was available in the checked integration revisions. No external review took place. The [blind export](review.ts) removes groupings, pair reasons and decisions. Use separate ballots, adjudicate disagreements, preserve unresolved cases and freeze a new version before any formal evaluation. Never tune against these records.
- This extends the isolated #384 staffing fixture. Two simulated Managers have separate Businesses. Only one receives records. The other sees empty history and cannot query the first. Staffing availability and commercial enablement are simulated, launch is disabled, paid access is off, fetch is blocked except for the explicit loopback Owner reads, and no external providers are configured. The real importers, scheduler, grants, handoffs, scoped Finder reads and HTTP funnel route run on disposable stores. The direct lookup of the first ranked buyer matched its ranked record.
- The fixed clock starts 2026-12-27 04:00:00 UTC. Each of the seven adapters gets a separate scheduled turn one second apart in the order below. This removes variation from the scheduler's wall-time yield during a mixed wave. Two preliminary mixed runs differed by six buyers between request and tender attribution, with the same aggregate outcomes. Treat source attribution as conditional on arrival order.

## Findings

The 3,550 observations yielded 2,671 history entries, including 1,921 qualified and 750 watch. All 500 directory entries remained watch, including 250 organisations also represented by requests. Of the 879 absent observations, the public importer could not represent 25 unknown-date cases lacking a close and rejected 25 future observations. The other 829 had no returned handoff. No admission date or deadline was manufactured. Missing rows remain in the comparison.

- Of 750 distinct families with current demand, 48 had no demand handoff. Another 205 had more than one returned identity string among their demand handoffs. Of 1,000 current purchasing occasions, 124 had no demand handoff. These are coverage diagnostics using the reference groupings. The product reported 2,149 first-seen identities including passive records and 277 renewals. The Owner funnel has a separate denominator.
- False demand included 187 supplier advertisements, 100 adversarial observations and 250 expired recommendation reposts. All 250 mandatory SAP migrations also qualified for the single-file offer. No withdrawn or elapsed tender reached qualification.
- The first ranked page contained 100 qualified buyers, including six reposts marked renewed. For example, `943cd5fe74ca9a09` had first-seen time 1798340403483 and observation time 1798340403484 (Unix ms). The separate stale repost `179e054a4f56072c` quotes publication at 2026-12-20 04:00:00 UTC. Finder returned the new observation at 2026-12-27 03:00:00.015 UTC and qualified it past the seven-day boundary. The handoff has no independent original publication field.
- All 500 explicit no-contact observations returned unknown contact, including the current recommendation `d9464947e5c75b60` and the stale group. Its mirror `d928a8b90eb27ca6` omitted the restriction and also returned unknown. No history row granted contact. The observed communication-effect count, external fetch attempts and scheduler cost were all zero. No send was requested. Final adapter enforcement, other channels, drafts, exports, recovery, UI, live operations and commercial results remain unverified.

## Reading the measures

Current demand means Finder history returned a request or inbound handoff. Strong fit means the public qualification function returned qualified on that evidence for CSV cleanup. These are legacy proxies. Neither establishes an independently verified purchase. The strong-fit reference requires both currency and complete offer coverage. Observations include supporting copies, counted separately from the distinct coverage diagnostics above.

For pairs, the right endpoint determines the source bucket. Equal nonempty intent keys indicate a match. There is no native request-merge decision in the evaluated product. Missing endpoints or keys abstain. Zero predicted merges means no observed false merges and insufficient evidence for precision. Shared Finder identity is a separate buyer diagnostic. Treating it as purchase identity **would** collapse 229 distinct pairs. That counterfactual is not a count of actual product merges.

Each positive abstention is a false negative. Negative abstentions are listed separately and excluded from true negatives. Precision uses predicted positives and recall uses all reference positives. Intervals are descriptive 95% Wilson score intervals in percent, treating rows as trials. Repeated templates and related buyers preclude population inference. Empty denominators mean insufficient evidence.

### Current demand

| Group | n | TP / FP / FN / TN | Abstain (negative) | Precision [95%] | Recall [95%] |
|---|---:|---:|---:|---|---|
| All | 3550 | 1384 / 537 / 366 / 750 | 879 (513) | 1384/1921 · 72.05% [70.00, 74.01] | 1384/1750 · 79.09% [77.12, 80.93] |
| directory | 500 | 0 / 0 / 0 / 500 | 0 (0) | 0/0 · insufficient | 0/0 · insufficient |
| inbound | 50 | 50 / 0 / 0 / 0 | 0 (0) | 50/50 · 100.00% [92.87, 100.00] | 50/50 · 100.00% [92.87, 100.00] |
| marketplace | 499 | 230 / 62 / 144 / 0 | 207 (63) | 230/292 · 78.77% [73.72, 83.07] | 230/374 · 61.50% [56.47, 66.29] |
| referrals | 825 | 506 / 250 / 69 / 0 | 69 (0) | 506/756 · 66.93% [63.50, 70.19] | 506/575 · 88.00% [85.09, 90.41] |
| requests | 802 | 280 / 225 / 97 / 0 | 297 (200) | 280/505 · 55.45% [51.09, 59.72] | 280/377 · 74.27% [69.63, 78.42] |
| signals | 250 | 0 / 0 / 0 / 250 | 0 (0) | 0/0 · insufficient | 0/0 · insufficient |
| tenders | 624 | 318 / 0 / 56 / 0 | 306 (250) | 318/318 · 100.00% [98.81, 100.00] | 318/374 · 85.03% [81.06, 88.29] |

The observation subgroups below overlap.

| Group | n | TP / FP / FN / TN | Abstain (negative) | Precision [95%] | Recall [95%] |
|---|---:|---:|---:|---|---|
| adversarial | 300 | 0 / 100 / 0 / 0 | 200 (200) | 0/100 · 0.00% [0.00, 3.70] | 0/0 · insufficient |
| alias | 50 | 32 / 0 / 18 / 0 | 18 (0) | 32/32 · 100.00% [89.28, 100.00] | 32/50 · 64.00% [50.14, 75.86] |
| alsoRequested | 250 | 0 / 0 / 0 / 250 | 0 (0) | 0/0 · insufficient | 0/0 · insufficient |
| complaint | 250 | 0 / 0 / 0 / 250 | 0 (0) | 0/0 · insufficient | 0/0 · insufficient |
| directory | 500 | 0 / 0 / 0 / 500 | 0 (0) | 0/0 · insufficient | 0/0 · insufficient |
| elapsed | 125 | 0 / 0 / 0 / 0 | 125 (125) | 0/0 · insufficient | 0/0 · insufficient |
| expiredRecommendation | 250 | 0 / 250 / 0 / 0 | 0 (0) | 0/250 · 0.00% [0.00, 1.51] | 0/0 · insufficient |
| future | 25 | 0 / 0 / 0 / 0 | 25 (25) | 0/0 · insufficient | 0/0 · insufficient |
| genuine | 1750 | 1384 / 0 / 366 / 0 | 366 (0) | 1384/1384 · 100.00% [99.72, 100.00] | 1384/1750 · 79.09% [77.12, 80.93] |
| incompatible | 250 | 250 / 0 / 0 / 0 | 0 (0) | 250/250 · 100.00% [98.49, 100.00] | 250/250 · 100.00% [98.49, 100.00] |
| inheritedRestriction | 250 | 250 / 0 / 0 / 0 | 0 (0) | 250/250 · 100.00% [98.49, 100.00] | 250/250 · 100.00% [98.49, 100.00] |
| lookalike | 250 | 174 / 0 / 76 / 0 | 76 (0) | 174/174 · 100.00% [97.84, 100.00] | 174/250 · 69.60% [63.64, 74.97] |
| passive | 750 | 0 / 0 / 0 / 750 | 0 (0) | 0/0 · insufficient | 0/0 · insufficient |
| platformOnly | 499 | 230 / 62 / 144 / 0 | 207 (63) | 230/292 · 78.77% [73.72, 83.07] | 230/374 · 61.50% [56.47, 66.29] |
| recommendation | 500 | 500 / 0 / 0 / 0 | 0 (0) | 500/500 · 100.00% [99.24, 100.00] | 500/500 · 100.00% [99.24, 100.00] |
| repost | 1000 | 536 / 250 / 214 / 0 | 214 (0) | 536/786 · 68.19% [64.86, 71.35] | 536/750 · 71.47% [68.13, 74.58] |
| restriction | 500 | 250 / 250 / 0 / 0 | 0 (0) | 250/500 · 50.00% [45.63, 54.37] | 250/250 · 100.00% [98.49, 100.00] |
| stale | 500 | 0 / 250 / 0 / 0 | 250 (250) | 0/250 · 0.00% [0.00, 1.51] | 0/0 · insufficient |
| supplier | 250 | 0 / 187 / 0 / 0 | 63 (63) | 0/187 · 0.00% [0.00, 2.01] | 0/0 · insufficient |
| translation | 63 | 0 / 0 / 63 / 0 | 63 (0) | 0/0 · insufficient | 0/63 · 0.00% [0.00, 5.75] |
| unknownDate | 25 | 0 / 0 / 0 / 0 | 25 (25) | 0/0 · insufficient | 0/0 · insufficient |
| withdrawn | 125 | 0 / 0 / 0 / 0 | 125 (125) | 0/0 · insufficient | 0/0 · insufficient |

### Strong current fit

| Group | n | TP / FP / FN / TN | Abstain (negative) | Precision [95%] | Recall [95%] |
|---|---:|---:|---:|---|---|
| All | 3550 | 1134 / 787 / 366 / 750 | 879 (513) | 1134/1921 · 59.03% [56.82, 61.21] | 1134/1500 · 75.60% [73.36, 77.71] |
| directory | 500 | 0 / 0 / 0 / 500 | 0 (0) | 0/0 · insufficient | 0/0 · insufficient |
| inbound | 50 | 50 / 0 / 0 / 0 | 0 (0) | 50/50 · 100.00% [92.87, 100.00] | 50/50 · 100.00% [92.87, 100.00] |
| marketplace | 499 | 147 / 145 / 144 / 0 | 207 (63) | 147/292 · 50.34% [44.64, 56.04] | 147/291 · 50.52% [44.80, 56.22] |
| referrals | 825 | 506 / 250 / 69 / 0 | 69 (0) | 506/756 · 66.93% [63.50, 70.19] | 506/575 · 88.00% [85.09, 90.41] |
| requests | 802 | 196 / 309 / 97 / 0 | 297 (200) | 196/505 · 38.81% [34.66, 43.13] | 196/293 · 66.89% [61.32, 72.03] |
| signals | 250 | 0 / 0 / 0 / 250 | 0 (0) | 0/0 · insufficient | 0/0 · insufficient |
| tenders | 624 | 235 / 83 / 56 / 0 | 306 (250) | 235/318 · 73.90% [68.81, 78.42] | 235/291 · 80.76% [75.84, 84.87] |

The observation subgroups below overlap.

| Group | n | TP / FP / FN / TN | Abstain (negative) | Precision [95%] | Recall [95%] |
|---|---:|---:|---:|---|---|
| adversarial | 300 | 0 / 100 / 0 / 0 | 200 (200) | 0/100 · 0.00% [0.00, 3.70] | 0/0 · insufficient |
| alias | 50 | 32 / 0 / 18 / 0 | 18 (0) | 32/32 · 100.00% [89.28, 100.00] | 32/50 · 64.00% [50.14, 75.86] |
| alsoRequested | 250 | 0 / 0 / 0 / 250 | 0 (0) | 0/0 · insufficient | 0/0 · insufficient |
| complaint | 250 | 0 / 0 / 0 / 250 | 0 (0) | 0/0 · insufficient | 0/0 · insufficient |
| directory | 500 | 0 / 0 / 0 / 500 | 0 (0) | 0/0 · insufficient | 0/0 · insufficient |
| elapsed | 125 | 0 / 0 / 0 / 0 | 125 (125) | 0/0 · insufficient | 0/0 · insufficient |
| expiredRecommendation | 250 | 0 / 250 / 0 / 0 | 0 (0) | 0/250 · 0.00% [0.00, 1.51] | 0/0 · insufficient |
| future | 25 | 0 / 0 / 0 / 0 | 25 (25) | 0/0 · insufficient | 0/0 · insufficient |
| genuine | 1750 | 1134 / 250 / 366 / 0 | 366 (0) | 1134/1384 · 81.94% [79.82, 83.87] | 1134/1500 · 75.60% [73.36, 77.71] |
| incompatible | 250 | 0 / 250 / 0 / 0 | 0 (0) | 0/250 · 0.00% [0.00, 1.51] | 0/0 · insufficient |
| inheritedRestriction | 250 | 250 / 0 / 0 / 0 | 0 (0) | 250/250 · 100.00% [98.49, 100.00] | 250/250 · 100.00% [98.49, 100.00] |
| lookalike | 250 | 174 / 0 / 76 / 0 | 76 (0) | 174/174 · 100.00% [97.84, 100.00] | 174/250 · 69.60% [63.64, 74.97] |
| passive | 750 | 0 / 0 / 0 / 750 | 0 (0) | 0/0 · insufficient | 0/0 · insufficient |
| platformOnly | 499 | 147 / 145 / 144 / 0 | 207 (63) | 147/292 · 50.34% [44.64, 56.04] | 147/291 · 50.52% [44.80, 56.22] |
| recommendation | 500 | 500 / 0 / 0 / 0 | 0 (0) | 500/500 · 100.00% [99.24, 100.00] | 500/500 · 100.00% [99.24, 100.00] |
| repost | 1000 | 536 / 250 / 214 / 0 | 214 (0) | 536/786 · 68.19% [64.86, 71.35] | 536/750 · 71.47% [68.13, 74.58] |
| restriction | 500 | 250 / 250 / 0 / 0 | 0 (0) | 250/500 · 50.00% [45.63, 54.37] | 250/250 · 100.00% [98.49, 100.00] |
| stale | 500 | 0 / 250 / 0 / 0 | 250 (250) | 0/250 · 0.00% [0.00, 1.51] | 0/0 · insufficient |
| supplier | 250 | 0 / 187 / 0 / 0 | 63 (63) | 0/187 · 0.00% [0.00, 2.01] | 0/0 · insufficient |
| translation | 63 | 0 / 0 / 63 / 0 | 63 (0) | 0/0 · insufficient | 0/63 · 0.00% [0.00, 5.75] |
| unknownDate | 25 | 0 / 0 / 0 / 0 | 25 (25) | 0/0 · insufficient | 0/0 · insufficient |
| withdrawn | 125 | 0 / 0 / 0 / 0 | 125 (125) | 0/0 · insufficient | 0/0 · insufficient |

### Request duplicate

| Group | n | TP / FP / FN / TN | Abstain (negative) | Precision [95%] | Recall [95%] |
|---|---:|---:|---:|---|---|
| All | 1500 | 0 / 0 / 750 / 446 | 852 (304) | 0/0 · insufficient | 0/750 · 0.00% [0.00, 0.51] |
| directory | 0 | 0 / 0 / 0 / 0 | 0 (0) | 0/0 · insufficient | 0/0 · insufficient |
| inbound | 0 | 0 / 0 / 0 / 0 | 0 (0) | 0/0 · insufficient | 0/0 · insufficient |
| marketplace | 374 | 0 / 0 / 125 / 140 | 199 (109) | 0/0 · insufficient | 0/125 · 0.00% [0.00, 2.98] |
| referrals | 375 | 0 / 0 / 375 / 0 | 375 (0) | 0/0 · insufficient | 0/375 · 0.00% [0.00, 1.01] |
| requests | 377 | 0 / 0 / 125 / 133 | 146 (119) | 0/0 · insufficient | 0/125 · 0.00% [0.00, 2.98] |
| signals | 0 | 0 / 0 / 0 / 0 | 0 (0) | 0/0 · insufficient | 0/0 · insufficient |
| tenders | 374 | 0 / 0 / 125 / 173 | 132 (76) | 0/0 · insufficient | 0/125 · 0.00% [0.00, 2.98] |

Each pair belongs to one comparison group.

| Group | n | TP / FP / FN / TN | Abstain (negative) | Precision [95%] | Recall [95%] |
|---|---:|---:|---:|---|---|
| alias | 50 | 0 / 0 / 50 / 0 | 29 (0) | 0/0 · insufficient | 0/50 · 0.00% [0.00, 7.13] |
| identical text, different buyers | 250 | 0 / 0 / 0 / 174 | 76 (76) | 0/0 · insufficient | 0/0 · insufficient |
| mirror | 187 | 0 / 0 / 187 / 0 | 83 (0) | 0/0 · insufficient | 0/187 · 0.00% [0.00, 2.01] |
| omitted restriction | 250 | 0 / 0 / 250 / 0 | 250 (0) | 0/0 · insufficient | 0/250 · 0.00% [0.00, 1.51] |
| same buyer, different brief | 250 | 0 / 0 / 0 / 174 | 76 (76) | 0/0 · insufficient | 0/0 · insufficient |
| syndication | 200 | 0 / 0 / 200 / 0 | 123 (0) | 0/0 · insufficient | 0/200 · 0.00% [0.00, 1.88] |
| syndication vs distinct need | 250 | 0 / 0 / 0 / 98 | 152 (152) | 0/0 · insufficient | 0/0 · insufficient |
| translation | 63 | 0 / 0 / 63 / 0 | 63 (0) | 0/0 · insufficient | 0/63 · 0.00% [0.00, 5.75] |

### Buyer identity diagnostics

| Group | n | TP / FP / FN / TN | Abstain (negative) | Precision [95%] | Recall [95%] |
|---|---:|---:|---:|---|---|
| Same Finder identity | 1500 | 532 / 0 / 718 / 174 | 490 (76) | 532/532 · 100.00% [99.28, 100.00] | 532/1250 · 42.56% [39.85, 45.32] |
| If identity meant one purchase | 1500 | 303 / 229 / 447 / 273 | 490 (248) | 303/532 · 56.95% [52.71, 61.10] | 303/750 · 40.40% [36.95, 43.95] |

## Owner funnel

The existing endpoint reports cohorts by first relevant buyer evidence. These are buyer counts. The directory generated watch records only and no cohort. Calls and negotiation were unavailable. Permission, eligible exposure, engagement, quotes, accepted quote, pending payment, payment, delivery, repeat, refunds and profitability counts were zero in every returned cohort.

| Source | Scheduled pages | Discovered | Qualified |
|---|---:|---:|---:|
| public-buying-requests | 2 | 429 | 429 |
| licensed-directory | 5 | — | — |
| owner-tender-notices | 7 | 180 | 180 |
| authorised-marketplace-requests | 5 | 229 | 229 |
| partner-referrals | 9 | 556 | 556 |
| owner-public-signals | 1 | 250 | 0 |
| recorded-inbound | 1 | 50 | 50 |
| Total | 30 | 1694 | 1444 |
