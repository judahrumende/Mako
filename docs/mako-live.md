# Mako Live

Finance links to the approved revision 3 screen at `/finance/live`. The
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
`pnpm exec vitest run src/__tests__/mako-live.test.ts --maxWorkers=1 --minWorkers=1`.
Run `node --import tsx scripts/verify-mako-live.mjs` and repeat with
`PLAYWRIGHT_ENGINE=webkit`. Set `EVIDENCE` to an existing directory to capture
Chromium screenshots. These checks use disposable local data and trusted
fixture adapters and do not send, charge or publish.

The source and asset credits are in `scripts/mako-live/NOTICES.txt`. The
portfolio scoreboard's independent-buyer evidence field must also be applied
to Live eligibility when the #288 ledger change is integrated. Tests and the
browser fixture should then include that evidence for eligible receipts and
confirm that an unverified buyer remains excluded.
