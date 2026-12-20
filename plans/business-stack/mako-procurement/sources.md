# Procurement Agent evidence and rehearsal

## Start with the Business record

Activate for a verified need, approved vendor scope, comparable quotes, budget and required delivery date. Read prior orders and pending commitments first. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[supplier-export.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/skills/supplier-export.ts), [commercial-mandate.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/commercial-mandate.ts), [portfolio-finance.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/portfolio-finance.ts).

## Use the external methods selectively

- [OCA/purchase-workflow](https://github.com/OCA/purchase-workflow). Study purchase approval and order workflow extensions.
- [frappe/erpnext](https://github.com/frappe/erpnext). Compare quotation, receipt and invoice records.
- [inventree/InvenTree](https://github.com/inventree/InvenTree). Map goods received to stock movements.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Compare one purchase line with matching units, cumulative accepted receipts and cumulative invoice quantity. Enter all invoice costs and the approved ceiling on the same basis.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --ordered 20 --accepted 10 --billed 20 --approved-cents 20000 --invoice-cents 20000 --terms-match 1
```

The illustrative case must return `unmatched_units=10`. Change `accepted=20` and expect `hold=false`. See [machine-readable cases](scripts/cases.json). No arithmetic discrepancy is not payment permission. Verify vendor, bank details, price per line, taxes, prior payments and approval digest independently.

## Review what arithmetic cannot prove

Replay submission after timeout and reconcile the original order. Change quantity after approval and invalidate it. Receive half the order and flag the invoice mismatch. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Delivered cost per conforming unit, on-time receipt, duplicate orders and unresolved discrepancies. Compare savings only against equivalent approved alternatives.
