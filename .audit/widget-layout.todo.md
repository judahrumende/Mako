# Dashboard widget backgrounds and layout

Goal: make widget panels fully consistent and arrange the Home page in the reference's large-main-panel, side-panel, lower-widget format.
Scope: Home dashboard CSS and its repeatable visual check. Preserve content, data, colors, assets, and interactions.

## Shape sketch

- Rejected: keep the office full-width and only tune widget fills. This fixes tint but does not match the reference composition.
- Chosen: use the existing 12-column board with a 9-column framed cloud-office panel and a 3-column Fleet Radar side panel. Below them, group earnings and profit at 3 columns each with the calendar at 6, then pair Outlook at 4 with the agent directory at 8. Use one fully opaque `#f1f8ff` fill for all panels and remove the now-ineffective backdrop blur. Collapse to full-width office/radar followed by paired data cards at medium widths and one column on mobile.
- Reason: the existing DOM order already matches these groups, so CSS alone can express the reference layout without changing agent behavior or page content.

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
   Use the **sequence-verifiable-units** principle skill, building, verifying, and committing each small unit before the next.
7. If the design is contested, `interrogate` before shipping.
8. Run **Opening a PR**.

## Throughput checkpoint

- [x] **Blocking first steps.** Compare the screenshot, live computed card fills, and current Home grid.
- [x] **Independent workstreams.** None. Shared panel fill and widget spans are one CSS file and one layout system.
- [x] **Shared mutable state.** None. No application or session state changes.
- [x] **Smallest safe decomposition.** One CSS owner; the grid spans and shared surface token should change together.

## Work

- [x] Use a truly opaque shared panel color with no card blur.
- [x] Frame the cloud office as the 9-column main panel beside 3-column Fleet Radar.
- [x] Arrange the lower rows as 3/3/6 then 4/8.
- [x] Preserve medium two-column and mobile single-column layouts.
- [x] Update and run the browser layout check at desktop, tablet, and mobile widths.
- [x] Review the live screenshot and run dashboard checks and detector.
- [x] Run graphify update.
- [ ] Rebase and open PR. skip: local implementation requested; do not commit or publish.
- [ ] Interrogate contested design. skip: user supplied a clear layout and consistency goal.
