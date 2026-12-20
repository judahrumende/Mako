# Business Manager evidence and rehearsal

## Start with the Business record

On activation, a changed case or a deadline, read the confirmed roster, offers, capacity, funding and open work. Recheck permissions before dispatch. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[team-dispatch.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/team-dispatch.ts), [commercial-mandate.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/commerce/commercial-mandate.ts).

## Use the external methods selectively

- [anthropics/knowledge-work-plugins](https://github.com/anthropics/knowledge-work-plugins). Use smb-router as an intent taxonomy.
- [openai/openai-agents-js](https://github.com/openai/openai-agents-js). Compare delegation and tracing concepts with existing Jobs.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Check whether the remaining staffed minutes can cover due work in this window. Remove unavailable workers before counting capacity. Use disjoint time estimates.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --staffed-minutes 480 --booked-minutes 210 --recovery-minutes 60 --task-minutes 90 --requested-tasks 4
```

The illustrative case must return `defer=2`. Change `staffed_minutes=180` and expect `slots=0`. See [machine-readable cases](scripts/cases.json). Slots assume independent tasks of the same duration. Check skill fit, per-agent locks and real deadlines before assigning.

## Review what arithmetic cannot prove

Replay the complaint after restart and count one reply draft. Replace the Manager during an active lease and reject the old handoff. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Cases resolved before deadline per funded hour. Track duplicate assignments and orphaned work separately.
