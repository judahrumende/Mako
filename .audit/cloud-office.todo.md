# Cloud office

Product: Show the real local agent fleet working in an Archipelago cloud office.
Character: Quiet, warm, observant.
World: The supplied blue sky, layered clouds, pale harbor colors, and original mark.
Moments: Five individual desks per cloud workspace; working agents at their desks and idle agents asleep.
Signature: Each cloud mascot has its real agent name above it and a status derived from local state.

## Feature playbook

1. Trace the affected subsystem.
2. `architect` for the shape.
3. Write the throughput checkpoint as four todo items. A dimension that genuinely does not apply (single file, no fan-out) keeps its item with `n/a: <reason>` rather than being dropped:
   - **Blocking first steps.** Gates run before fan-out.
   - **Independent workstreams.** Disjoint files, services, or layers parallelize. Shared writes serialize.
   - **Shared mutable state.** Default to splitting the target (the **separate-before-serializing-shared-state** principle skill). Serialize only for real invariants.
   - **Smallest safe decomposition.** If one worker is best, name why.
4. Delegate code-writing to a subagent using your configured feature model (default in poteto-mode's Models section) with a specific scope (file paths, named data shape and its organizing structure per **principle-model-the-domain**, a state machine over scattered booleans, a table/registry over branching, a typed model over repeated shape assumptions, chosen before the delegate writes logic, and success criteria). Pick each subagent's reasoning level for the job, per the Subagents section. When the implementation admits multiple valid shapes (error handling, abstraction layer, test structure), delegate via the **arena** skill instead so the runners surface the alternatives and the cross-judge guards the pick. Mandatory: no skip-with-reason escape, and Laziness Protocol does not override it (the gain is review separation, not lines saved). A subagent forbidden to spawn satisfies this by owning the diff directly with the same review separation. No "standing by" reply that waits on a nested agent. **Give every file-writing delegate its own worktree** (spawn it with `isolation: "worktree"`, or hand it an exclusive branch), and do not write files or run a suite in a worktree a delegate still holds. On Claude Code, `isolation: "worktree"` branches from the remote default branch unless the `worktree.baseRef` setting is `"head"`. When the delegate builds on commits the default branch lacks, commit them, create its worktree with `git worktree add <path> -b <delegate-branch> HEAD`, and name that base commit in the brief. Fencing a file in the brief's prose is not a lock (**principle-separate-before-serializing-shared-state**). Surgical edits, re-ground against the source for upstream-derived files. Port shared-primitive improvements to all consumers and verify each. Commit liberally.
5. Verify on the matching surface. "Inconclusive" or wrong-surface is not a pass. Flag it.
6. Rebase into small, ordered commits. Stack follow-ups.
   Use the **sequence-verifiable-units** principle, building, verifying, and committing each small unit before the next.
7. If the design is contested, `interrogate` before shipping.
8. Run **Opening a PR**.

## Throughput checkpoint

- [x] **Blocking first steps.** Trace the fleet API and existing Home scene, typecheck, and verify that agent state is sourced from local data.
- [x] **Independent workstreams.** None. The dashboard scene, pagination, and sidebar all render the same fleet snapshot and share page state.
- [x] **Shared mutable state.** The dashboard owns only the selected workspace index; agent data remains read-only and comes from the API.
- [x] **Smallest safe decomposition.** One writer is best because HTML, scene data, pagination, and transitions form one interface; the writer gets an isolated worktree.

## Work

- [x] Replace the framed computer and shortcut dock with the cloud office scene.
- [x] Render only real agents; map running, queued, paused, idle, and unavailable states faithfully.
- [x] Page five agents at a time with conditional animated previous and next controls.
- [x] Move the Agents launcher and animated sidebar to the left without moving the sky.
- [x] Check empty state, real API data, six-plus agents, paging, sidebar, keyboard, and mobile layout.
- [x] Run dashboard tests, full tests, typecheck, and graphify update.
- [ ] Rebase and open PR. skip: local implementation requested; do not commit or publish.
- [ ] Interrogate contested design. skip: user supplied the visual and interaction direction.
