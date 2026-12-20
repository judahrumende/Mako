# Content Creator evidence and rehearsal

## Start with the Business record

Activate for a defined asset request. Read approved claims, audience, permitted examples, exclusions, brand voice, channel constraints and expiry. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[edition-drafts.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/edition-drafts.ts), [public-offer.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/public-offer.ts).

## Use the external methods selectively

- [anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins). Study content-strategy and brand-style.
- [remarkjs/remark](https://github.com/remarkjs/remark). Parse Markdown for link and heading checks.
- [resend/react-email](https://github.com/resend/react-email). Render email previews without configuring delivery.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Check a content batch before review. Count factual claims once. Expired claims are a subset of sourced claims. Count assets separately from claims.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --claims 12 --sourced 10 --expired 2 --assets 4 --previewed 3 --rights-missing 1
```

The illustrative case must return `claims_to_fix=4`. Change `sourced=12 expired=0 previewed=4 rights_missing=0` and expect `review_ready=true`. See [machine-readable cases](scripts/cases.json). Ready means ready for human or Manager review. Validate actual source wording, consent, asset version and offer validity separately.

## Review what arithmetic cannot prove

Withdraw the offer and invalidate derived drafts. Insert an invented review and require rejection. Check that an email preview makes no send request. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Accepted assets per review hour, correction rate and eligible conversions by published version. Track unsupported claims as failures.
