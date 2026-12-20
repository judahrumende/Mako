# Archipelago architecture

The supervisor decides which agent can start. Each worker runs the agent's normal model, tool, and memory loop for one claimed job.

| Component | Responsibility |
| --- | --- |
| `src/index.ts` | Operator CLI and process entry point |
| `src/local-config.ts` and `src/fleet-paths.ts` | Normalized per-agent configuration, fleet identity and workspace paths, and SQLite import |
| `src/state/database.ts` and `src/state/agent-schema.ts` | Versioned agent database installation and migration; domain-owned repositories |
| `src/state/agent-snapshot.ts` | Read-only agent snapshots and explicit startup upgrades |
| `src/state/jobs.ts` | Due jobs, claims, inbox wakes, completion, continuations, and recovery |
| `src/dispatch-lock.ts` | OS-backed SQLite locks for the fleet's supervisor and worker slot |
| `src/supervisor.ts` | Due-job scans and bounded, round-robin fleet dispatch |
| `src/agent/worker.ts` | Claim, job limit, shutdown, key assignment, and completion |
| `src/agent/local-loop.ts` and `src/agent/workspace.ts` | Model turns, local tools, existing memory and goals, and bounded workspace access |
| `src/inference/` and `src/state/provider-usage.ts` | Provider-specific request policies and shared attempt accounting |
| `src/conversations/` | Conversation admission, turn linkage, Work sessions, Delegation, and history |
| `src/worker-approval.ts` | Durable Worker approval, funding reservation, and publication |
| `src/orders.ts`, `src/order-operations.ts`, and `src/manual-finance.ts` | AUD invoices, typed order operations, owner-confirmed deposits, and purchase reservations |
| `src/payment-evidence.ts` | Active order payment evidence shared by settlement, fulfillment, and growth authorities |

Job and spend records are additive tables in each agent's database. Claim and completion check the claim token. Completion and insertion of the follow-up run in one write transaction. An operator message inserts its inbox row and due job together. An older follow-up stays queued when a message wakes the agent early.

The fleet worker holds a SQLite write transaction on a separate lock file during execution. The OS releases it if the process dies. Recovery acquires that lock before inspecting a stale claim. It requeues only a bounded number of attempts with no recorded effects or successful or uncertain model charges. A possible effect or charge puts the job in `needs_review`.

Before a model request, Archipelago records a pending accounting row. It records the provider's request ID, model, token counts, and cost in integer billionths of a US dollar when the response arrives. Missing usage blocks further inference until an operator reconciles it. A previously recorded charge is never billed again by an automatic restart.

The supervisor scans indexed job tables and sleeps until the next known due time or for up to 15 seconds. The supervisor has no model client. Scheduled work does not imply continuous model calls. Once the CLI accepts a message, its wake job survives sleep and restarts.

Agents under one OS user share that user's permissions. Per-agent directories separate state. The model can act only through named workspace and goal tools, and cannot run a shell. An OS account boundary is required if operators run mutually untrusted local programs.

## Workspace frontend

The local dashboard uses a shared server-rendered shell in `src/dashboard/workspace-shell.ts`. It serves page-specific HTML, CSS and ES modules from `src/dashboard/public`. Existing agent actions and Work flows share the shell with Home, Agents, Jobs, Inbox and Finance. `src/dashboard/server.ts` composes the domain HTTP route groups; `src/dashboard/page-routes.ts` owns the page and asset allowlist.

`src/jobs/workspace-reads.ts` owns bounded fleet job reads and direct job lookup. `src/jobs/job-execution-evidence.ts` supplies the same execution evidence to conversation history and job details. The dashboard serves only on loopback and uses the existing origin checks for writes. Execution and domain services do not import dashboard modules.
