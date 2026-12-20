# Create an agent

New dashboard agents use ChatGPT for text replies. The optional capped OpenAI API backup supports authorized work and automatic jobs. The terminal `init` command remains a legacy OpenRouter setup path.

## Sub-features

- `setup-open` opens the shared guided setup from Home, Agents, or the Classic dashboard.
- `setup-ideas` shows the Chief of Staff investment forecast or suggests editable Worker tasks.
- `setup-cancel` exits or discards an unsaved agent draft. Banking and spending settings already saved on their own steps remain saved.
- `setup-save` creates the agent in the fleet. With no API backup connected, the initial bounded job waits.
- `setup-cli` initializes a legacy local agent with an externally managed key.

## How to get to it (user POV)

Open `/agents/new`, or select **Set up an agent** on an empty fleet. Setup opens `/agents/new/chief-of-staff` for the first agent.

Enter the name, review the investment forecast, and save the banking and spending settings. Connect ChatGPT, skip or configure the shared tools, and review the setup before creating the Chief of Staff.

For subsequent agents, choose a task and name, connect ChatGPT, and review before saving. Worker proposals open at `/inbox/worker-proposals/<job-id>`. Classic creation links use the same guided screens.

On first native launch, the launcher opens the official ChatGPT browser consent page if no connection is saved. Later launches reuse the saved connection. Use Settings to reconnect or configure the optional capped OpenAI API backup at `/settings#connections`.

## Verify the dashboard without live providers

Run these commands from the repository root with Node.js 22. Each test or audit starts its own disposable fleet and dashboard. Do not supply actual provider credentials or authorize live consent.

```bash
pnpm exec vitest run src/__tests__/chatgpt-plan.test.ts src/__tests__/setup-launcher.test.ts
pnpm exec vitest run src/__tests__/dashboard-server.test.ts -t 'opens guided ChatGPT setup'
PLAYWRIGHT_ENGINE=webkit pnpm exec vitest run src/__tests__/chatgpt-plan.test.ts
PLAYWRIGHT_CHANNEL=chrome node --import tsx scripts/verify-dashboard-audit.mjs
PLAYWRIGHT_ENGINE=webkit node --import tsx scripts/verify-dashboard-audit.mjs
```

- The ChatGPT plan test drives the real setup screens with a simulated consent callback and provider responses. Confirm the `chatgpt`, `openai` provider chain, a private saved account connection, and a queued initial review with no API attempt until a simulated backup connection is saved in Settings.
- The Classic entry test opens each creation link and a recorded Worker proposal. Confirm the guided path is used and that real setup shows ChatGPT rather than an OpenRouter key field.
- The dashboard audit uses an explicitly configured loopback OpenRouter fixture. Confirm the name and investment draft, cancellation, saved banking and limits, reload without persisted key text, and subsequent Worker creation. The fixture-only OpenRouter form is not the real setup flow.

Retain test output, exit status, and the audit's printed evidence directory. A passing fixture does not verify live consent, account eligibility, or billing.

## Verify legacy terminal setup

Use the isolated `cli` helper from [the verify skill](../SKILL.md). Do not run an inference job or supply a key.

```bash
cli init verify-terminal 'Write only assigned fixtures.'
cli inspect verify-terminal
cli jobs verify-terminal
curl --noproxy '*' -fsS "$ORIGIN/api/agents/verify-terminal"
```

Expect an agent named `verify-terminal` with no jobs or provider attempts. The dashboard detail reports `providerChain: ["openrouter"]`. The CLI agent requires an externally managed key for real inference. This legacy initialization does not exercise the guided dashboard setup.
