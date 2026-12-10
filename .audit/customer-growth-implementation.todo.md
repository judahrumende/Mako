# Implement customer growth and demand validation

- [x] Read poteto-mode principles and both plans.
- [x] Phase A: frame the work around real customer evidence, immutable experiments, verified orders and contribution.
- [x] Phase B: implement verifiable units in dependency order.
  - [x] C1/D1: experiment and evidence accounting.
  - [x] C2/D2: versioned offer and quality.
  - [x] C3/D3/D4: acquisition and conversion.
  - [x] C4: settlement integration.
  - [x] C5: customer success.
  - [x] C6/D5: attributed economics.
  - [x] C7/D6: Chief decisions.
- [x] Phase C: verify implemented paths through actual entry points.
- [x] Phase D: maintain decision trail.
- [x] Phase E: verify integrated behavior and report remaining gates.

## Evidence and outstanding acceptance criteria

The checked items above describe implemented workflow areas, not completion of
every acceptance criterion in either plan.

- Node 22 typecheck passed. All 656 tests in 44 files passed on December 7.
- Shared MCP, qualified quote, separately paid repeat order, correction draft
  and approval, AUD mapped input, reconciliation after a new provider charge,
  and reversal are exercised by `business-mcp-sales.test.ts`.
- `sales-demand.test.ts`, `growth-policy.test.ts`, `growth-review.test.ts`,
  `growth-capital-hardening.test.ts`, and `growth-pilots.test.ts` cover local
  experiment, decision, and expansion rules.
- The 256 direct-transfer payment traces and card checkout/settlement fixtures
  passed. The manual finance fixture exercises replay of a netted adjustment.
  A final independent source review found no remaining high-severity issue in
  the six payment, sales and accounting files it reviewed.
- Chrome audit: `/var/folders/22/jsxqq4c945zb3crhsxz334d00000gp/T/archipelago-dashboard-proof-mdwlPq`.
- WebKit audit: `/var/folders/22/jsxqq4c945zb3crhsxz334d00000gp/T/archipelago-dashboard-proof-f9opqh`.
- The reproducible local performance probe is `customer-growth-perf.mjs`.
  The current-code run checked 20 warm requests per endpoint and dataset,
  with zero errors. There is no valid pre-change baseline.
- Knowledge graph refreshed and `git diff --check` passed for tracked changes.

Remaining gates:

- [ ] Complete plan-specific scenario coverage, including two independent
  renewal customers, all acquisition stop outcomes, and multi-process races.
- [ ] Complete source-level attribution of shared charges, purchases and owner
  labor. Unallocated costs remain visible; expense allocation relies on
  owner reconciliation and verified conversion evidence.
- [ ] Verify partner referral and fee evidence, bounce/complaint handling,
  and remaining customer timeline and distribution UX with the owner.
- [ ] Exercise an actual merchant statement, including original-batch
  adjustments and zero or negative net batches, which require manual review.
- [ ] Replace the stale scratch mutation harness with a current verification
  approach. The unchanged-source payment trace itself passes.
- [ ] Establish a comparable performance baseline, memory measurements and
  the remaining workload-specific latency gates; the current timings are
  descriptive only.
- [ ] Owner approval of identity, budget, connector, payment route and a
  permitted buyer channel. Obtain independent paid delivery and actual
  contribution before declaring commercial validation.
