# Offer Analyst evidence and rehearsal

## Start with the Business record

At first launch or a material change, read the offer, capabilities, exclusions, historical versions, funnel stages, costs and de-identified objections. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[offer-validation.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/offer-validation.ts), [commercial-funnel.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/commercial-funnel.ts), [edition-drafts.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/edition-drafts.ts).

## Use the external methods selectively

- [anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins). Use growth-pulse and research synthesis.
- [PostHog/posthog](https://github.com/PostHog/posthog). Study funnel analysis on approved aggregate events.
- [coreyhaines31/marketingskills](https://github.com/coreyhaines31/marketingskills). Adapt customer research and conversion review methods.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Compare contribution per eligible opportunity for two matched offer cohorts. Use reconciled amounts in the same currency. Negative contribution is valid. Enter a minimum sample agreed before the trial.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --a-cases 20 --a-net-cents 10000 --b-cases 25 --b-net-cents 15000 --minimum-cases 20
```

The illustrative case must return `observed_delta_cents=100`. Change `a_cases=5` and expect `observed_delta_cents=null`. See [machine-readable cases](scripts/cases.json). The sample floor is a planning rule. An observed difference cannot prove causation. Check comparable acquisition mix, uncertainty and reversals.

## Review what arithmetic cannot prove

Mix two editions and verify separate cohorts. Remove discovery access and require unknown demand. One rejection cannot trigger repricing. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Settled contribution per comparable eligible opportunity and resolved contradictions. Report sample sizes and inconclusive outcomes.
