# Run the commercial pilot

Use the built Archipelago CLI. Run `pnpm build` with Node 22 if you have not built the checkout. The `pilot` commands cover operator-reconciled USD sales. The separate `orders` commands cover manually confirmed AUD bank payments. Keep each sale in one ledger.

## Qualify a referral

1. Ask one partner to forward the [supplier-audit packet](supplier-audit-partner-packet.md). Only request an introduction after the buyer agrees.
2. Before invoicing, ask who owns supplier price updates, how often they occur, and which decision the audit would support. Confirm the approved payment rail and draft a scope with one supplier, comparable USD units, a due date, and corrections or refund terms.
3. Before there is an order, record the introduction, qualification, and any objection in private notes. Distinguish price, payment policy, scope, and timing. Once there is a quote, use the same pseudonymous buyer and introduction references in the ledger. Keep the contact and original evidence in the source system.

## Run the $299 audit

Export `sku,unit_price` with one row per SKU. `unit_price` must be a nonnegative USD decimal with up to two fractional digits. The command accepts UTF-8, optional BOM, standard line endings, and quoted values. It rejects duplicate SKUs and unsupported formats. Verify the supplier, effective dates, currency, SKU mapping, and pack units before issuing. Missing and added SKUs reflect the files; confirm their actual status with the buyer.

Save this example as `quote.json`. Use real private references for the live order. Set `rail` to `bank` if the buyer pays by bank transfer against an invoice.

```json
{
  "id": "audit-1",
  "kind": "audit",
  "rail": "card",
  "buyer": "buyer-1",
  "source": "partner:intro-1",
  "mappingId": "supplier-a-usd-each-v1",
  "scope": "Supplier A, USD per item, March and April exports",
  "priceCents": 29900,
  "maxCostCents": 10465,
  "nextUpdateOn": "2027-05-01"
}
```

```sh
node dist/index.js pilot open quote.json before.csv after.csv
```

`open` fixes the terms and hides the pinned report until full payment. Use your existing card provider or invoice system to issue the invoice. Verify the live receipt or bank deposit in the source account. Match the buyer, invoice, USD service amount, and settlement status. An open invoice, pending authorization, test payment, credit, or a paid label without cash evidence does not qualify. Use the actual transaction reference in a stable `account:transaction` namespace. Record the service amount before processor fees and exclude sales tax. A refund before release blocks the report.

Save the reconciled payment to `entry.json`, then record it and prepare the report:

```json
{"kind":"payment","ref":"stripe-live:payment-123","cents":29900}
```

```sh
node dist/index.js pilot record audit-1 entry.json
node dist/index.js pilot prepare audit-1
```

After reviewing the result, send it through the approved buyer channel. Before retrying an uncertain send, check that channel for the original message. Record its receipt with the `fingerprint` from `prepare`. Record the buyer's acceptance when you can point to their response. An identical entry is safe to replay. A changed entry with the same reference is rejected.

## Measure contribution and earn a repeat order

Record each entry in its own file or replace the contents of `entry.json` before each `pilot record` call.

| `kind` | Fields in addition to `kind` |
|---|---|
| `delivery` | `ref` for the sent message or platform submission, and `fingerprint` from `prepare`. |
| `correction-delivery` | `ref` for the corrected delivery, and `fingerprint` from `revise`. |
| `acceptance` | `ref` for the buyer response, and `accepted` as `true` or `false`. Record their final decision. |
| `cost` | Stable `ref`, `cents`, and `category` of `review`, `data`, `delivery`, `fees`, `labor`, or `other`. For `review`, also include integer `minutes` and submit its loaded cost. |
| `refund` | Source account refund `ref` and `cents`. Record only completed cash refunds. |
| `follow-up` | `ref` and `note` about what the buyer acted on and what they said about paying for another comparison. |

Use `pilot show audit-1` to see cash, refunds, costs, review minutes, and contribution to date. Contribution is net cash minus recorded direct costs. `overContributionBudget` flags when refunds plus costs exceed the quote's allowance. Add missing fees, labor, referral costs, and rework before interpreting it. The ledger does not compute overhead, tax, or accounting profit.

Use `pilot due 2027-05-01` to review delivered audits with a supplier update due by that date and no recorded follow-up. Ask which exception caused a decision. If the buyer agrees to another comparison, create a new quote with `previousOrderId: "audit-1"`, the same buyer, mapping and introduction references, new exports, and a distinct receipt. Try $199. Treat a different supplier, USD unit basis, or mapping version as a new offer. The first order shows a paid repeat only after the linked order has positive net cash.

If the buyer requests a correction before final acceptance, get approval for corrected inputs under the original mapping. Run `node dist/index.js pilot revise audit-1 APPROVAL_REF corrected-before.csv corrected-after.csv`. Send the revised result through the approved channel and record `correction-delivery` with the new fingerprint. The original delivery stays in the ledger. Record one final acceptance after the buyer reviews the latest version. Use the same procedure for an implementation correction.

## Deliver a funded implementation milestone

Quote one reusable two-column NetSuite saved-search export mapping. Ask the buyer to approve its supplier filter, USD/unit basis, export columns, two example snapshots, and the handoff test. Quote $750 as the first test. Agree to one correction pass, a due date, and no writes to the ERP. Price extra mappings or currencies separately.

1. Save an implementation quote with `kind: "implementation"`, `rail: "escrow"`, `priceCents: 75000`, and no audit follow-up fields. Use `pilot open implementation.json` without CSV files.
2. Check the milestone in the official workroom. Record `{"kind":"funding","ref":"market-live:milestone-123","cents":75000}` once the exact scope and amount are funded. If funding is withdrawn before release, record `funding-cancelled` with the withdrawal reference. Prepare will refuse further work against that order.
3. Run `node dist/index.js pilot prepare install-1 before.csv after.csv` to freeze the handoff. Supply the approved saved-search filter and column mapping, the two authorized CSVs, the report JSON, and the exact Archipelago build used. Have the buyer run `node dist/index.js pilot compare before.csv after.csv` in that build and confirm the fingerprint and expected changed, added, and missing SKUs. The command runs locally and does not need a ledger or ERP access.
4. Submit the work in the platform's required submission flow. Record its receipt as `delivery` with the pinned fingerprint. Record acceptance separately. When proceeds become available after any platform hold, record `{"kind":"payment","ref":"market-live:release-123","milestoneRef":"market-live:milestone-123","cents":75000}`. Record platform fees separately. The pilot supports one full release per order. Reconcile partial releases and disputes in the platform and accounting system.

The fleet ledger is `commercial-pilot.db` under `ARCHIPELAGO_HOME`. Keep it private. Use `node scripts/backup-restore.mjs backup SOURCE NEW_DESTINATION` for a consistent backup. Keep actual invoices, processor records, or customer communications outside the ledger.

Rehearse the complete flow in disposable state with `node scripts/verify-commercial-pilot.mjs`.
