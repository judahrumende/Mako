# Fleet setup ideas

- [x] Trace the affected subsystem.
- [x] `architect` for the shape.
- [x] Write the throughput checkpoint as four todo items.
  - **Blocking first steps.** Trace setup, existing report workflows, and commercial pilot terms.
  - **Independent workstreams.** One implementation, then independent browser and code checks.
  - **Shared mutable state.** Isolate the implementation copy. The wizard owns the budget and textarea.
  - **Smallest safe decomposition.** One implementation owner because form, animation, and styling are coupled.
- [x] Delegate code-writing to a subagent.
- [x] Verify on the matching surface.
- [ ] Rebase into small, ordered commits. Stack follow-ups. skip: The dashboard is untracked user work; no commits requested.
- [ ] If the design is contested, `interrogate` before shipping. skip: The reference and workflow scope are specific.
- [ ] Run **Opening a PR**. skip: The dashboard is untracked user work; no PR requested.

## Shape

Option A puts planning budget and a catalog of workflow offers into the existing setup wizard. Use integer cents for budget inputs and offer data. Write only the editable instructions through the existing agent API.

Option B stores budget, offer selection, and launch configuration in the agent payload. That requires persistence, execution semantics, and migration. Choose A. The budget is used to plan, and setup already explains that real spending is set with the provider.

Use the supplier catalog comparison and commercial pilot as the supported workflows. Evaluate estimated contribution on one sale, comparing test quote less planning cost for in-budget offers. The repeat option requires a previous paid audit, so do not recommend it without that information. Keep a no-spend sample option and label the economics as scenarios. The animation’s focal moment is the selected chip pulsing as its prompt types into the field. Motion is short, cancelable, and skipped under reduced motion.

## Verification evidence

- Baseline: dashboard listener and CLI report the same empty disposable fleet; captured the existing prompt step.
- `pnpm test` under Node 22: 634 tests passed before the change.
- `pnpm build`, `node scripts/verify-commercial-pilot.mjs`, and `node scripts/verify-standalone.mjs --catalog-reports` passed. The fixtures exercise supported workflows, without testing commercial demand.
- After integration, all 634 tests passed again. The live browser checked invalid budgets, both recommendation thresholds, animated and reduced-motion fill, manual edits, Back and Cancel, and the saved agent. The API and CLI confirmed an idle agent with no jobs and no persisted budget.
- Desktop and mobile screenshots confirmed wrapping chips. Browser-computed styles confirmed the shared 12px radius, 16px control text, 44px minimum height, and berry accent. No horizontal overflow at 320px or 390px.
- Independent review found no new comments or suppressions. `graphify update .` ran after the changes.
