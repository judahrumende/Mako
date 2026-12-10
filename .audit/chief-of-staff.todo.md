# Chief of Staff planning

- Read the Principles section of `pstack-poteto-mode`.
- Resolve the project verification driver.

1. When the change is one or two files with an obvious approach, skip the plan. Say so and stop. Not applicable: this spans setup, dispatch, credential ownership, payments, forecasting, and retirement.
2. Settle open questions by prototype before you write, per `playbooks/prototype.md`. Ask the operator only about a product or preference call that no run can settle. Existing runtime and provider documentation establish the boundaries. Live wallet, provider billing, and interruption prototypes belong to the build units in the plan.
3. Write the plan file. Open with what changes, the PR ids in landing order, and the dependency graph, which says which PRs are independent and branch from trunk, which wait for which, and the files each may touch. Then one section per PR. One PR is one change with its own evidence. Done in `chief-of-staff-plan.md`, with the dependencies and exit conditions in one table.
4. Tests alone are not sufficient verification. A PR is verified only when its unit, live, and perf boxes are all checked. Each live box drives the real surface through the driver skill, in its own worktree, with a concrete scenario and a pass predicate. The perf box names the metric, the probe, the trunk baseline measured first, and the number that fails. A PR that changes an interaction waits for the operator's review before merge. Baseline tests passed. Feature checks are specified and remain open.
5. Hand back the plan path and stop. Execution starts on the operator's explicit go.
