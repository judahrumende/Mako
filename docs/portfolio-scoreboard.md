# Portfolio financial scoreboard

Open Settings, Commercial operations, Portfolio financial scoreboard. All five
USD customer targets share the immutable Commercial launch clock. The
original figure uses evidence recorded by the inclusive cutoff. The corrected
figure uses current evidence for payments made within the window. A later
refund can reduce the corrected figure while the original deadline result
remains visible. Date-only payments spanning a boundary require review.

The local Owner endpoint `GET /api/portfolio-scoreboard` returns the clock,
milestones, current customer totals, separate AUD accounting, and USD bank
evidence. It does not start a clock or change financial authority. No portfolio
data is returned from a child Business dashboard. #290 can use
`readPortfolioScoreboard(now)` from `src/commerce/portfolio-scoreboard.ts`.

The shared customer ledger exposes `independentAt`. Trusted adapters must
verify independence. Native orders need a separate Owner confirmation of the
buyer's legal identity and evidence, recorded through the scoreboard.
`POST /api/portfolio-scoreboard/independence` accepts a reference, buyerIdentity,
evidence, independent, approved and supersedes. A subsequent correction
requires the previous record ID. Settlement and fulfilment rules are unchanged.

The bank statement form records a dated Owner attestation, with opening funds,
outside inflows and outflows, withdrawals, obligations, matched customer credits
and Mako debits. The closing balance must reconcile. Credits must match
independent USD payment evidence after known fees. The displayed Mako amount
is net movement since opening. The opening funds are not presumed to be Mako
earnings. A changed payment can flag the statement for review. This is a
historical manual attestation, with no live bank connection or automatic
currency conversion. An absent statement, fee, cost or reconciliation remains
unknown. The bank balance gap does not establish that Mako earned that balance.

`POST /api/portfolio-scoreboard/bank-evidence` requires a local same-origin
Owner request and explicit approval. Statements are append-only and a
correction must name the latest statement ID. Neither endpoint moves money,
changes spending or expansion authority, or confirms an Owner payout.

Verify with the targeted tests in `src/__tests__/portfolio-scoreboard.test.ts`
and `src/__tests__/customer-checkout.test.ts`. Run
`node --import tsx scripts/verify-portfolio-scoreboard.mjs` after
`pnpm build:workspace` for disposable browser checks.
