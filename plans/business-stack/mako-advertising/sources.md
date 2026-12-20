# Advertising Agent evidence and rehearsal

## Start with the Business record

Activate only for an approved ad account, offer, audience, measurement method, currency, run window and spend ceiling. Start with read-only reports. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[commercial-mandate.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/commercial-mandate.ts), [verified-growth-profit.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/verified-growth-profit.ts).

## Use the external methods selectively

- [meta/facebook-nodejs-business-sdk](https://github.com/meta/facebook-nodejs-business-sdk). Evaluate Meta reporting through the Node SDK after terms review.
- [googleads/google-ads-python](https://github.com/googleads/google-ads-python). Use Google Ads Python examples as API references without adding a Python service.
- [anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins). Study ad-manager reporting.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Bound ad exposure within one authorised window. Pending spend must exclude amounts already reported. Include a conservative allowance for unreported delivery and currency conversion. Use fresh=0 for uncertain data.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --limit-cents 10000 --reported-cents 6300 --pending-cents 1800 --lag-cents 1200 --fresh 1
```

The illustrative case must return `review_headroom=700`. Change `fresh=0` and expect `review_headroom=null`. See [machine-readable cases](scripts/cases.json). Headroom is informational. With unknown exposure, stop new commitments and verify remote campaign state independently.

## Review what arithmetic cannot prove

Simulate concurrent budget claims and reject the excess. Lose a create receipt and reconcile by provider ID. Expire authority and block changes. Never treat a provider conversion as bank cash. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Confirmed contribution after advertising costs and maximum unresolved exposure. Track platform conversions separately.
