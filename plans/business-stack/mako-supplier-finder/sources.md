# Supplier Finder evidence and rehearsal

## Start with the Business record

Activate when a new item, service or supply interruption creates a sourcing need. Read specifications, delivery area, volume, required dates, exclusions and approved sources. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[supplier-export.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/skills/supplier-export.ts), [service-discovery.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/service-discovery.ts).

## Use the external methods selectively

- [frappe/erpnext](https://github.com/frappe/erpnext). Study supplier and quotation records.
- [open-contracting/standard](https://github.com/open-contracting/standard). Borrow tender and award vocabulary for public records.
- [adbar/trafilatura](https://github.com/adbar/trafilatura). Extract supplier terms from permitted pages.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Normalise one supplier quote to required units. Use one currency, the same destination and confirmed pack size. Enter all non-product charges once. Set terms_known=0 when any charge or term is uncertain.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --need 75 --pack 12 --minimum-packs 8 --pack-cents 1800 --extras-cents 2500 --terms-known 1
```

The illustrative case must return `landed_cents=16900`. Change `terms_known=0` and expect `landed_cents=null`. See [machine-readable cases](scripts/cases.json). Run once per supplier. Compare total cash committed and surplus units. Reject nonconforming options before ranking cost.

## Review what arithmetic cannot prove

Test a stale quotation, two trading names and conflicting pack sizes. A directory listing must never generate a purchase or automatic contact. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Verified comparable suppliers per request, time to a usable quote and subsequent delivery reliability.
