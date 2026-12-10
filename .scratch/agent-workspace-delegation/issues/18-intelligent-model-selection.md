# 18: Intelligent model selection

**What to build:** Choose a cost-efficient, suitable authorized model for each Subagent task, and show which model actually executes the task.

**Blocked by:** 17: Real subagent spawning.

**Status:** resolved

- [x] Model selection considers the specific task requirements, known model capabilities, actual authorized availability, published price information, and remaining approved budget.
- [x] Select a cost-efficient model that meets the task's needs instead of automatically using the most expensive model.
- [x] Only existing authorized providers and available models can be selected. No new provider account or credential is provisioned automatically.
- [x] Record the model-selection outcome and the actual provider and model that executes the task.
- [x] The Subagent card displays the actual provider logo and model name, including a permitted fallback result if the original choice cannot run.
- [x] Unknown pricing, exhausted allowance, unavailable models, and authorization failures lead to conservative reservation or a recorded blocker rather than unapproved spending.
- [x] Preserve the existing provider fallback and uncertain-charge rules. Model selection cannot bypass the parent's applicable limits.
- [x] Verify several fixture model choices with different task needs and known price information, including an unavailable choice and a budget-constrained choice. Assert the actual model request and accounted outcome match the displayed runner.

## Comments

Integrated in `85640bc`. OpenRouter and Luna fixture cases record suitability, price, allowance and actual execution. The current authorized provider configuration exposes only one monetarily bounded paid model per agent, so there is no comparison between simultaneously eligible paid alternatives. Unbounded subscription charges cannot serve as an automatic child fallback.
