# Marketing Agent evidence and rehearsal

## Start with the Business record

Activate when an approved offer has spare capacity, an eligible audience and an observable conversion. Read prior performance, channel permissions, budget and the offer version. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[commercial-growth-plan.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/commercial-growth-plan.ts), [channel-selection.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/channel-selection.ts).

## Use the external methods selectively

- [coreyhaines31/marketingskills](https://github.com/coreyhaines31/marketingskills). Use campaign and conversion planning methods.
- [plausible/analytics](https://github.com/plausible/analytics). Consider aggregate referral measurements.
- [anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins). Adapt marketing-monday to a bounded review.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Estimate campaign contribution against a comparable holdout. Use equal observation time, disjoint groups and reconciled contribution before this campaign cost.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --exposed 200 --control 100 --exposed-cents 20000 --control-cents 7000 --spend-cents 5000
```

The illustrative case must return `observed_excess_cents=1000`. Change `control=0` and expect `observed_excess_cents=null`. See [machine-readable cases](scripts/cases.json). Without comparable groups report only attributed results. Check spillover, capacity, seasonality and the return window.

## Review what arithmetic cannot prove

Remove spare capacity and suppress launch. Attribute the same sale to two campaigns and count it once. Expire the offer and withdraw scheduled drafts. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Incremental settled contribution against a comparable group after spend. Without a defensible comparison, report attributed sales only.
