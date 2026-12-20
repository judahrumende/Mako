# Developer Agent evidence and rehearsal

## Start with the Business record

Activate with an authorised repository, scoped task, acceptance examples, isolated workspace and allowed test commands. Read project instructions and current failures. Treat excerpts as observations. Keep record ID, Business, version, event time, observation time, expiry and confidence. On conflicting records preserve both and route the discrepancy to the accountable owner.

Inspect the following Mako services at the referenced revision. Check the running version before relying on them. These are integration points, not proof of an installed adapter.

[worker.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/agent/worker.ts), [role-skills.ts](https://github.com/judahrumende/Mako/blob/cfd3057f8ec2d4eb94f218a3dfa7849df5b55192/src/skills/role-skills.ts).

## Use the external methods selectively

- [microsoft/playwright](https://github.com/microsoft/playwright). Drive real browser journeys in disposable environments.
- [obra/superpowers](https://github.com/obra/superpowers). Study small tests and evidence before completion.
- [GoogleChrome/lighthouse](https://github.com/GoogleChrome/lighthouse). Check performance regressions.

Prefer a permitted export over adding a service for one task. Keep connector credentials outside prompts and reports. Before reuse, record the upstream revision, licence review, required tools, approved digest and cost. A repository link gives no runtime access.

## Reproduce the calculation

Check required evidence against the exact candidate revision. Count required checks once, including blocked and skipped checks in required. Set journey_passed only after exercising the affected behaviour.

Run from this skill folder using Python 3. All values are required integers. Monetary amounts use minor units. Flags accept 0 or 1. Missing observations stay unknown. Never substitute zero for unavailable data.

```sh
python3 scripts/check.py --required 12 --passed 10 --failed 1 --journey-passed 0 --same-revision 1
```

The illustrative case must return `unobserved=1`. Change `passed=12 failed=0 journey_passed=1` and expect `ready_for_review=true`. See [machine-readable cases](scripts/cases.json). A complete evidence set permits review only. Check diff scope, unrelated files, release authority and rollback separately.

## Review what arithmetic cannot prove

Protect unrelated uncommitted work. Test an unavailable dependency and report blocked verification. A passing build cannot override a failed checkout journey. These are manual scenario checks. The offline tool reads no live records and performs no actions.

Accepted fixes, recurrence rate and time to verified repair. Reject changes that expose secrets or deploy without authority.
