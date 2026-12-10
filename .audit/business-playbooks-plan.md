# Give Archipelago workers researched business playbooks

The Chief of Staff compares plan forecasts over 90 days. A worker created from a reviewed proposal receives the selected playbook and any lessons the owner approves from earlier workers using that method. Creating a worker stays separate from dispatch and payment.

## Research and constraints

- Use the [earnings research](agent-revenue-growth-plan.md) for the 17 method identifiers and commercial precedents. Use the [skills catalog](business-skills-catalog.md) for capability names. Publication of revenue does not establish margin, paid demand for our own offer, or the exact skills the original operator used.
- [Hermes skills](https://hermes-agent.nousresearch.com/docs/user-guide/features/skills) distinguish reusable procedures from private session memory. Hermes collects pitfalls, prefers targeted updates, loads only relevant skills, and supports approval for proposed writes. Match that loop without copying another worker's transcript or letting learned text change permissions.
- Archipelago's dashboard draft path has no tools. Its normal worker can use approved local skills and write local files. A playbook can instruct the worker to prepare an external handoff; it cannot add a connector or authorize outreach, publishing, payment, or trading.
- Use [DESIGN.md](../DESIGN.md), the design system present in this checkout. Extend worker review in the existing setup wizard rather than adding another destination.

## Data and ownership

`BusinessPlaybook` is a versioned built-in catalog record with ordered skill/action/check steps, fallback cases, and cited evidence. `BusinessPlanDecision` returns a selected plan and ranked alternatives or no run. Chief of Staff output proposes numeric USD forecasts and evidence; server policy owns eligibility and arithmetic. Owner confirmation attests the evidence review. Expected profit remains a forecast. A reviewed assignment persists with the agent and pins the exact plan and selected lessons.

Compare two learning designs. A mutable fleet-wide skill library makes one write affect every worker and introduces coordination between jobs and owner approvals. Instead, keep each worker's structured lesson drafts in its own completed job records and construct the handoff server-side. Filter by the durable method assignment. Bind the exact lesson IDs to owner review. Copy approved lessons into the successor, never raw job output, private files, or credentials. Preserve earlier approvals through the pinned assignment. A later proposal can carry forward and improve those lessons.

## Build in verifiable units

1. Research and catalog. Verify exactly 23 executable plans across all 17 methods. Inspect the top nine for distinct evidence gates, user-facing outcomes, skill selection, and exception handling.
2. Decision and worker setup. Validate structured proposals, account for actual Chief of Staff OpenRouter charges, compare costs and downside, and allow no run. Verify proposal review and creation bind the same plan. Confirm old proposals and ordinary agent creation still work.
3. Worker and learning. Load only the assigned plan and approved lessons into a job. Have workers submit explicit challenge, improvement, and verification notes. Verify that a newer worker for the same method can receive approved notes, other methods cannot, and no job or paid call starts during creation.
4. Drive the dashboard in disposable state and the worker against a loopback provider. Verify the selected plan, failure states, and lesson transfer in stored records and captured model input. Keep live buyers and real billing out of the fixture.
