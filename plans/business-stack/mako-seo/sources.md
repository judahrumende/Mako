# SEO Agent evidence and rehearsal

## Start with the Business record

Activate when a Business controls a public site. Read a permitted URL list, sitemap, page HTML, approved service scope and optional Search Console exports. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[public-offer.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/public-offer.ts), [edition-publication.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/edition-publication.ts).

## Use the external methods selectively

- [GoogleChrome/lighthouse](https://github.com/GoogleChrome/lighthouse). Use Lighthouse for local technical audits.
- [googleapis/google-api-nodejs-client](https://github.com/googleapis/google-api-nodejs-client). Consider scoped Search Console reads.
- [coreyhaines31/marketingskills](https://github.com/coreyhaines31/marketingskills). Adapt seo-audit for intent and page coverage.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Triage unique public URLs. Count each URL once by its earliest failing check. Exclude private, intentionally hidden and out-of-scope pages from the denominator.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --public-targets 100 --fetched 90 --fetch-fail 5 --blocked 4 --wrong-canonical 3
```

The illustrative case must return `passed_observed=78`. Change `fetched=0 fetch_fail=0 blocked=0 wrong_canonical=0` and expect `coverage_pct=0`. See [machine-readable cases](scripts/cases.json). Fetched includes attempted URLs with known HTTP failures. Passing observed checks cannot demonstrate search engine indexing or revenue.

## Review what arithmetic cannot prove

Exclude private pages and intentional noindex pages. Break the sitemap and retain partial results. Verify a canonical correction on a preview without publishing. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Qualified organic enquiries and settlements by landing page. Track observed indexing separately from audit scores.
