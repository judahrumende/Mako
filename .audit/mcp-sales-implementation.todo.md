# Fleet MCP business tools

- [x] Trace the affected subsystem.
- [x] `architect` for the shape.
- [x] Blocking first steps. Confirmed docs and installed the MCP SDK. Live project eligibility remains pending authorization.
- [x] Independent workstreams. Connector delegate in separate worktree; main owns sales ledger, policy, and UI.
- [x] Shared mutable state. One fleet sales lock owns paid calls and mailbox identity.
- [x] Smallest safe decomposition. One connector, one business adapter, existing sales service as caller.
- [x] Delegate code-writing to a subagent using configured feature model with a specific scope. Connector integrated from exclusive worktree; comment review resulted in a typed sales lease.
- [x] Verify on the matching surface. Actual dashboard with fixture MCP, existing Gmail flow, exact payment gate, provider fallback, desktop/mobile screenshots, dashboard audit, typecheck and graph update passed. Live Composio authorization, eligibility, fees, and real mailbox delivery remain unverified.
- [x] Rebase into small, ordered commits. Skip: existing extensive uncommitted work is not a safe commit baseline.
- [x] If the design is contested, `interrogate` before shipping. Skip: agreed plan.
- [x] Run Opening a PR. Skip: user asked for local implementation, no remote PR.
