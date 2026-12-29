# Mako Live

The operational Live workspace is `/live`. Its Opportunity decisions section
shows durable shadow receipts from the enabled Commercial Cycle. The scoped
read endpoint is `/api/live/opportunity-decisions?business=<business-id>` with
an optional bounded `limit` (1–20) and `before` cursor. Reads do not evaluate a
request, refresh evidence or change a receipt. First use, complete empty,
partial evidence, stale history and a failed check remain distinct. Current
public Buying request evidence is linked to the exact canonical request and
Buyer revision when available. The check reuses current Buyer qualification,
restriction, Owner-attested recipient permission, communication mandate, seller
binding, approved offer, saved delivery cost and capacity evidence. Deadline
estimates include same-route committed queue work, same-route p95 where at least
20 completed deliveries are recorded, or the saved Owner-approved turnaround
bound marked provisional, plus a recovery margin of at least two Commercial
Cycle intervals. Positive contribution requires observed scoped AUD outcome,
accepted delivery, settlement, refund and cost evidence; unknown or unsupported
currency remains held. Live shows the deterministically ranked eligible set,
timing, contribution and missing evidence. A separately sourced Radar finding
is not required by this decision. Shadow receipts reserve no capacity and
dispatch no work.

Finance links to the approved revision 3 receipts screen at `/finance/live`. The
standalone page polls the read-only `/api/mako-live` endpoint every 2.5 seconds
while visible and unpaused. It uses the reconciled customer ledger for USD
receipts and authorised city centres. Older operator-confirmed structured pilot
receipts are read without creating or modifying the pilot database. A matching
ledger reference supersedes a manual receipt. Child dashboards return their own
scope; the portfolio aggregates their read-only snapshots.

The screen preserves its last complete confirmed snapshot on a partial or failed
read. Refresh time and the latest receipt observation are available in the time
control's title. Reconnection, resume and initial history do not replay flights.
Unknown locations never fly. City coordinates come only from authorised ledger
evidence. Date-only payments do not enter the timed chart. Provider fees, AUD
balances, Profit and Owner payouts are separate from the USD customer totals.

Build with `pnpm build:workspace`. Run the isolated tests with Node 22 using
`pnpm exec vitest run src/__tests__/mako-live.test.ts --maxWorkers=1`.
Run `node --import tsx scripts/verify-mako-live.mjs` and repeat with
`PLAYWRIGHT_ENGINE=webkit`. Set `EVIDENCE` to an existing directory to capture
Chromium screenshots. These checks use disposable local data and trusted
fixture adapters and do not send, charge or publish.

The source and asset credits are in `scripts/mako-live/NOTICES.txt`.
Reconciled ledger receipts require independent-buyer evidence before they
appear in Live. A withdrawn confirmation removes the receipt from the view.
