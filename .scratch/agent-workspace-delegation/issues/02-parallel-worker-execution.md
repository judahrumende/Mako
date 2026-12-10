# 02: Parallel worker execution

**What to build:** Allow independent Workers to execute authorized jobs simultaneously. Each permanent agent retains one active top-level job, and concurrent execution respects existing Business ownership, financial limits, and approval gates.

**Blocked by:** None (can start immediately).

**Status:** resolved

- [x] Two independent Workers with authorized jobs can make progress simultaneously. The dashboard shows their actual overlapping running states.
- [x] A permanent agent cannot execute two top-level jobs simultaneously. Additional work queues under the applicable dispatch limits.
- [x] Job claims, dispatch, recovery, pause, and manually launched jobs retain their existing meaning across dashboard and standalone execution.
- [x] Shared credentials, configuration changes, and provider account operations remain consistent while jobs overlap.
- [x] Parallel execution reserves applicable paid usage before dispatch and cannot exceed agent, approved business-plan, provider, or shared spending limits.
- [x] Ambiguous model charges and partially completed external effects retain existing recovery and review behavior.
- [x] Revenue, expenses, and model usage remain attributed to the correct Business and acting agent.
- [x] Existing permanent Worker creation, sales, funded work, and report payment gates still apply. Parallel dispatch cannot bypass them.
- [x] Delayed provider fixtures prove actual overlapping execution, same-agent exclusion, pause behavior, recovery without duplicate jobs, and spending enforcement.
- [x] Existing sequential work and legacy agents continue to function.

## Comments

Integrated in `1346f7a`. Four concurrent workers share fleet capacity with one active top-level job per agent. Typecheck and 15 integrated job, activity, parallel execution, and report payment gate tests passed. Provider-managed account quotas remain provider-managed.

Review fix `984afd2` defers a job while its provider key is busy instead of recording an authentication failure. Typecheck and 13 integrated regressions passed.

Legacy manual OpenRouter jobs and model probes retain their existing key-cap and local spend preflight behavior. They do not have a per-request monetary reservation, so a request can exceed the remaining local budget. New automatic work must use an applicable approved spending ceiling.
