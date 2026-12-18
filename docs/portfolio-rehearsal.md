# Portfolio lab

The lab runs the six local phases in the [launch plan](launch-plan.md). All orders, statements, roles and money in the lab are fictional. It has no provider dispatch, customer messaging, automatic billing, bank connection or live migration. Its countdown is a practice clock. No real goal starts here.

## Start a disposable session

Use Node 22 from the repository root.

```sh
export PATH=/opt/homebrew/opt/node@22/bin:$PATH
pnpm build:workspace
node --import tsx scripts/money-preview.mjs --serve
```

Open the printed loopback URL and choose **Settings → Private rehearsal → Open portfolio lab**, or append `/portfolio`. The surrounding demo workspace has its own example wallet. It is separate from the A$20 lab. Stopping the preview discards its temporary data. In the normal local dashboard, the lab uses a dedicated `private-practice.db` under the fleet directory. Its state survives dashboard restarts. It is outside the live finance ledger and the normal fleet backup allowlist.

## Walk through a sale

1. Review both fictional teams. **Launch practice** applies the displayed mapping and starts the sample clock. Each Manager has a distinct business. The Chief shares a single A$10 spending allowance with A$10 protected. Opening the screen alone leaves the clock in setup.
2. In the Judge section choose **Compare requests**. Inspect both cases, challenges and replies. Reserving the winning A$6 request is a separate decision. Keep that hold for this exercise.
3. Choose Paperbark's **View shop**. Keep both tabs open. Allow a reply, request a quote and approve it in the dashboard. Return to the buyer tab and refresh if needed. Read the terms, authorise the two supplied files and accept the quote.
4. Match the sample deposit in the dashboard. The Owner total stays at zero. Release the paid stage. Refresh the buyer tab, inspect the results and accept delivery. Both shops offer an optional split payment. Choose it at enquiry to test two separately matched stages. Quotes and delivery acceptance are scoped to the original buyer browser. Reopen shop links from the current dashboard after a restart.
5. Verify the separate sample Owner receipt. With an A$299 order, no costs and the A$6 hold, the first receipt can cover A$293. Release the hold to verify the remaining A$6. The two records use the same order and together cannot exceed available earnings. Choosing **Record cost** consumes that hold instead. Never supply actual bank details or use these fictional receipts as proof of funds.
6. Expand **Order details** and reverse the sample credit. Inspect **Receipt history**. Both receipts remain in the history and stop counting toward the payout target. The dashboard wallet remains unchanged.
7. Advance seven days. Check the missed A$1,000 milestone and its recovery plan, then reload. Pausing stops eligible work and leaves deadlines intact. The timer opens the payout details. Use **Hide clock on other pages** to limit the practice timer to this screen.
8. Open **Team review → Practice a handover**. Score the sample Analyst, hear both sides and request the independent finding. The Chief can retain and retrain or transfer responsibilities to Reviewer after open commitments are resolved. These are scripted scenarios. The Judge never authorises a purchase.

## Evidence and boundaries

- The buyer server listens on a different loopback port and serves only the approved sample material. Consent, terms, invoice references, deliveries and reversal events remain attached to the order. There is no public storefront or inbox. The sample statement adapter models a second confirmation. It cannot independently observe Westpac.
- The scheduler checks due work while the dashboard runs, coalesces missed intervals and retains original deadlines. The daily experiment uses observed sample orders. No enquiry means no evidence. The exercise does not infer market demand from visits. Profit at three calendar months uses fulfilled earnings less recorded costs. Its deadline is independent of the payout milestones.
- The capacity test uses four SQLite writers and 100 Manager identities. Exactly 50 requests of A$0.20 can reserve the A$10 allowance. This tests concurrent reservations only. It establishes no rate of customer acquisition, AI concurrency or forecast earnings.
- The restore test takes a SQLite backup of the isolated exercise while paused and checks restart after eight simulated days. A normal production backup does not include this private exercise.

## Repeat the checks

```sh
pnpm typecheck
pnpm exec vitest run src/__tests__/{portfolio-authority,portfolio-finance,portfolio-restore,storefront,operations,owner-clock,practice-portfolio,practice-order,report-order-pay-gate}.test.ts
node --import tsx scripts/verify-portfolio-rehearsal.mjs
node --import tsx scripts/verify-portfolio-lab.mjs
node --import tsx scripts/verify-portfolio-clock.mjs
node --import tsx scripts/verify-tab-navigation.mjs
node --import tsx scripts/verify-cloud.mjs portfolio /tmp/archipelago-cloud
PLAYWRIGHT_ENGINE=webkit node --import tsx scripts/verify-cloud.mjs portfolio /tmp/archipelago-cloud
```

The browser lab checks both themes and widths, keyboard disclosure, reduced motion on mobile, distinct origins, independent SQLite receipt totals, duplicate settlement, hold release, reversal, recovery, handover and wallet isolation.
