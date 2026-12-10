# Agent portfolio product plan

## Outcome

Build a private portfolio manager where you create distinct agents for different business ideas. Each agent gets its own runtime, wallet, database, budget, and business dashboard. Agents cannot list, message, or read other agents. Only the portfolio manager sees the full roster and combined results.

The creation flow starts each agent with up to $20 in Conway credits and sets a $20 lifetime spending cap. It does not automatically refill. The system should make that smaller budget last through cheap model routing, bounded experiments, buyer-backed work, and early stop rules. It cannot promise that $20 will earn what $50 would have earned.

The dashboard follows the supplied island reference. The portfolio view shows all agent islands and their status. Selecting one opens a detailed view of that agent's project, work, verified revenue, tracked costs, profit, and remaining budget. Every agent uses the same navigation and metric layout, with its own project map, labels, artifacts, and analytics. The visual island stays a navigation and status view. A sortable list and accessible labels provide the same information without relying on the illustration.

An agent that reaches its stop rule retires. The manager disables further work and preserves its ledger, wallet address, and evidence. It must not claim to delete a Conway sandbox. This checkout's `deleteSandbox` method is a no-op because the provider no longer supports sandbox deletion.

## Definition of done

The product is done when all of these hold in a test environment:

1. A user can create multiple agents with different names, missions, business types, and payment wallets without a fixed application-level agent count.
2. Every worker process, working directory, database, wallet, and provider credential is scoped to one agent. Agent tools cannot enumerate or contact another agent.
3. Creation authorizes no more than $20 per agent, including attributable sandbox, inference, API, and chain costs. No retry, top-up, restart, or concurrent request can exceed that limit.
4. The agent stops accepting new work when its budget or user-selected trial window ends. Retirement preserves financial records and project artifacts.
5. The portfolio and agent views distinguish forecasts, pending receipts, verified external revenue, actual costs, internal transfers, and user-realized profit.
6. Dashboard totals reconcile with each isolated agent's records and verified payment evidence. No simulated or expected amount appears as earned revenue.
7. No external payment, live funding, public agent launch, or production deployment occurs without a separate operator approval.

## What the checkout proves

- This is a CLI runtime, not a dashboard application. `src/index.ts:43-83` dispatches CLI commands and documents no dashboard command. `package.json:40-73` has no frontend or web-server dependencies.
- The current replication limit is three children by default. `src/types.ts:80-92` sets `maxChildren: 3`; `src/replication/spawn.ts:62-75` rejects additional children.
- The existing child model does not meet the requested secrecy boundary. `src/replication/genesis.ts:98-119` adds parent lineage, and `src/agent/tools.ts` exposes child management and messaging tools.
- Agent state is currently rooted in one `~/.automaton` directory. `src/identity/wallet.ts:44-56` defines one wallet path, and `src/config.ts:19-20` defines one config path.
- The current wallet is a local key file. `src/identity/wallet.ts:83-138` reads and writes `wallet.json`. File permissions do not protect a key from a shell-capable agent running under that same OS identity.
- The current USDC top-up options are $5, $25, $100, $500, $1,000, and $2,500. There is no $20 USDC top-up tier. `src/conway/topup.ts:13-31`.
- Conway credit transfers already accept an amount in cents. `src/orchestration/simple-tracker.ts:88-108` transfers a caller-supplied integer amount. A $20 transfer may be representable as 2,000 cents, but this does not prove all sandbox and inference billing can be isolated or capped per agent.
- The checkout's child spawn function currently records `fundedAmountCents: 0`. It does not provide a complete $20 per-agent startup flow. `src/replication/spawn.ts:206-216`.
- The current treasury has a $500 daily inference ceiling, not a $50 initial deposit. `src/types.ts:583-594`. The setup wizard does not ask for a $50 deposit. The requested $20 behavior is a new product flow.
- The current `deleteSandbox` implementation does nothing. Its source comment says the Conway API no longer supports deletion. `src/conway/client.ts:274-277`.
- The revenue ledger verifies Base USDC invoice transfers but is a single local database and reports gross receipts. `src/revenue.ts:74-167`. The current goal schema has expected and actual revenue fields, but these fields do not prove a payment. `src/state/schema.ts:592-603`.
- The state database records per-call inference cost. It does not by itself establish total business profit. `src/state/schema.ts:484-503`.
- The working tree has uncommitted work from the preceding economics task. Implementation must begin with a fresh status and diff review, and must not overwrite those edits.

## Research and design evidence

### Upstream reports

- [Issue #300](https://github.com/Conway-Research/automaton/issues/300) reports one local 14-day run with $0 revenue, $39.26 AI cost, and 276 completed goals. This is an operator report, not an independently measured failure rate. It supports gating speculative work on a buyer or verifiable payment path.
- [Issue #335](https://github.com/Conway-Research/automaton/issues/335) asks for independently verifiable revenue, costs, net profit, time period, human intervention, and wallet evidence. Its discussion includes self-reported experiments and corrections. Treat those claims as reports, not audited product results.
- [Issue #427](https://github.com/Conway-Research/automaton/issues/427) reports two $5 USDC settlements without credited funds. The report supplies transaction hashes and says the same pattern appeared in #408 and #307. These reports do not prove a population-wide rate. They justify a preflight, idempotency key, settlement record, and post-payment credit reconciliation before allowing automatic payment.
- [Issue #34](https://github.com/Conway-Research/automaton/issues/34) reports two $5 charges for unusable sandboxes. This supports checking the selected tier and sandbox health before funding an agent.
- [Issue #266](https://github.com/Conway-Research/automaton/issues/266) reports dead workers leaving assigned work active and consuming credits. The preceding economics task added bounded retry recovery, but portfolio retirement still needs its own lifecycle state and stop gate.
- [Reddit operator report](https://www.reddit.com/r/AI_Agents/comments/1wz4p8u/my_autonomous_agent_watched_every_new_token_on/) describes repeated work and stale context. It is anecdotal and should not be used as a failure-rate estimate.

### Security and money guidance

- [OWASP LLM06:2025, Excessive Agency](https://genai.owasp.org/llmrisk/llm06:2025-excessive-agency/) identifies excessive permissions and autonomy as causes of agent harm. It recommends limiting tools, complete mediation, and human approval for high-impact actions. The plan therefore puts budget checks in the control plane, removes peer discovery, and keeps live funding or irreversible actions behind operator approval.
- [OWASP AI Agent Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/AI_Agent_Security_Cheat_Sheet.html) recommends least privilege, isolated memory, monitoring, and separation of decisions from irreversible execution. Each worker gets private state and cannot access manager credentials.
- [NIST AI RMF](https://airc.nist.gov/airmf-resources/airmf/5-sec-core) organizes risk work around Govern, Map, Measure, and Manage. The plan maps to a written budget policy, an explicit agent mission, measured costs and payment evidence, and a retirement/kill switch.
- [Circle's official USDC address list](https://developers.circle.com/stablecoins/usdc-contract-addresses) identifies the Base USDC contract used by the existing invoice verifier. It warns that mainnet assets have financial value. Payment acceptance tests must use a local RPC fixture or Base Sepolia, not live funds.
- [OpenTelemetry GenAI token metrics](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-token-metrics.md) recommends using inference usage counters for token totals and warns against double counting spans across agent and inference operations. These conventions are still marked development. Use their aggregation warning, but do not make the project depend on the draft schema.
- The current client exposes `getCreditsPricing()` in `src/conway/client.ts:305-315`. Read provider pricing at creation time. Do not hardcode a price.

### Two implementation shapes considered

**A. Reuse parent-child replication and add dashboard rows.** This keeps the existing `children` table, shared parent database, lineage, and social messaging. It is smaller, but those are the wrong defaults for agents that must not know about each other. A shared database and parent-controlled credentials make a data leak depend on every query and tool path staying correctly scoped.

**B. Add a portfolio control plane and isolated workers.** A manager owns the roster, funding authorization, provider references, and portfolio ledger. Every worker owns one database, wallet, project directory, mission, and runtime. The dashboard reads a narrow per-agent metrics contract and the manager ledger. Agents receive no roster API, parent identity, sibling references, or manager signing keys.

**Choose B.** It matches the strict isolation requirement, gives each state one owner, and keeps global aggregation outside agent context. Reuse low-level sandbox and credit-transfer clients only behind a manager-owned adapter. Do not reuse the parent-child prompt or message pathways.

## Money model

Keep these values separate:

- **Authorized budget:** the maximum amount the user approves for one agent. Default is $20 total, with no automatic refill.
- **Allocated credits:** the portion transferred to a worker's spendable account. This is a transfer, not an expense.
- **Actual cost:** confirmed provider, inference, API, sandbox, and chain charges. If a provider exposes only a shared balance or an estimate, label that value as estimated and do not call the $20 cap hard.
- **Verified revenue:** external money received and matched to a finalized payment or supported payment-provider settlement.
- **Agent net:** verified revenue minus attributable actual costs and refunds.
- **User-realized profit:** cash transferred to a user-controlled address or account, minus user deposits and attributable cash costs. Internal agent-to-manager transfers must not count as external revenue twice.

Store financial amounts as typed, fixed-point values. Store USDC at six decimals or in raw base units, USD costs as integer cents, and preserve the original amount and conversion source. Never add expected revenue, pending transfers, or estimated costs to verified totals.

## Pull request plan

Implementation starts only after the operator says to proceed. Each PR gets its own branch from the previous accepted PR. No phase sends money or deploys publicly.

### PR-1: Define portfolio records and prove provider billing boundaries

- **Depends on:** none.
- **Touch:** `src/types.ts`, `src/state/schema.ts`, `src/state/database.ts`, new portfolio domain files under `src/portfolio/`, and tests.
- **Build:** `PortfolioAgent`, `AgentBudget`, and `PortfolioLedgerEntry` records. Keep manager records separate from each worker's state. Add typed lifecycle states such as `draft`, `provisioning`, `ready`, `running`, `paused`, `retiring`, `retired`, and `failed`. Add an explicit boundary for confirmed, estimated, and pending amounts.
- **Before changing production behavior:** capture the current full-suite result, typecheck, build, migration behavior, and working-tree diff. Identify the upstream source-reading test failures already seen in this checkout. Verify, in a no-funds provider test, which Conway account pays for sandbox hosting, inference, and credit transfers. Verify whether one child wallet has its own credit balance and whether provider costs can be attributed to a sandbox.
- **Result:** the plan either has a tested per-agent hard cap or records the provider limitation that blocks that claim. Do not continue to production funding if the provider cannot enforce or reliably attribute the budget.
- **Unit proof:** old databases migrate without data loss; duplicate agent creation requests return the same agent; fixed-point amounts reject invalid precision; concurrent budget reservations cannot exceed the cap.
- **Live proof:** no billable sandbox. Use recorded API fixtures and a disposable non-funded Conway account only if the operator separately authorizes it.
- **Performance proof:** record trunk and branch p95 for portfolio summary reads with 100, 500, and 1,000 synthetic agents. Fail if the 500-agent summary exceeds 300 ms locally or if a request reads worker secrets or full transcripts.

### PR-2: Provision isolated agents and expose no peer interface

- **Depends on:** PR-1.
- **Touch:** new `src/portfolio/provisioner.ts`, `src/portfolio/worker-adapter.ts`, `src/replication/spawn.ts` only for shared low-level sandbox helpers if needed, `src/agent/tools.ts`, `src/config.ts`, `src/identity/wallet.ts`, and tests.
- **Build:** create one independent worker for each portfolio record. Use a separate sandbox, configuration, key, database path, and skills directory. The portfolio manager keeps a mapping from portfolio ID to worker endpoint and provider sandbox ID. Workers do not inherit parent lineage. Omit child listing, spawning, and messaging tools from portfolio workers. Never expose the manager's provider key or global database to a worker.
- **Result:** two workers can pursue different missions at the same time. Each worker receives only its own mission, wallet address, budget view, and local task history.
- **Unit proof:** two-agent tests assert no shared paths, wallet files, database handles, prompt lineage, tool routes, or provider secrets. Negative authorization tests attempt to query a sibling ID and must return not found.
- **Live proof:** after separate approval, provision two disposable workers with different missions. Inspect their prompts, filesystem roots, runtime config, wallet addresses, and API permissions. Confirm that each worker cannot call another worker's adapter.
- **Performance proof:** record trunk and branch creation latency for one worker and for two concurrent workers. Fail if the second creation waits on the first worker's inference loop or if provisioning duplicates the provider request after a retry.

### PR-3: Enforce the $20 budget and retire workers safely

- **Depends on:** PR-1 and PR-2.
- **Touch:** `src/portfolio/budget.ts`, `src/portfolio/lifecycle.ts`, `src/conway/topup.ts`, `src/conway/topup-guard.ts`, `src/agent/loop.ts`, `src/agent/tools.ts`, and financial tests.
- **Build:** default each new agent to a $20 lifetime authorization. Include sandbox provisioning, recurring hosting, inference, tools, and chain costs. Use a budget broker for every payable action. Disable automatic top-up and refill. Reserve likely sandbox cost before starting. Stop the worker before committing a charge that would cross the cap. Read live Conway tier pricing and health before provisioning.
- **Spend policy:** begin with a low-cost model for classification and planning. Route work to a higher-cost model only when a deterministic gate shows that expected value justifies the added cost. Bound tokens, tool calls, retries, concurrency, and daily spend. Cache reusable research per agent, not across agents. Require a buyer, approved marketplace task, or explicit operator-funded experiment before substantial work.
- **Stop policy:** retire when the approved budget is exhausted or the user-selected trial period ends without verified revenue. Pause the worker and block new paid actions. Preserve the audit data and wallet. Since Conway deletion is unsupported, label the worker retired and disclose any remaining provider charges until the sandbox expires or an operator stops it through a supported provider path.
- **Result:** no hidden top-up or automatic refill. The dashboard explains what money is reserved, spent, and still available.
- **Unit proof:** concurrent spend requests at $19.99 cannot push total authorized cost over $20; malformed balance or cost data fails closed; failed payment reconciliation never retries with a new payment intent; stop and restart preserve the cap; retirement does not delete receipts.
- **Live proof:** simulate spending to $19.99, attempt another charge, and confirm the worker stops before the charge. Test funding behavior on a local provider fixture. Do not use mainnet.
- **Performance proof:** measure spend-gate overhead at 1, 10, and 50 agents. Fail if the gate adds more than 50 ms p95 to a local action or allows any over-budget action under a 100-request concurrency test.

### PR-4: Tie work selection to real buyers and verified money

- **Depends on:** PR-1 and PR-3.
- **Touch:** `src/revenue.ts`, `src/revenue-cli.ts`, `src/state/schema.ts`, `src/state/database.ts`, new `src/portfolio/revenue.ts`, payment-source adapters, and tests.
- **Build:** associate invoices, job IDs, wallet addresses, receipts, expenses, and refunds with one portfolio agent. Keep the existing Base USDC receipt verifier. Add revenue eligibility to task creation: the agent may execute an approved task with a verifiable customer payment, an approved marketplace payout, or an explicit speculative budget. A plan, proposal, expected revenue field, or generated artifact is not income.
- **Result:** every agent view can explain what was sold, who paid, when settlement finalized, what the agent spent, and what profit the owner actually received.
- **Unit proof:** replay invoices, duplicate events, refunds, internal transfers, unfinalized receipts, wrong tokens, and reorg fixtures. Assert correct agent attribution and no double counting.
- **Live proof:** use Base Sepolia or a local RPC fixture to issue and settle an invoice. Do not send live funds. If a job marketplace is selected later, test its sandbox or mocked settlement.
- **Performance proof:** measure ledger reconciliation for 100, 10,000, and 100,000 entries. Fail if the 10,000-entry report exceeds one second locally or counts the same settlement twice.

### PR-5: Build the private portfolio and agent dashboards

- **Depends on:** PR-2, PR-3, and PR-4.
- **Touch:** new `packages/dashboard/`, new local dashboard API under `src/dashboard/`, `src/index.ts`, workspace configuration, and UI tests.
- **Build:** prototype two views before choosing one: an island-first map and a conventional metrics dashboard with the island as a project illustration. Compare desktop and mobile behavior, data clarity, and keyboard access. Add a private browser dashboard after choosing the stronger prototype. Bind to localhost by default and use a session token, origin checks, and CSRF protection for state-changing routes. The portfolio screen shows one island per agent, with status, mission, budget remaining, verified revenue, costs, and profit. Selecting an island opens its own project view with the build/artifact map, task timeline, work analytics, income evidence, cost breakdown, runway, and retirement status. Add a list view, keyboard navigation, accessible names, responsive layouts, empty states, stale-data labels, and clear distinction between actual, estimated, and pending money.
- **Visual direction:** use the attached top-down island image as the layout reference, not as permission to imply activity that the event data cannot prove. Agent structures represent real projects and their current status. Keep financial cards legible and use restrained decoration so the money data remains primary.
- **Security boundary:** dashboard routes accept one selected portfolio ID. Worker contexts never receive portfolio endpoints or credentials. Do not expose prompts, wallet secrets, or private artifacts on a public network.
- **Result:** clicking an agent shows its own business and finances, while the user can compare agents in the portfolio view.
- **Unit proof:** API authorization tests, accessibility checks, and component tests cover every money state and lifecycle state.
- **Live proof:** run the dashboard locally with two fixture agents. Click between them and verify their names, tasks, wallet addresses, metrics, and project artifacts never mix. Test empty, loading, stale, failed, retired, and narrow-screen states with the project UI driver.
- **Performance proof:** capture the old-value baseline before UI work. With 100 fixture agents, fail if the overview takes more than one second to become interactive locally, or if selecting one agent fetches full data for all agents.

### PR-6: Add measured low-cost earning experiments

- **Depends on:** PR-3 and PR-4. The dashboard from PR-5 is useful but not required to test the earning policy.
- **Touch:** new revenue-source adapters under `src/portfolio/revenue-sources/`, work policy and evaluation modules, configuration, and tests.
- **Build:** begin with one operator-approved, low-cost service per agent and real buyers or paid tasks. Require a written experiment card with the buyer, price, expected costs, allowed channel, success measure, and stop rule. Compare different agents as independent hypotheses. Do not let an agent trade, create tokens, send unsolicited bulk messages, claim revenue before settlement, or expand permissions by itself.
- **Result:** each agent has a distinct business focus and can prove whether it earned more than it cost. The portfolio can stop weak experiments and allocate later budgets to evidence-backed ideas.
- **Unit proof:** the agent rejects work without a verified payment route or approved experimental budget; outcome scoring uses verified external payments and full tracked costs; stop rules remain fixed under prompt injection.
- **Live proof:** use a paid-task sandbox or a user-approved buyer test after separate approval. Record manual work and user intervention. No unsolicited outreach.
- **Performance proof:** measure cost per completed experiment and verified revenue per dollar spent. Use a small, pre-registered test. Do not claim a return improvement unless there is a baseline, enough independent observations, and settled money.

## Dependencies

```text
PR-1 records and provider billing boundary
  ├── PR-2 isolated worker provisioning ─┐
  └── PR-3 $20 budget and retirement ────┼── PR-5 dashboard
        └── PR-4 verified revenue and costs
              ├── PR-5 dashboard
              └── PR-6 paid-work experiments

PR-3 also gates PR-4 and PR-6.
```

PR-2 and PR-3 can proceed in parallel only after PR-1's records and billing decision are accepted. PR-5 waits for the isolated-worker and accounting contracts. PR-6 waits for hard budgets and verified settlement.

## Major risks and decisions

1. **$20 cannot be made equivalent to $50 by model routing alone.** $20 is 40% of $50. Matching the same runtime requires at least a 60% reduction in all costs, including hosting, before accounting for lower model capability or payment fees. Treat equivalent earning as a hypothesis for controlled tests.
2. **A $20 Conway credit transfer does not automatically cap all costs.** Sandbox hosting may be charged to the owner account, and the current API may not expose per-sandbox billing. PR-1 blocks any claim of a hard cap until those costs can be isolated or attributed and enforced.
3. **Unlimited is not literal.** Remove the hard-coded limit of three, but provider quotas, wallet creation, local disk, CPU, and the user's total budget still limit active agents. The manager must enforce a portfolio-wide spending ceiling as well as the $20 per-agent limit. Creating an agent must show the total possible commitment before confirming.
4. **A real agent cannot promise to earn.** The current reports show that completed tasks can produce zero sales, and repeated top-ups can lose real funds. Optimize for verified net profit. Never market a projected return as guaranteed.
5. **Deleting a sandbox is not supported by this provider client.** Retire and stop the worker, preserve proof, and show any ongoing hosting commitment. Do not delete the wallet or ledger to make the dashboard look profitable.
6. **Revenue depends on distribution.** The checkout has invoice verification but no customer marketplace, buyer pool, or sales channel. A real paid-work integration requires choosing an actual customer source. No code change can establish demand by itself.
7. **The working tree is already dirty.** Review the pre-existing economics changes before implementation. Keep the portfolio plan and future implementation changes separate.

## Scope and estimate

The proposed work is six product PRs plus a provider billing spike and a final acceptance pass. Estimate: 3 to 6 weeks for one engineer, excluding provider account access, marketplace approval, customer acquisition, and any security remediation found during the billing spike. This estimate is a planning judgment, not a measured schedule.

The first release should support local dashboard access, isolated Conway workers, per-agent budgets, verified Base invoice receipts, low-cost task gating, and safe retirement. Delay hosted dashboards, public agent discovery, arbitrary token trading, automatic portfolio-wide reinvestment, and unrestricted outbound sales until the first release has measured evidence.

## Approval boundary

This document is the plan. No agent was provisioned, no payment was sent, no customer was contacted, and no production code was changed for this request. Start implementation only after the operator explicitly approves the plan. Obtain separate approval before any billable sandbox, mainnet transfer, public exposure, or external outreach.
