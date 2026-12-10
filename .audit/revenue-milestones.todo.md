# Revenue milestones

1. Trace the affected subsystem. Done: local setup, invoice settlement, dashboard, supervisor, and provider limits.
2. `architect` for the shape. Use one fleet view over dated per-agent receipts. Alternative: give each agent the targets and ask it to estimate revenue. Rejected because agents cannot see each other's state and their text output cannot establish collected revenue or fund a launch.
3. Write the throughput checkpoint as four todo items.
   - **Blocking first steps.** Confirm which receipts have dates and whether the runtime controls a spendable balance.
   - **Independent workstreams.** Forecast rules in an isolated worktree; dashboard and receipt wiring in the local checkout.
   - **Shared mutable state.** The forecast has no writes. The operator owns settings, and the existing ledger owns receipts.
   - **Smallest safe decomposition.** One worker owns forecast arithmetic. The parent owns integration.
4. Delegate code-writing to a subagent using your configured feature model. Forecast rules only, in a dedicated worktree.
5. Verify on the matching surface. Passed: build and 634 tests on Node 22; built CLI paid-report fixture; dated settlements and per-agent shortfall against the real ledger; desktop/mobile dashboard, two agent setups, and an edit that persisted after reload; keyboard navigation at 320 px. Launch and reinvestment remain planned and have no runtime verification.
6. Rebase into small, ordered commits. skip: the checkout has extensive existing uncommitted work and the user did not request commits.
7. If the design is contested, `interrogate` before shipping. skip: no contested decision.
8. Run **Opening a PR**. skip: this is a local checkout with existing unpublished work.
