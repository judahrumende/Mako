# First-sale readiness and disposable rehearsal

This is the bounded operator sheet for the first-sale slice in [Issue #375](https://github.com/judahrumende/Mako/issues/375). It records a proposed pilot and local fixture evidence. It does not record a buyer, permission, payment, delivery, sale, or payout as real.

## Candidate offer

| Field | Pilot hypothesis | Evidence / status |
| --- | --- | --- |
| Offer | CSV cleanup for a small Australian inventory or operations team that already has a CSV with duplicate or empty rows | The fixed service and promise are defined in [`service-catalog.ts`](../../src/commerce/service-catalog.ts). This is a hypothesis; no buyer demand or reach is verified. |
| Sample | `serviceInput("csv-cleanup")` is the synthetic `sku,price` sample with a duplicate row; the existing validator and generator produce `cleaned.csv` | [`service-samples.ts`](../../src/commerce/service-samples.ts), [`service-catalog.ts`](../../src/commerce/service-catalog.ts). It contains no customer input. |
| Supported input | One non-empty CSV, unique headers, consistent column counts, 1 to 1,000 data rows, no more than 64 KiB. The transform trims field edges, removes empty and exact duplicate rows, and escapes formula-like cells. | [`service-catalog.ts`](../../src/commerce/service-catalog.ts). Workbooks and broader analysis are outside this scope. |
| Price and currency | Proposed fixed price A$49.00 AUD for one file | The catalogue price is AUD 4,900 cents in [`service-catalog.ts`](../../src/commerce/service-catalog.ts); the quote path pins accepted terms in [`service-orders.ts`](../../src/commerce/service-orders.ts). This is configured offer evidence, not a market-tested price. |
| Delivery and correction | **Proposed pilot wording, pending seller/legal review:** deliver one verified `cleaned.csv` within one business day after exact cleared settlement and receipt of usable, approved input. If it fails the accepted scope, the buyer may request one correction within five business days of delivery. Scope changes are a new quote. State applicable cancellation/refund rights before acceptance. | The [offer contract](../../src/commerce/offer-contract.ts) specifies one business day and the input limits. The correction window is a proposal. Delivery/download and explicit buyer acceptance are recorded separately in [`commercial-operation.md`](../commercial-operation.md#completing-orders) and [`buyer-portal.test.ts`](../../src/__tests__/buyer-portal.test.ts). Do not quote the proposed timings until capacity and obligations are verified. |
| Tax | **Unverified for a real seller.** Confirm the seller's registration, invoice treatment, applicable tax and any platform/payment fees with the responsible adult/accountant before quoting. The test fixture's identity and tax setting are synthetic and are not seller evidence. | Product code describes the price, not a real seller's tax status. Do not infer tax treatment from a fixture. |
| Capacity | **Unverified for a real seller.** Measure available time, direct cost, quality-review time and realistic deadline before enabling this service. The 20-minute/48-hour value in the settlement fixture is test setup only. | `service-settlement-release.test.ts` creates synthetic capacity. It is not pilot readiness evidence. |
| Stop rule | Stop before sending or taking work if seller entitlement/receiving account, tax, exact scope/input rights, capacity, payment, or delivery checks are unresolved. After any payment uncertainty or reversal, hold delivery and reconcile the original order; do not retry a charge or create a second order. If eligible reach is absent, report it as unavailable/inconclusive. | Existing order and authority gates are exercised by the tests linked below. No new authority is created by this sheet. |

## Real readiness: still unverified

- **Seller entitlement:** no real legal seller identity or authority was inspected in this rehearsal.
- **Receiving account:** no account ownership, account status, or cleared deposit was checked. The local test bank record is synthetic.
- **Tax and fees:** no real seller tax position, GST registration, processor fee, FX, or applicable platform fee was verified.
- **Buyer:** no independent willing buyer or permitted channel was identified or contacted. There is no evidence of consent, eligible reach, a refusal, or demand.
- **Provider and work cost:** no live provider call or paid work occurred. Real attributable provider cost and Owner effort are unknown.
- **Payout:** no seller payout eligibility or payout was verified. Customer receipt, net contribution, and payout are separate evidence.

The current binding constraint is the absence of a verified seller/account and a willing independent buyer with recorded permission. The cheapest next permitted test is to have the authorized seller confirm the exact tax, account, capacity and delivery facts, then show this existing synthetic sample privately to one independently willing evaluator and record their specific feedback. Do not contact anyone until permission and channel are established. If no such evaluator is available, keep reach inconclusive; do not infer rejection.

## Disposable rehearsal commands

Run from the repository root with Node 22 and the repository's existing dependencies. These suites use local temporary databases and `.invalid` identities, synthetic provider/payment responses, and loopback listeners. They do not establish live eligibility or revenue.

```sh
export PATH=/opt/homebrew/opt/node@22/bin:$PATH
pnpm exec vitest run \
  src/__tests__/commercial-customer.test.ts \
  src/__tests__/service-settlement-release.test.ts \
  src/__tests__/buyer-portal.test.ts \
  src/__tests__/customer-checkout.test.ts --maxWorkers=1
```

| Rehearsal assertion | Executable evidence |
| --- | --- |
| The separate A$299 catalog scenario requires the exact invoice amount and rejects a repeat draft after dispatch | [`commercial-customer.test.ts`](../../src/__tests__/commercial-customer.test.ts), through the shared public-route fixture in [`commercial-customer-scenario.ts`](../../src/__tests__/fixtures/commercial-customer-scenario.ts) |
| Synthetic sample produces an artifact but no receipt; a mismatched amount is rejected; replaying the exact fixture receipt leaves one ledger payment | The #375-specific test in [`service-settlement-release.test.ts`](../../src/__tests__/service-settlement-release.test.ts) |
| Reversal suspends further access; explicit buyer acceptance is a separate recorded step and remains historical evidence after reversal | [`buyer-portal.test.ts`](../../src/__tests__/buyer-portal.test.ts) |
| Test checkout is not treated as live settlement; seller/currency/amount boundaries and duplicate attribution are checked | [`customer-checkout.test.ts`](../../src/__tests__/customer-checkout.test.ts) |

For the wider actual HTTP buyer-download route, run [`service-journey.test.ts`](../../src/__tests__/service-journey.test.ts) separately. It uses the real dashboard and isolated buyer listener with local fixtures. None of these suites proves public hosting, bank access, an independent customer, real fees, or a real Accepted sale.

## Evidence to collect for an actual Accepted sale

Keep redacted evidence references, dates, scope, and evidence class only. Do not put credentials, bank details, buyer contact data, or private source files in GitHub or this repository.

1. Record seller authority and the receiving account confirmation separately from local configuration. Confirm exact seller identity, settlement currency, tax treatment, and allowed channel with current evidence.
2. Record one willing independent buyer's actual permission and its scope before any permitted communication. Preserve the exact approved offer, quote revision, buyer-approved input, price, currency, tax basis, and acceptance reference.
3. Match one unique **cleared** customer payment to that seller, order, amount and currency. An invoice, checkout creation, authorization, test capture, pending transfer, duplicate receipt, or later reversed receipt is not cleared-sale evidence.
4. Verify the generated artifact against the accepted input and contract. Release only while settlement remains active. Record delivery separately from explicit acceptance; keep corrections, refunds, disputes and reversals visible.
5. Reconcile receipt less tax, processor/FX fees, direct provider cost, direct labor and other attributable costs. Keep unknown amounts unknown. Report verified seller payout separately from customer receipt.
6. If any external fact is unavailable, report only the engineering rehearsal as verified and leave real-sale proof outstanding under #188. Do not close the live proof on fixture success.
