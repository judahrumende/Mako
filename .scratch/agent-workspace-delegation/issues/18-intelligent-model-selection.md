# 18: Intelligent model selection

**What to build:** Choose a cost-efficient, suitable authorized model for each Subagent task, and show which model actually executes the task.

**Blocked by:** 17: Real subagent spawning.

**Status:** ready-for-agent

- [ ] Model selection considers the specific task requirements, known model capabilities, actual authorized availability, published price information, and remaining approved budget.
- [ ] Select a cost-efficient model that meets the task's needs instead of automatically using the most expensive model.
- [ ] Only existing authorized providers and available models can be selected. No new provider account or credential is provisioned automatically.
- [ ] Record the model-selection outcome and the actual provider and model that executes the task.
- [ ] The Subagent card displays the actual provider logo and model name, including a permitted fallback result if the original choice cannot run.
- [ ] Unknown pricing, exhausted allowance, unavailable models, and authorization failures lead to conservative reservation or a recorded blocker rather than unapproved spending.
- [ ] Preserve the existing provider fallback and uncertain-charge rules. Model selection cannot bypass the parent's applicable limits.
- [ ] Verify several fixture model choices with different task needs and known price information, including an unavailable choice and a budget-constrained choice. Assert the actual model request and accounted outcome match the displayed runner.
