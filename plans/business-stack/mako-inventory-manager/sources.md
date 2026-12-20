# Inventory Manager evidence and rehearsal

## Start with the Business record

Activate with tracked items, a dated inventory source, unit mappings and lead times. Read on-hand, reservations, quarantine, inbound orders, returns and sales history. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[supplier-export.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/skills/supplier-export.ts), [service-orders.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/service-orders.ts).

## Use the external methods selectively

- [inventree/InvenTree](https://github.com/inventree/InvenTree). Study stock movements, locations and allocations.
- [frappe/erpnext](https://github.com/frappe/erpnext). Compare replenishment and stock ledger concepts.
- [anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins). Adapt inventory-planner and restock.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Plan one SKU at one site by one date. On-hand includes reserved and quarantined units in separate buckets. Demand excludes already reserved units. Count only confirmed timely receipts.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --on-hand 18 --reserved 4 --quarantine 2 --inbound 3 --demand 20 --buffer 0 --pack 6
```

The illustrative case must return `proposed_units=6`. Change `inbound=8` and expect `proposed_units=0`. See [machine-readable cases](scripts/cases.json). Check intervening stockouts before relying on end-of-window totals. Escalate stale stock and uncertain inbound separately.

## Review what arithmetic cannot prove

Replay a return and count it once. Keep defective units quarantined. Separate two warehouses. A stale snapshot blocks a stock promise. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Stockout days, excess units, forecast error by item and emergency procurement cost. Flag periods with censored demand.
