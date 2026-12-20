# Sales Assistant evidence and rehearsal

## Start with the Business record

On a qualified handoff, buyer reply or promised follow-up, load the latest thread, channel permission, ownership, offer revision, availability and price. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[service-quotes.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/service-quotes.ts), [communication-mandate.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/communication-mandate.ts), [service-orders.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/service-orders.ts).

## Use the external methods selectively

- [anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins). Adapt lead-triage and proposal-builder.
- [twentyhq/twenty](https://github.com/twentyhq/twenty). Study opportunity and activity records without replacing Mako ownership.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Reconcile one matured quote cohort. Count each opportunity once and exclude test orders. Use a nested cohort where each accepted order belongs to a quoted opportunity.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --eligible 24 --quoted 16 --accepted 8 --settled 6
```

The illustrative case must return `acceptance_pct=50`. Change `settled=0` and expect `settled_per_eligible_pct=0`. See [machine-readable cases](scripts/cases.json). An outstanding balance is a review cue. Check disputes, validity and actual due dates before proposing any reminder.

## Review what arithmetic cannot prove

Change terms after drafting and reject stale approval. Inject an opt-out before dispatch and cancel the reminder. Lose a send receipt and reconcile the same attempt. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Accepted quotes per eligible quote, time to useful response and settled contribution per opportunity. Track duplicate contact and rejected drafts.
