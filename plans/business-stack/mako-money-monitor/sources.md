# Money Monitor evidence and rehearsal

## Start with the Business record

On a receipt, invoice, cost, refund, dispute or due date, read scoped order terms, payment events, statement references and recorded costs. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[customer-payment-ledger.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/customer-payment-ledger.ts), [portfolio-finance.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/portfolio-finance.ts), [verified-growth-profit.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/verified-growth-profit.ts).

## Use the external methods selectively

- [anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins). Use invoice-chase for reminder context only.
- [InvoicePlane/InvoicePlane](https://github.com/InvoicePlane/InvoicePlane). Compare invoice and payment associations without adding another ledger.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Calculate one-currency cash contribution after known attributable costs. Enter settlements before reversals. Include known fees once. Pass costs_complete as 0 when any attributable charge is unresolved.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --settled-cents 10000 --reversed-cents 2000 --direct-cents 4500 --freight-cents 1200 --fees-cents 300 --other-cents 0 --costs-complete 0
```

The illustrative case must return `after_known_costs=2000`. Change `costs_complete=1` and expect `complete_contribution=2000`. See [machine-readable cases](scripts/cases.json). Null means unknown. Contribution excludes general overhead unless explicitly included. Never use this calculation to confirm a bank receipt.

## Review what arithmetic cannot prove

Test partial payment, duplicate statement, wrong currency and a late reversal. Remove cost evidence and verify profit becomes unknown. A dispute stops reminders. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Unmatched cash by age, false reminders, contribution after recorded costs and share of orders with complete costs.
