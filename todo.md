# Fix: "Automaton makes no money" + money-losing topup loop

Goal: make the runtime actually able to earn USDC, prove what it earned, and stop it
burning USDC on failed credit grants.

## Research findings (evidence)

| # | Criticism | Source | Verified in code |
|---|---|---|---|
| 1 | No agent has ever been shown to be self-sustaining | GH #335 | yes: 0 inbound payment tools in `src/agent/tools.ts` (75 tools) |
| 2 | Vendor lock-in to Conway Cloud | bv7x.ai/blog12, starlog.is | partially mitigated already (`src/inference/`, `src/ollama/`) |
| 3 | Auto-topup pays repeatedly when the credit grant 500s | GH #427, #408, #307 | yes: 3 call sites, cooldown only, no breaker |
| 4 | No revenue accounting, no audit trail | GH #335 | yes: no revenue table, no P&L |
| 5 | exec + wallet in one process, prompt-injection can drain wallet | starlog.is | out of scope for this pass |
| 6 | Docs are a manifesto, no implemented/experimental split | bv7x, starlog | fixing in README |

## Feature playbook (revenue storefront)

1. Trace the affected subsystem. [done: tools.ts, x402.ts, schema.ts, database.ts]
2. `architect` for the shape. [done: shapes below]
3. Throughput checkpoint as four todo items.
   - Blocking first steps: schema v12 + revenue domain types land before anything else.
   - Independent workstreams: revenue storefront (W1) and topup breaker (W2) are disjoint files.
   - Shared mutable state: both work in separate worktrees; `tools.ts` is W1-only, W2 exposes a helper and the lead wires it.
   - Smallest safe decomposition: two owners, because the two slices produce independent artifacts.
4. Delegate code-writing with a named data shape. [W1, W2 dispatched]
5. Verify on the matching surface: run a real x402 round trip against a local server.
6. Rebase into small ordered commits.
7. Contested design? no.
8. Opening a PR. skip: user asked for a local fix in their clone, no remote push.

## Bug fix playbook (topup burns USDC)

1. Reproduce on the matching surface. [mock API that settles then 500s the grant]
2. Binary-search the cause. [root cause: no failure gate at any of 3 call sites]
3. Plan the fix. [focused-fix exception: one subsystem, no interface/schema change]
4. Verify on the same surface.
5. Failing repro lands before the fix.
6. Opening a PR. skip: local fix, no remote push.

## Data shapes (locked before code)

Offer = { slug, title, description, priceMicros, source: {kind:'file'|'upstream', ref, contentType}, active }
RevenueEvent = { id, offerSlug, payer, amountMicros, network, nonce, txHash?, status:'settled'|'failed' }
Replay guard = UNIQUE(network, nonce) in the table, not in app logic.
TopupGuard = { consecutiveFailures, trippedAt, lastFailure, lastAttemptAt }

## Tasks

- [x] Research criticisms (web + GitHub issues)
- [ ] W1: revenue module, schema v12, agent tools, system prompt, tests
- [ ] W2: topup circuit breaker, paid-but-uncredited detection, tests
- [ ] Integrate: wire `topup_credits` to clear guard, resolve conflicts
- [ ] Verify: full test suite green, typecheck clean, real x402 round trip
- [ ] README: implemented vs experimental, revenue audit section
- [ ] CLI: `automaton-cli revenue`
