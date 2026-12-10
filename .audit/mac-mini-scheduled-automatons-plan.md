# Run independent Automatons as scheduled jobs on an 8 GB Mac mini

Run up to 20 independent, Conway-free Automatons on one Mac mini. Keep a lightweight supervisor running under `launchd`. Start a full Automaton process when that agent has work, let it finish or save a continuation, then exit. Use GLM 5.3 Flash through the operator's OpenRouter account for inference. The machine stays available while it is awake and online. Idle agents make zero model calls.

This plan replaces the single-VPS deployment and single-agent scheduling assumptions in the [hosting and cost plan](automaton-hosting-cost-plan.md). Keep its OpenRouter accounting and Conway-removal work. Agree on the scheduling behavior before deploying.

## What 24/7 means

Each Automaton owns its goals, instructions, memory, SQLite database, inbox, workspace, and next action. The supervisor has no shared goals and does not tell agents what to do. Its only responsibility is to start the correct process when a durable job is due and enforce host capacity.

An agent can wake for its first run, a new message, a recurring job, a recorded continuation, or a condition that a deterministic check has found. The agent can choose its own next check-in within operator-configured limits. For example, an agent can complete a morning report, record a follow-up for 3 p.m., and exit. A new message at noon can wake it sooner without canceling the 3 p.m. follow-up. If you want an agent to review its goals every hour regardless of incoming work, configure an hourly review job and count its model calls in the budget. Status and health checks do not call the model.

Use a private local CLI or a listener on a private network for operator messages. Keep any inbound listener with the supervisor so messages can arrive while the individual agents are stopped. Define Wi-Fi outages, system sleep, reboots, and host downtime as availability gaps. Due work is recovered after the Mac returns.

## Runtime shape

| Decision | Plan |
| --- | --- |
| Resident processes versus scheduled processes | Twenty resident loops are closer to the current startup path, but keep every agent's memory footprint resident. Use one supervisor and on-demand full agent processes. This gives each agent a normal standalone runtime while it works and uses less memory during idle periods. |
| Durable state | Store jobs in each agent's existing SQLite database. Keep a local registry of agent IDs and state directories. The supervisor scans the indexed next-due jobs without opening every agent's model client or loading its memory. Keep scheduling state out of a separate shared database. |
| Job states | A job is `queued`, `running`, `succeeded`, `failed`, or `needs_review`. Store its ID, trigger, due time, attempt count, and claim owner and expiry. Keep recovery state in SQLite. Display `waiting`, `running`, or `paused` at the agent level. |
| Dispatch | Start with one active agent process globally and one job per agent. Dispatch eligible agents fairly so one busy agent cannot monopolize the machine. Increase global concurrency to two only after a measured Mac pilot. Publish the next due time and any queue delay. |
| Wakes | Use the durable job as the source of truth. A CLI wake signal is only a latency shortcut. Start with a wake timer for the nearest due job and a 15-second local rescan for messages and missed signals. Do not run a timed model prompt merely to check for work. |
| Budgets | Start with the same pinned model for every instance. Use one capped OpenRouter key per agent, with initial allocations adding up to the agreed fleet budget. Use local job limits for calls, tokens, wall time, and retries. Apply a minimum delay to agent-created check-ins and retain the cumulative call count when a job continues. A spent key pauses paid work until the reset or an explicit resume. It does not trigger immediate retries or a switch to another key. |
| Credentials and files | Keep secrets separate from workspace files and logs. Use a dedicated macOS service user. Separate directories prevent accidental state sharing, but a shared OS user is not a security boundary between agents. Limit model-accessible tools to the assigned workspace. Leave general shell and shared credentials outside the first rollout. |

Use `src/index.ts` for the operator and worker entry points, `src/agent/loop.ts` for a bounded job run, and `src/state/database.ts` and `src/state/schema.ts` for scheduling state. Reuse the inbox claim and scheduler lease patterns. Keep the agent's existing memory, goals, and tool-call loop; the supervisor starts that loop with a specific job.

The current runtime drains wake events when the loop starts, clears `sleep_until`, and creates a synthetic wake prompt on every loop entry. The heartbeat scheduler also queries Conway for credits when it ticks. The scheduled runtime needs explicit job input, an authoritative due timestamp, and a local readiness check. Simply running existing `--run` from a timer would leave those problems in place.

## Implementation and verification

Landing order: **PR 1 durable jobs → PR 2 standalone job runner → PR 3 Mac supervisor → PR 4 measured rollout.** PR 1 can start alongside the OpenRouter work. PR 2 depends on PR 1 and the provider/accounting changes in the hosting plan. PR 3 depends on the Conway-free runner. Review the autonomous scheduling defaults before PR 2 lands and approve paid rollout in PR 4.

### PR 1 · Persist agent jobs and claims

- [ ] Scope: SQLite schema and helpers, inbox integration, and scheduler tests. Record jobs using absolute due times. Store recurring rules in the operator's chosen time zone. Give each recurring occurrence a stable deduplication key. For recurring reviews missed during downtime, coalesce them to one run by default. Preserve individually submitted messages.
- [ ] Commit a new inbox message and its wake job together, or derive a due job transactionally from the inbox row. Choose one source of truth. Claim jobs atomically. Record the next continuation and complete the current job in the same transaction.
- [ ] When the worker dies, recover a stale claim only after confirming the previous worker has stopped or can no longer complete it. Use backoff for transient failures. For external actions, use the job ID as an idempotency key if the destination supports it. If a crash leaves the action's outcome unknown, record `needs_review` instead of automatically doing it again.
- [ ] Verify an existing database opens with its history intact. Exercise simultaneous enqueue and claim, crash recovery, recurring jobs after an outage, and repeated completion. Require one successful result for the same job and zero duplicated external actions in the fixtures.

### PR 2 · Run one full Automaton for one claimed job

- [ ] Scope: `src/index.ts`, `src/config.ts`, `src/agent/`, provider wiring, and the relevant heartbeat code. Give each instance an explicit state directory. Avoid relying on a process-wide `HOME` for isolation. The supervisor passes only the selected agent and job ID to the worker.
- [ ] Reuse the normal inference and tool loop. Run until the agent finishes, records a continuation, reaches its job limits, or is paused. Give the agent a way to record the goal, reason, and next due time for future work. Bootstrap new agents once; do not regenerate a startup task after every restart.
- [ ] Prove one agent can do a complete job on a fresh home and on a copied existing database without a Conway key, wallet funding, or Conway traffic. Verify a new message can run before a scheduled continuation. Use a controlled provider for the restart and budget tests, then verify an actual capped GLM tool call before rollout.
- [ ] Compare idle traffic with the current loop. Require zero inference requests during an hour with no due work. Require a completed fixture to survive process restart without another paid request. Test clean exit on shutdown and a budget pause that preserves the pending work.

### PR 3 · Keep the Mac supervisor online

- [ ] Scope: supervisor, operator CLI, macOS service definition, and backup procedure. Add proposed CLI actions to list agents, send a message, inspect the next due job, pause or resume, and display calls and actual spend. Keep one agent's failure from restarting the supervisor or blocking other agents.
- [ ] Install the supervisor with `launchd` under a dedicated user during the authorized pilot. Keep macOS awake while allowing the display to sleep. Verify recovery after a host reboot with the actual disk-unlock configuration. Do not promise unattended restart if an operator must unlock the disk. Use SQLite online backups or stop writers for a consistent backup, then test restore to a separate state directory.
- [ ] On the 8 GB Mac, start one worker and queue work for two agents at the same time. Verify one job per agent, an idle worker exits, no cross-agent writes, and a due job starts within 30 seconds when capacity is free and the machine is awake. Measure worker peak memory, whole-host memory pressure, swap activity, and queue wait. Reject any concurrency setting that produces sustained swap growth or unstable latency.

### PR 4 · Scale the verified workload

- [ ] Scope: deployment settings, operator-facing metrics, and the pilot report. Run two independent agents for 48 hours on a representative workflow. Record actual model calls per job, quality and review time, retries, spend per completed job, and time spent waiting for a worker.
- [ ] Scale to five, then ten, then twenty configured agents. At each step test a burst where every agent becomes due. Keep global concurrency unchanged unless the host measurements and queue latency support raising it. Stagger recurring schedules where timing permits. Require zero paid idle calls and no lost jobs or duplicate successful runs across a restart.
- [ ] Example spend target: propose a $10/month fleet cap for the first full rollout. At the previous GLM pricing and token assumptions, 20 agents averaging ten calls each per day cost roughly $2–10 per month. Ten calls is a modeling scenario, not an agent schedule. Review actual token counts and provider charges before raising limits.
- [ ] Ship only after the operator accepts feature tradeoffs and the pilot fits the time and spend limits. To roll back the scheduler, stop the supervisor and confirm that it has no live workers before restarting a previous mode. Reconcile any in-progress jobs before resuming, and retain the original state backup.

## Evidence and limits

The existing scheduler, inbox, and worker-inference suites passed all 48 focused tests on Node 22. They establish the baseline. The on-demand runtime, reboot behavior, OpenRouter charges with real work, and 20-agent capacity on the 8 GB Mac remain to be tested. No code, service, or paid key was changed.
