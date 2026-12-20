# Partnership Finder evidence and rehearsal

## Start with the Business record

Activate for an approved partnership objective, audience, territory, exclusions and allowed commercial terms. Read existing partner and buyer ownership before research. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[portfolio-buyers.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/portfolio-buyers.ts), [discovery-source-referrals.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/discovery-source-referrals.ts).

## Use the external methods selectively

- [twentyhq/twenty](https://github.com/twentyhq/twenty). Study company relationships and activity history.
- [coreyhaines31/marketingskills](https://github.com/coreyhaines31/marketingskills). Use marketing and referral research methods.
- [anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins). Adapt lead-finder for complementary organisations.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Estimate referral exposure from independent settled sales. Exclude duplicates and ineligible amounts first. Apply reversals once. Enter the agreed illustrative fee in basis points, where 100 means one percent.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --eligible-cents 50000 --reversed-cents 10000 --rate-bps 750 --disputed 0
```

The illustrative case must return `illustrative_fee_cents=3000`. Change `disputed=1` and expect `illustrative_fee_cents=null`. See [machine-readable cases](scripts/cases.json). Uses downward rounding for illustration only. The agreement controls actual rounding, attribution and eligibility. Never issue a commission or promise payment.

## Review what arithmetic cannot prove

Test a self-referral, two claims for one sale and a reversed settlement. Block any commission promise without approval and exclude opted-out contacts. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Distinct independently settled referred orders after reversals and approved fees. Separate partner introductions from direct acquisition.
