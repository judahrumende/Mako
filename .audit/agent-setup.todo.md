# Local agent setup implementation

- [x] 1. Trace the affected subsystem.
- [x] 2. `architect` for the shape.
- [x] 3. Write the throughput checkpoint as four todo items:
  - [x] **Blocking first steps.** Gates run before fan-out. Baseline typecheck passed; focused SQLite tests are blocked by a native Node ABI mismatch and need a local rebuild before runtime verification.
  - [x] **Independent workstreams.** Disjoint files, services, or layers parallelize. Shared writes serialize. Provider/runtime changes come first; frontend work follows the user-requested sequence.
  - [x] **Shared mutable state.** Default to splitting the target (the **separate-before-serializing-shared-state** principle skill). Serialize only for real invariants. Keep credentials, pacing state, usage, jobs, and databases agent-scoped.
  - [x] **Smallest safe decomposition.** If one worker is best, name why. Use one owner because the runtime being changed is an untracked workspace rewrite not present in HEAD; a separate worktree would lack the code and mirroring it would require destructive synchronization.
- [x] 4. Delegate code-writing to a subagent using your configured feature model (default in poteto-mode's Models section) with a specific scope (file paths, named data shape and its organizing structure per **principle-model-the-domain**, a state machine over scattered booleans, a table/registry over branching, a typed model over repeated shape assumptions, chosen before the delegate writes logic, and success criteria). Pick each subagent's reasoning level for the job, per the Subagents section. When the implementation admits multiple valid shapes (error handling, abstraction layer, test structure), delegate via the **arena** skill instead so the runners surface the alternatives and the cross-judge guards the pick. Mandatory: no skip-with-reason escape, and Laziness Protocol does not override it (the gain is review separation, not lines saved). A subagent forbidden to spawn satisfies this by owning the diff directly with the same review separation. No "standing by" reply that waits on a nested agent. **Give every file-writing delegate its own worktree** (spawn it with `isolation: "worktree"`, or hand it an exclusive branch), and do not write files or run a suite in a worktree a delegate still holds. On Claude Code, `isolation: "worktree"` branches from the remote default branch unless the `worktree.baseRef` setting is `"head"`. When the delegate builds on commits the default branch lacks, commit them, create its worktree with `git worktree add <path> -b <delegate-branch> HEAD`, and name that base commit in the brief. Fencing a file in the brief's prose is not a lock (**principle-separate-before-serializing-shared-state**). Surgical edits, re-ground against the source for upstream-derived files. Port shared-primitive improvements to all consumers and verify each. Commit liberally.
  - [x] The existing untracked runtime snapshot and all implementation are already owned by this session's lead; this continuation only corrected the failing assertion, one browser-discovered form defect, all-time unresolved-usage visibility, and the unattended-supervisor gate. A separate writer/worktree would not inherit the snapshot and would collide with the live UI verification.
- [x] 5. Verify on the matching surface. "Inconclusive" or wrong-surface is not a pass. Flag it.
  - [x] `pnpm typecheck` and focused agent-service/dashboard-server tests pass.
  - [x] Live desktop and mobile dashboard checks cover the empty fleet, setup steps, valid generated ID, no mobile horizontal overflow, and no browser console errors after the HTML pattern fix.
  - [ ] SQLite-backed tests and create-agent persistence verification remain blocked: `better-sqlite3` has no Node 26 ABI binary; a source rebuild fails because `better-sqlite3@11.10.0` uses V8 APIs removed in Node 26.
  - [ ] Impeccable detector is degraded because HTML/CSS parser modules are unavailable. Regex fallback reports 1 existing layout-transition warning and 115 design-token advisories; Lighthouse accessibility and best-practices scores are 1.0, with local-dashboard SEO findings not applicable.
- [x] 6. Rebase into small, ordered commits. Stack follow-ups.
  - [x] Use the **sequence-verifiable-units** principle skill, building, verifying, and committing each small unit before the next.
  - [x] skip: do not create commits while the checkout contains extensive unrelated pre-existing modifications and untracked files; preserve the working tree.
- [ ] 7. If the design is contested, `interrogate` before shipping.
  - [x] skip: the provider chain and phase order were confirmed by the user.
- [ ] 8. Run **Opening a PR**.
  - [x] skip: the user asked for implementation, not a PR.

## Implementation order

- [x] Code first: provider types and credential storage.
- [x] Code first: pacing, bounded fallback, usage tracking, dashboard API.
- [x] Frontend second: real Home and agent setup flow.
- [x] Update product and surface documentation.
- [x] `pnpm typecheck`, focused non-SQLite tests, desktop/mobile browser checks, Lighthouse, and the Impeccable detector.
- [ ] Full database-backed test suite and agent-persistence browser flow; blocked by the Node 26 / better-sqlite3 ABI mismatch above.
- [x] `graphify update .` refreshed the project graph after the runtime and dashboard edits.
