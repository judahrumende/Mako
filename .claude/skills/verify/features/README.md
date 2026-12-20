# Archipelago verification map

Launch and run Doctor using [the verify skill](../SKILL.md). Use an empty fleet, isolated port, and a disposable browser session. Each feature lists any fixtures it needs. Restart with a new fleet after a feature that changes state.

- [Create an agent](create-agent.md). Browser wizard, cancellation, persisted settings, and legacy CLI setup.
- [Browse an agent workspace](workspace.md). Island file listing, navigation, and text preview.
- [Run and schedule jobs](jobs.md). Foreground jobs, spend, recovery, and unattended scheduling.
- Chief of Staff conversation. Run `PLAYWRIGHT_CHANNEL=chrome node --import tsx scripts/verify-dashboard-audit.mjs` or `PLAYWRIGHT_ENGINE=webkit node --import tsx scripts/verify-dashboard-audit.mjs` under Node 22. The disposable fixture verifies chat submission, real thinking activity, reload recovery, completed output, profile and avatar persistence, and reduced motion. Run `src/__tests__/chatgpt-plan.test.ts` and `src/__tests__/business-mcp-sales.test.ts` with Vitest for provisional responses and observed source previews.
- Approved model spending policy. Run `pnpm exec vitest run src/__tests__/approved-model-spending.test.ts src/__tests__/setup-launcher.test.ts src/__tests__/chatgpt-plan.test.ts`. Repeat the ChatGPT plan test with `PLAYWRIGHT_ENGINE=webkit`. The disposable fixtures verify first-launch consent, subscription-first setup, Settings backup activation, monetary reservations, delegation, exact model selection, and uncertain request handling without live charges.
- [Fulfill a paid report](paid-report.md). AUD invoices, manual bank confirmation, one job per payment, and manual delivery.
- [Run a commercial pilot](../../../../.audit/commercial-pilot-runbook.md). From the built CLI, run `node scripts/verify-commercial-pilot.mjs` for manual USD settlement, costs, repeat orders, and escrow.
- Use `pnpm exec vitest run src/__tests__/commercial-work.test.ts` for the beginner **Work** journey in Chromium. It drives the no-key sample, saved draft, manually recorded USD receipt, paused report download, correction, replacement repeat quote, and funded implementation. It uses disposable local state and does not contact payment services.

Use stable labels and IDs from the recipes. Capture the user action and confirm its effect using a second view or on-disk artifact. Log any missing prerequisite with the command that exposed it. A CLI result does not prove a browser entry point, and a fixture result does not prove a real provider or settlement.
