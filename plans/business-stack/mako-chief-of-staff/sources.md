# Chief of Staff evidence and rehearsal

## Start with the Business record

On a material portfolio change or the daily review, read approved mandates, funds, outstanding obligations, risk and verified contribution. Use only permitted summaries across Businesses. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[chief-cycle.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/chief-cycle.ts), [commercial-cycle.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/commercial-cycle.ts), [verified-growth-profit.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/verified-growth-profit.ts).

## Use the external methods selectively

- [openai/openai-agents-js](https://github.com/openai/openai-agents-js). Study handoff boundaries without adding a second runtime.
- [apache/superset](https://github.com/apache/superset). Compare aggregate reporting layouts without deploying a warehouse.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Protect existing obligations before considering new portfolio spending. Use one currency and time window. Enter the remaining approved limit before subtracting open commitments.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --remaining-cents 10000 --protected-cents 2500 --reserved-cents 4500 --proposal-cents 4000
```

The illustrative case must return `shortfall_cents=1000`. Change `reserved_cents=9000` and expect `existing_deficit_cents=1500`. See [machine-readable cases](scripts/cases.json). A shortfall goes to the Chief as a reduction or deferral decision. No positive balance grants spending authority.

## Review what arithmetic cannot prove

Pause during selection and confirm dispatch stops. Simulate the same buyer at two brands and verify only the existing owner may proceed. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Overdue commitments and owner decisions per completed order. Reject savings that come from silently dropping work.
