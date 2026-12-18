# Delegated Business acceptance

Run `src/__tests__/delegated-business-acceptance.test.ts` with Node 22:

```sh
pnpm exec vitest run src/__tests__/delegated-business-acceptance.test.ts
PLAYWRIGHT_ENGINE=webkit pnpm exec vitest run src/__tests__/delegated-business-acceptance.test.ts
pnpm typecheck
```

Chrome is the default browser. The test creates a disposable fleet in `.scratch`, starts the real dashboard and dispatcher, and submits work through the browser.
Only the provider, Brave Search, public page transport, and Gmail endpoints are fixtures. Browser requests outside the local dashboard are blocked. No live mail, charges, or financial transactions occur.
The fleet uses a configured limit of 12 model requests per job instead of the default six. The collection job uses ten requests, including the four child requests.

The scenario follows an office collection request assigned to Alpha. The fixture checks the actual page text, delays both child requests simultaneously, and confirms that Beta can complete independent work while both children remain active. The owner can inspect completed child evidence, the cited source, the recorded mail outcome, and the original nested file. The Chief reads the authorized file through its tool. Alpha incorporates a direct owner correction and recalls the result in a later conversation.

The test also checks model costs against the parent and peer agent records, keeps the original conversation intact, and checks that the fleet and its earnings do not change when a temporary Subagent completes.
The later direct owner request starts a new chat and recalls the delegated history without merging the two work identities.

## Acceptance evidence

The integrated test exercises the positive path. The existing focused tests cover the failure paths and boundary cases that do not belong in the same scenario.

| Ticket 20 criterion | Further evidence |
| --- | --- |
| Assignment links, durable dispatch and duplicate submission | `src/__tests__/automatic-delegation.test.ts` |
| Independent top-level jobs, overlapping child requests, independent parent result collection, reservation limits, failure and recovery | `src/__tests__/parallel-execution.test.ts`, `src/__tests__/parallel-subagents.test.ts`, `src/__tests__/background-subagents.test.ts`, `src/__tests__/subagents.test.ts` |
| Source discovery, denied reads, redirects, exact read citations, child attribution, stale context and source links | `src/__tests__/conversation-research.test.ts`, `src/__tests__/conversation-sources.test.ts`, `src/__tests__/subagent-capabilities.test.ts` |
| Actual nested writes, missing files, provenance and scoped Chief inspection | `src/__tests__/conversation-files.test.ts`, `src/__tests__/delegated-files.test.ts`, `src/__tests__/delegation-records.test.ts`, `scripts/verify-conversation-files.mjs` |
| Shared Gmail, local drafts, thread conflicts, exact-send recovery and commercial refusals | `src/__tests__/conversation-mail.test.ts`, `src/__tests__/ordinary-mail-send.test.ts`, `src/__tests__/gmail-connectors-dashboard.test.ts` |
| Failure, bounded Chief revisions, direct intervention and paused Worker | `src/__tests__/automatic-delegation.test.ts`, `src/__tests__/delegation-follow-ups.test.ts`, `src/__tests__/delegation-records.test.ts` |
| Session time boundary, grouping, explicit continuation, legacy transcripts and scoped recall | `scripts/verify-work-sessions.mjs`, `src/__tests__/conversation-memory.test.ts`, `src/__tests__/delegation-records.test.ts` |
| Spending limits and independent accounting | `src/__tests__/openrouter.test.ts`, `src/__tests__/chatgpt-plan.test.ts`, `src/__tests__/parallel-execution.test.ts`, `src/__tests__/ordinary-mail-send.test.ts`, `src/__tests__/manual-finance.test.ts` |
| Report settlement and reversals, sales and report delivery approval, permanent Worker creation | `src/__tests__/report-order-pay-gate.test.ts`, `src/__tests__/commercial-work.test.ts`, `src/__tests__/sales-dashboard.test.ts`, `src/__tests__/business-playbook-dashboard.test.ts` |
| Disconnected and empty-fleet states, five sidebar tabs, filters, responsive layouts, keyboard focus, draft preservation and reduced motion | `src/__tests__/brave-connectors-dashboard.test.ts`, `src/__tests__/conversation-recovery-ui.test.ts`, `scripts/verify-dashboard-audit.mjs`, `scripts/verify-sidebar-context.mjs`, `scripts/verify-worker-conversations.mjs`, `scripts/verify-file-explorer.mjs`, `scripts/verify-subagents.mjs`, `scripts/verify-parallel-subagents.mjs` |

Each script uses the project's supported Node.js runtime. The browser scripts document their own fixture setup. The integrated case requires the parallel Subagents and delegated output provenance changes.

Run the automatic Subagent collection scenario in both browsers:

```sh
SUBAGENT_COLLECTION=automatic node --import tsx scripts/verify-parallel-subagents.mjs
PLAYWRIGHT_ENGINE=webkit SUBAGENT_COLLECTION=automatic node --import tsx scripts/verify-parallel-subagents.mjs
```

The parent attempts to finish while both helpers are running. Verify that the dashboard shows collection in progress, retains each helper's result across reload, and commits only the synthesized response. The fixture checks that the parent receives each helper result once and that no additional helper is spawned.
