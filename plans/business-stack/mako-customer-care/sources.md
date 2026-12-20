# Customer Care evidence and rehearsal

## Start with the Business record

On an inbound case, verified delivery problem or documented renewal window, match account, buyer, order and thread before retrieving private history. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[customer-retention.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/customer-retention.ts), [service-delivery-evidence.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/service-delivery-evidence.ts).

## Use the external methods selectively

- [chatwoot/chatwoot](https://github.com/chatwoot/chatwoot). Study conversation assignment and status.
- [anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins). Adapt ticket-deflector and reactivate with separate permission checks.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Measure outcomes of a fixed support cohort at one cutoff. Count each case once. Reopened means cases previously closed that are open again at cutoff.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --cases 20 --ever-closed 16 --reopened 4
```

The illustrative case must return `still_open=8`. Change `reopened=0` and expect `resolved_pct=80`. See [machine-readable cases](scripts/cases.json). Separate severe incidents and unresolved disputes. A low reopen rate cannot establish satisfaction or marketing consent.

## Review what arithmetic cannot prove

Replay one ticket and open one case. Test a marketing opt-out with an inbound support request. A one-off buyer receives no scheduled upsell. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Resolution time and reopen rate by severity. Count repeat contribution only from a distinct settled transaction.
