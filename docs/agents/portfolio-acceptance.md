# Portfolio acceptance evidence

The continuous isolated journey is `src/__tests__/scoped-introduction.test.ts`,
under “runs a scoped enquiry through owner review, exact USD quote, settlement
and buyer delivery”. Run it with Node 22 and one Vitest worker. It uses two
funded fixture Teams, the real discovery scheduler and SQLite stores, a scoped
introduction, the Owner exception and Sales and Services HTTP routes, and the
separate buyer listener. It restarts both listeners at several boundaries.
A deterministic mailbox and Stripe HTTP adapter replace external effects.
It verifies a separately accepted repeat purchase and a partial refund in the
USD scoreboard. Its simulated live-mode provider evidence is local test data.

## Separate checks

| Area | Evidence |
| --- | --- |
| Capacity and timing | `src/__tests__/finder-capacity.bench.test.ts` with `ARCHIPELAGO_CAPACITY_BENCH=1` |
| Scheduling and authority | `discovery-scheduler.test.ts`, `communication-mandate.test.ts`, `communication-effects.test.ts`, `portfolio-buyers.test.ts`, `portfolio-authority.test.ts` |
| Checkout and release | `customer-checkout.test.ts`, `service-settlement-release.test.ts`, `buyer-portal.test.ts`, `parallel-commercial.test.ts` |
| Deadlines and corrections | `commercial-launch-clock.test.ts`, `mako-live.test.ts` |
| Live browser | `scripts/verify-mako-live.mjs` in Chromium and WebKit |
| Disposable Doop | `doop-allocation.test.ts`, `doop-mcp.test.ts` |
| Learning and rollback | `role-learning.test.ts`, `shared-role-learning.test.ts` |

Test names in the table are under `src/__tests__/`. Capacity measures synthetic
inventory and scheduling. Browser fixtures exercise the Live presentation.
The Doop tests use disposable canvases. None establishes real seller demand,
provider eligibility or a live transaction. Seller-controlled evidence remains
tracked separately under #188. No supplied canvas is written by the journey.
