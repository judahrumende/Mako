# Delivery Coordinator evidence and rehearsal

## Start with the Business record

On acceptance, changed inputs, a milestone or a deadline, read the exact edition, requirements, payment conditions, due date and supported fulfilment methods. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[service-catalog.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/service-catalog.ts), [service-orders.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/service-orders.ts), [commercial-delivery-learning.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/commercial-delivery-learning.ts).

## Use the external methods selectively

- [obra/superpowers](https://github.com/obra/superpowers). Adapt verification-before-completion to service evidence.
- [frappe/erpnext](https://github.com/frappe/erpnext). Study partial fulfilment and delivery records.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Check one order with equal units and a cumulative sequence. Count a unit in each stage it reached. Pass the present payment or contractual release gate as 1 only with current evidence.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --promised 5 --verified 4 --transmitted 3 --accepted 2 --release-current 1
```

The illustrative case must return `eligible_for_release_review=1`. Change `release_current=0` and expect `eligible_for_release_review=0`. See [machine-readable cases](scripts/cases.json). Verify line identities and the release gate again before dispatch. A transmission with no acknowledgement stays open.

## Review what arithmetic cannot prove

Reverse a receipt between verification and release and block release. Corrupt an output and require a repair. Replay proof without duplicating delivery. These are manual scenario checks. The offline tool reads no live records and performs no actions.

On-time verified commitments divided by due commitments. Report unverified work, reopenings and late items.
