# 02: Parallel worker execution

**What to build:** Allow independent Workers to execute authorized jobs simultaneously. Each permanent agent retains one active top-level job, and concurrent execution respects existing Business ownership, financial limits, and approval gates.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] Two independent Workers with authorized jobs can make progress simultaneously. The dashboard shows their actual overlapping running states.
- [ ] A permanent agent cannot execute two top-level jobs simultaneously. Additional work queues under the applicable dispatch limits.
- [ ] Job claims, dispatch, recovery, pause, and manually launched jobs retain their existing meaning across dashboard and standalone execution.
- [ ] Shared credentials, configuration changes, and provider account operations remain consistent while jobs overlap.
- [ ] Parallel execution reserves applicable paid usage before dispatch and cannot exceed agent, approved business-plan, provider, or shared spending limits.
- [ ] Ambiguous model charges and partially completed external effects retain existing recovery and review behavior.
- [ ] Revenue, expenses, and model usage remain attributed to the correct Business and acting agent.
- [ ] Existing permanent Worker creation, sales, funded work, and report payment gates still apply. Parallel dispatch cannot bypass them.
- [ ] Delayed provider fixtures prove actual overlapping execution, same-agent exclusion, pause behavior, recovery without duplicate jobs, and spending enforcement.
- [ ] Existing sequential work and legacy agents continue to function.
