# Run Automaton on our own infrastructure

Run one Automaton on a Linux VPS with local SQLite and an OpenRouter key from the operator's account. The finished project must start, accept work, idle, pause on budget exhaustion, and restart without a Conway account, key, endpoint, or credit balance. Remove Conway-specific CLI commands and tools after migrating the callers. Keep the source revision and a state backup for rollback; do not maintain a second production runtime.

Landing order: **PR 1 baseline → PR 2 provider and accounting → PR 3 standalone runtime and Conway removal → PR 4 cost policy → PR 5 deployment.** PR 4 and the packaging portion of PR 5 can branch after PR 3, but the production cutover waits for PR 4. Operator review gates the PR 3 capability changes, PR 4 scheduling defaults, and PR 5 cutover.

## Why Conway is in the loop today

| Job | What the checkout does | Replacement |
| --- | --- | --- |
| Startup and identity | `src/index.ts` and `src/setup/wizard.ts` require or provision a Conway key and attempt registration. | Create configuration locally. Preserve existing identity and history. Keep wallet use optional for workflows that actually need it. |
| Model calls | `src/conway/inference.ts` sends main turns through Conway, direct OpenAI or Anthropic, or Ollama. Planning and workers use a separate `ProviderRegistry` and `UnifiedInferenceClient`. A custom worker provider alone leaves the main turn on its old path. | Use one explicit provider policy and spending boundary for every model caller. Keep OpenRouter as the deployed default. |
| Runtime state | `src/agent/loop.ts` reads Conway credits per turn. `src/heartbeat/tasks.ts` can mark the agent dead after persistent zero Conway credits. A text-only turn with nothing queued sleeps for a minute and then the outer loop runs again. | Derive readiness from configured inference limits, queued work, and operator pause. Keep maintenance checks independent of model calls. |
| Execution and platform services | `src/agent/tools.ts`, `src/git/`, `src/replication/`, and parts of the CLI use Conway for execution, file access, public ports, child VMs, and credits. | Start with named, workspace-scoped tools for ordinary tasks. Omit managed sandbox creation, port and domain provisioning, credit transfers, and child spawning. Keep payments and unrestricted execution outside the first deployment. An isolated job runner, if needed later, is a separate decision. |
| Portfolio dashboard | `src/dashboard/server.ts` serves fixture data on loopback. It does not operate the live agent or report its bill. | Keep the demo separate. Serve it as static assets if a public portfolio is needed. Report live spend through CLI and logs first. |

The Base USDC invoice commands in `src/revenue.ts` and `src/revenue-cli.ts` are separate from Conway credit purchases. Preserve historical invoices and verification where feasible. Do not give the hosted process a funded wallet just to keep inference working.

## Hosting comparison

Public prices checked December 1, 2026. Quotes exclude tax and optional remote storage unless noted.

| Option | Monthly cost | Fit |
| --- | ---: | --- |
| Existing always-on machine | $0 in additional hosting fees, plus electricity and backup | Cheapest for a pilot if the machine already stays on. Sleep, reboots, and network outages affect availability. |
| [DigitalOcean Basic](https://www.digitalocean.com/pricing/droplets) | $6 for 1 GiB or $12 for 2 GiB. Weekly backups bring these to $7.20 or $14.40 at the published 20% rate. | Recommended starting point: 2 GiB with weekly VM backup. Build off-host and measure before downsizing. Use a separate SQLite backup for a shorter recovery window. |
| [Hetzner Regular Performance](https://www.hetzner.com/cloud/regular-performance/) | EU CPX02 1 GB listed at €5.49 and CPX12 2 GB at €9.99, excluding VAT. Confirm IP, regional availability, and backup charges in the console. | Good alternative if its EU region fits. [Hetzner's cheaper CX line](https://www.hetzner.com/cloud/cost-optimized/) is marked unavailable on the public page; do not plan around it. |
| [Railway Hobby](https://railway.com/pricing) | $5 floor including usage. At 0.5 GB average memory, 0.1 average vCPU, a 1 GB volume, and 1 GB egress: about $7.20. At 1 GB average memory with the same other usage: about $12.20. | Less Linux administration. The bill varies with resource use. Use one persistent volume and one worker. Confirm measured resource usage before choosing it. |
| Request-driven serverless hosting | Varies | Fits a static portfolio. The current agent uses durable timers and a persistent SQLite writer, so this is a poor fit for the live runtime. |

No managed database, GPU, or cluster is needed for the initial deployment. Run Node 22 with the pinned pnpm version, one service-managed process, persistent writable state, and read-only application files. Keep the dashboard private if it gains live data. Store a separate encrypted backup off-host and prove restore before cutover.

## Inference cost and limits

Use a dedicated runtime key from the operator's OpenRouter account through `OPENROUTER_API_KEY`. Use a separate staging key. Store neither key in JSON configuration, SQLite, prompts, dashboard assets, or logs. Use a dedicated service secret and do not give workspace tools access to the runtime environment. OpenRouter calls this an API key. Its separate [BYOK feature](https://openrouter.ai/docs/guides/overview/auth/byok.md) uses upstream provider accounts and is optional.

Illustrative spend in USD, using [OpenRouter's public model catalog](https://openrouter.ai/api/v1/models). Each call assumes 8,000 input and 750 billed output tokens, including any billed reasoning. The table excludes caching, retries beyond the stated request count, extra tools, tax, and the Standard credit-purchase fee, [published at 5.5%](https://openrouter.ai/pricing). These are list-price scenarios, not a Conway invoice or observed spend.

| Model or mix | Input / output per million | 1,000 calls | 3,000 calls | 10,000 calls |
| --- | ---: | ---: | ---: | ---: |
| GPT-5.2, the current normal routing baseline | $1.75 / $14 | $24.50 | $73.50 | $245.00 |
| Gemini 3.1 Flash-Lite | $0.25 / $1.50 | $3.13 | $9.38 | $31.25 |
| GPT-5 mini | $0.25 / $2 | $3.50 | $10.50 | $35.00 |
| Gemini 2.5 Flash-Lite | $0.10 / $0.40 | $1.10 | $3.30 | $11.00 |
| 90% Gemini 3.1 Flash-Lite, 10% GPT-5.2 | Weighted by call count | $5.26 | $15.79 | $52.63 |

At 3,000 calls, the illustrative mix costs 79% less for model tokens than all GPT-5.2. Add the 2 GiB Droplet with weekly backup and the nominal credit fee, and the example is about **$31/month**, excluding taxes and separate backup storage. At 1,000 calls it is about **$20/month**. The 90/10 split is a budgeting scenario; a live task evaluation must establish the actual split. Each minute of unnecessary inference adds up: one request per minute is 43,200 calls in 30 days, or about $227 in model usage at the modeled mix.

Start with a proposed $20/month OpenRouter key limit and a $1/day app limit, one in-flight request, and capped tool output and context. Monitor actual provider spend and pause paid work when the limit is reached. Use explicit model IDs, [provider parameter support and price caps](https://openrouter.ai/docs/guides/routing/provider-selection), and capped retries. Handle a spent key or invalid credentials as a pause rather than silently switching accounts or providers. Use [returned usage](https://openrouter.ai/docs/cookbook/administration/usage-accounting.md) for actual spend, with sub-cent precision. Where provider cost is missing, mark the amount estimated or unresolved and reconcile it against activity. Keep provider credit purchase fees and infrastructure separate from model charges.

## Implementation and gates

### PR 1 · Establish the baseline

- [ ] No dependencies. Scope: existing CLI, SQLite reporting, and an offline repeatable task replay.
- [ ] Collect existing usage if available: calls per completed task, calls during idle, input/output and cached tokens, retries, model charges, worker charges, VPS costs, and marginal charges from third-party tools. Prefer provider activity and invoices over the current per-call rounded SQLite estimates. Record missing numbers as missing.
- [ ] Compare the same 20–30 representative operator-approved tasks and a no-work idle window. Include tool calls with named inputs and bounded outputs. Record success, cost per successful task, and latency. Set the baseline before changing routing.
- [ ] Verify that the report agrees with a known small request set and works without sharing credentials or production prompts. No default behavior changes.

### PR 2 · Route inference and reconcile spend

- [ ] Depends on PR 1. Scope: `src/inference/`, `src/conway/inference.ts`, `src/agent/worker-inference-bridge.ts`, `src/config.ts`, `src/types.ts`, and SQLite cost readers/writers.
- [ ] Reuse the OpenAI-compatible transport. Route the main loop and planner/worker paths through one provider setting and one budget ledger. Validate provider responses at the boundary. Use a single consistent money unit and store request IDs, purpose, model, provider, tokens, cost source, and actual or estimated charge.
- [ ] Apply budget checks before sending requests and account for in-flight spend. Reconcile actuals once per provider request ID. Preserve historical cost rows and their meaning. Treat missing attribution as unknown rather than a free call.
- [ ] Verify tool-call round trips, including tool-result IDs and structured planner outputs. Test invalid keys, spent limits, rate limiting, timeouts, and missing usage. In an isolated staging run with a separately capped key, check that both execution paths send requests to OpenRouter and that billed totals reconcile within $0.01 for a small settled batch. Fail if transport-only changes raise request count on the same replay.

### PR 3 · Run without Conway and remove its integrations

- [ ] Depends on PR 2. Scope: `src/index.ts`, `src/setup/`, `src/agent/`, `src/heartbeat/`, `src/identity/`, `src/orchestration/`, `src/replication/`, Conway-related code in `src/git/`, `src/self-mod/`, `src/skills/`, `src/social/`, `src/survival/`, `packages/cli/`, and startup scripts.
- [ ] Replace Conway provisioning, heartbeat registration, credit-tier decisions, and balance-driven startup. Keep durable job state and a local operator input path. Replace necessary workspace file operations with constrained local operations. Remove Conway commands, tools, and client code after their callers migrate. Keep generic HTTP and any independent chain helpers that still have callers in neutral modules.
- [ ] Review lost features with the operator: managed sandboxes and public port/domain actions, Conway credit purchases and transfers, remote child and registry functions, and Conway-backed CLI commands. Migrate shell-dependent workloads only after an explicit decision about a separate execution environment. Never make the host shell or the process secrets a substitute for the Conway sandbox.
- [ ] Run the normal CLI against a blank home and a copy of pre-change state with Conway destinations blocked. Verify one approved task, restart recovery, retained identity and invoice history, and zero Conway calls. Verify that no tool can provision compute or spend money in the first hosted configuration. Fail if restart duplicates a task or makes a billable call for the already-completed fixture.

### PR 4 · Stop paying for idle loops and choose the cheapest passing model

- [ ] Depends on PR 3. Scope: the main loop, scheduler, prompt/context assembly, and routing policy.
- [ ] Keep the process up and wake inference only for a new input, due job, or explicitly requested follow-up. Keep health checks deterministic. Preserve a durable wake or job record across restarts. Start with the 3.1 Flash-Lite and GPT-5 mini candidates for tool use, GPT-5.2 for capped escalation, and 2.5 Flash-Lite for narrower tasks if it passes. Prefer fixed rules over an extra model call to choose a model.
- [ ] Trim redundant history and tool output before adding summarization. Preserve tool-call/result relationships and user instructions. Try prompt caching only after measuring prefix stability and provider cache-read counts.
- [ ] Pass when a one-hour no-work staging run makes zero paid calls and a queued job wakes the agent once. Compare with PR 1 before widening rollout. Initial acceptance targets: at least 50% lower cost per successful task, no regressions on required tool flows, no more than one additional failure per 20 tasks, and p95 task latency no worse than 20% over baseline.

### PR 5 · Deploy and prove the restore

- [ ] Packaging depends on PR 3. Cutover depends on PR 4. Scope: service definition, release packaging, operator runbook, and backup/restore procedure.
- [ ] Build on Linux with matching Node and SQLite native module versions. Use a single non-root process with persistent local state, restart on failure, graceful `SIGTERM`, log rotation, and limited outbound access. Use SQLite's online backup API or stop the writer for the final copy. The current copy script can proceed after a failed checkpoint, so it is not evidence of a consistent live snapshot.
- [ ] Rehearse on a restored copy first. Verify a normal task, reboot, restore, retained state, and no duplicate jobs. Pilot on 2 GiB for at least 48 hours. Consider 1 GiB only if peak whole-host memory stays below 700 MiB on the target workload and there is no swap churn or out-of-memory restart.
- [ ] Keep the previous revision, compatible pre-migration snapshot, and original host through acceptance. Stop the old writer before switching. On rollback, stop the new writer first and reconcile work completed since cutover before resuming write operations. Cancel the old provider only after restore and the billing review pass.

## What is verified now

- Public pricing and advertised tool support came from the host pricing pages and the OpenRouter model catalog. Model quality on this workload, real token volume, full monthly savings, and Linux memory sizing remain unmeasured.
- The local default `~/.automaton/state.db` and `automaton.json` were absent. No production invoice or provider activity export was available in this checkout.
- The five existing focused inference and dashboard suites passed all 122 tests on Node 22. The shell's Node 26 failed to load the SQLite native module compiled for Node 22. This is a deployment compatibility finding, not an inference regression.
- No host was provisioned, no key was supplied, and no paid model call was made. Only this plan was added.
