# Recruitment Agent evidence and rehearsal

## Start with the Business record

Activate only for an owner-approved vacancy with job duties, budget, permitted applicant records, responsible reviewer and retention policy. Keep applicant data outside ordinary agent memory. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[team-dispatch.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/team-dispatch.ts), [role-skills.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/skills/role-skills.ts).

## Use the external methods selectively

- [frappe/hrms](https://github.com/frappe/hrms). Study vacancy and interview records in an isolated HR system.
- [anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins). Use job-post-builder for drafting only.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Estimate interview scheduling capacity using aggregate availability only. Use mutually available interviewer minutes after calendar conflicts. Never pass applicant records or scores.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --available-minutes 240 --interview-minutes 40 --reset-minutes 10 --meetings 6
```

The illustrative case must return `unscheduled=2`. Change `available_minutes=0` and expect `unscheduled=6`. See [machine-readable cases](scripts/cases.json). This is an upper bound. Check contiguous availability, time zones and accessibility before proposing slots. Human reviewers make employment decisions.

## Review what arithmetic cannot prove

Remove the reviewer and block progression. Redact unrelated personal information. Verify no automatic shortlist, rejection, offer or cross-Business applicant lookup. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Scheduling delay, missing-document rate and reviewer time. Track privacy incidents and unauthorised decisions as release blockers.
