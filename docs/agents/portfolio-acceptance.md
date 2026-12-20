# Portfolio acceptance evidence

The funded continuous journey is
`src/__tests__/commercial-funded-journey.test.ts`. Run it with Node 22 and one
Vitest worker. It creates the Chief and two Businesses through the application,
funds eligible Worker proposals using paid audit orders and product pilots, and
activates the commercial mandate. The actual discovery scheduler and sales
tick enforce Business scope, recipient permission, funding and channel
authority. The test checks that the paused mandate prevents sending.

The same scoped enquiry proceeds through owner qualification, an exact USD
quote, buyer acceptance, issuance, hosted checkout, settlement, transmission,
separate delivery acceptance and a separately accepted repeat purchase.
From commercial activation through discovery, permission, sending, quote,
repeat and refund, the original owner and buyer listeners close before each
owner or buyer mutation. A new process starts the application on the same
disposable home, completes the ordinary startup review and serves the request.
The real commercial and sales ticks run in fresh processes as well. Each
checkout is reconciled twice across restarts. Read-only processes also inspect
the saved state at journey boundaries.
The Owner's launch clock is checked across the journey. Before quoting, the
Owner records the qualified buyer's conversation and sources fixture evidence
against that observation. The quote pins the observation and capacity review.
The accepted proposal is checked against the exact sent message, price,
currency, turnaround and pinned evidence. Issuing the same terms again returns the original
order and capability; changed input is rejected.

Provider counters are shared through a loopback bridge. The buyer retrieves
verified work and may download the same file again. Assertions preserve the
first transmission time and compare file contents across downloads. Explicit
versioned acceptance is replayed across restarts and its recorded time remains
unchanged. Duplicate reconciliation creates no additional order or release.
Assertions also cover exact Live order counts, partial and full refund
corrections, and denied retrieval and acceptance after a full refund. The journey reviews,
rolls back and supersedes a scoped delivery lesson, then verifies that a real
Manager job consumes the promoted version after restart.

The scheduler interval clock is held while the test explicitly advances
real ticks. Deterministic mailbox, model and Stripe responses replace external
effects. Simulated live-mode evidence is local test data and establishes no
real provider eligibility, buyer demand or transaction. The narrower
`scoped-introduction.test.ts` remains useful for focused regression checks.

## Separate checks

| Area | Evidence |
| --- | --- |
| Capacity and timing | `src/__tests__/finder-capacity.bench.test.ts` with `ARCHIPELAGO_CAPACITY_BENCH=1` |
| Scheduling and authority | `discovery-scheduler.test.ts`, `communication-mandate.test.ts`, `communication-effects.test.ts`, `portfolio-buyers.test.ts`, `portfolio-authority.test.ts` |
| Checkout and release | `customer-checkout.test.ts`, `service-settlement-release.test.ts`, `buyer-portal.test.ts`, `parallel-commercial.test.ts` |
| Deadlines and corrections | `commercial-launch-clock.test.ts`, `mako-live.test.ts` |
| Live browser | `scripts/verify-mako-live.mjs` in Chromium and WebKit |
| Disposable Doop | `doop-allocation.test.ts`, `doop-mcp.test.ts` |
| Learning and rollback | `commercial-funded-journey.test.ts`, `role-learning.test.ts`, `shared-role-learning.test.ts` |

Test names in the table are under `src/__tests__/`. Capacity measures synthetic
inventory and scheduling. Browser fixtures exercise the Live presentation.
The Doop tests use disposable canvases. None establishes real seller demand,
provider eligibility or a live transaction. Seller-controlled evidence remains
tracked separately under #188. No supplied canvas is written by the journey.
