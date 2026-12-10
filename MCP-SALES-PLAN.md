# One-connection sales for Archipelago

Research date: 6 December 2026. This is an implementation proposal. No live provider account, mailbox, or customer message was created during research.

## Target experience

After setting up the existing inference provider, the owner connects one MCP service in Archipelago and chooses whether to enable business discovery and a dedicated business inbox. The owner does not create a Brave Search account, Gmail account, Google Cloud project, or individual provider API keys.

Chief of Staff discovers relevant businesses, reviews incoming enquiries, and prepares responses. The owner approves messages to consenting recipients and confirms actual bank receipts. The existing AUD 299 supplier audit, deterministic report generation, and payment gate remain the first commercial workflow.

Use a single fleet-level Composio MCP session with managed Instant tools. Use Tavily for public search and AgentMail for a dedicated email address. This is the closest documented option to one connection for autonomous discovery and two-way communication.

The connection itself still requires authorization. Composio's application integration uses a project-scoped credential and a session URL. Instant Tools require an enabled project setting, sufficient prepaid credit, and supported tool versions. A sign-in-only onboarding experience is a target, not a verified capability of the application SDK.

## Research and alternatives

| Option | Owner setup | What it provides | Limitation |
| --- | --- | --- | --- |
| Composio MCP with Instant Tavily and AgentMail | One Composio connection, enable Instant, approve costs | Public search, dedicated email, replies, one credential boundary | Paid mailbox and search, account eligibility and balance |
| OpenAI web search and managed Gmail MCP | Existing OpenAI credentials, MCP authorization, Gmail consent | Search and existing mailbox access | Still requires a Gmail account |
| Archipelago MCP connected to ChatGPT | Authorize Archipelago in supported host | Ask about agents, jobs, sales, and finance | Inbound MCP does not grant Archipelago access to the host's tools or create a mailbox |
| Native customer portal | Existing inference credentials, publish a separate customer endpoint | Enquiries, file uploads, invoices, report downloads | Requires customer access and distribution; no external email delivery |
| Local browser MCP | Local browser setup, separate sign-in for private services | Public website research and interactive browsing | Variable reliability and no independent messaging identity |
| Direct AgentMail | Separate AgentMail account and API key | Free-tier dedicated mailbox | Adds a second provider connection if search uses another service |

### OpenAI compatibility

The [GPT-6 Luna model page](https://developers.openai.com/api/docs/models/gpt-6-luna) lists web search and hosted MCP support. [Web search](https://developers.openai.com/api/docs/guides/tools-web-search) returns source annotations and search-call records. [OpenAI pricing](https://developers.openai.com/api/docs/pricing) bills search at USD 0.01 per call plus model tokens.

However, the official [Sign in with ChatGPT preview restrictions](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) exclude hosted MCP and connectors. Web search depends on the selected model and account policy. Plan usage also excludes the `max_tool_calls` and `max_output_tokens` request fields. Local MCP execution through ordinary function tools is supported.

Therefore, Archipelago should own MCP execution rather than depend on OpenAI-hosted MCP. Both Luna and the ChatGPT Pro fallback continue to call the existing local tools. A separately budgeted native OpenAI search could become an alternative discovery provider after proving its full cost is bounded.

The [ChatGPT custom MCP help page](https://help.openai.com/en/articles/12584461-developer-mode-and-custom-mcp-connectors-for-chatgpt) currently says Pro users can connect custom read/fetch tools, while full write support is available to eligible Business and Enterprise/Edu workspaces. An [OpenAI Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) can connect a private server without exposing the dashboard publicly, subject to tunnel permissions. Neither is required to run the local sales scheduler.

### Provider capability and pricing evidence

- [Composio Connect](https://docs.composio.dev/docs/composio-connect) documents a shared remote MCP connection. Its generic client configuration uses a consumer credential.
- [Composio session MCP endpoints](https://docs.composio.dev/docs/sessions-via-mcp) document a project-controlled session, a fixed tool allowlist, and MCP authentication headers. Direct MCP calls bypass SDK execution hooks.
- [Instant Tools](https://docs.composio.dev/docs/instant-tools) run on Composio's provider accounts, without individual accounts or keys. Instant availability is per tool. There is no built-in hard session dollar cap, and prepaid balance checks are asynchronous.
- [Tavily toolkit](https://docs.composio.dev/toolkits/tavily) documents basic search at USD 0.008 per search through Instant Tools.
- [AgentMail toolkit](https://docs.composio.dev/toolkits/agent_mail) documents creating inboxes at USD 2 per month, prepaid for selected months, on `composio.agentmail.to`. It supports sending and replying at USD 0.002 per email and inbox/thread reads without an Instant surcharge. The signed inbox identifier differs from the public email address. Extending an inbox costs another USD 2 per month.
- [Composio platform pricing](https://composio.dev/pricing.md) currently advertises a free Hobby plan with 100,000 monthly tool calls, of which up to 20,000 can use managed apps, and a one-time USD 2 Instant credit. Instant provider charges are separate. Confirm whether the owner's account can top up without a paid platform plan. If a USD 29/month upgrade is required, reconsider the provider before committing.
- [AgentMail cold outreach policy](https://docs.agentmail.to/knowledge-base/cold-outreach) prohibits unsolicited email. The Australian [ACMA commercial messaging requirements](https://www.acma.gov.au/publications/2024-08/report/action-scams-spam-and-telemarketing-april-june-2024) require consent, sender identification, and functional unsubscribe. Existing consent and owner approval rules fit the supported use case.

Illustrative monthly usage in USD:

| Item | Quantity | Expected charge |
| --- | ---: | ---: |
| One dedicated inbox | 1 month | 2.00 |
| Basic searches | 30 | 0.24 |
| Approved individual emails | 30 | 0.06 |
| Total Instant provider charges | | 2.30 |

These are published-rate calculations, excluding taxes, exchange rates, platform subscription charges, and model inference. Inbox reads consume tool-call quota even when the Instant charge is zero. The one-time USD 2 credit alone cannot fund the illustrated month. No automatic renewal or top-up is part of the first activation. Keep the USD 10 monthly inference budget per agent and the AUD 10 protected reserve. The owner must separately approve tool spending against the operating contingency.

## Architecture

```text
Owner dashboard / Chief of Staff scheduler
              |
       Local sales service
              |
   Sales ledger and approval checks
              |
     Private MCP executor
              |
    One Composio MCP session
         |             |
     Tavily         AgentMail
```

The local service owns tool calls, account selection, permissions, reservations, and receipts. The model sees bounded business functions, not the MCP credential or arbitrary remote tools.

The existing `src/sales.ts` owns lead, draft, message, and reply state. `src/dashboard/sales-service.ts` owns approval, send orchestration, and the connection to report orders. `src/sales-mail.ts` implements the current Gmail adapter. `src/inference/chatgpt.ts` already maps local functions to Responses namespaces for both OpenAI providers. No MCP SDK or active MCP runtime is present in the current package.

Use the following data shapes in the implementation:

- Connection status distinguishes disconnected, awaiting authorization, ready, insufficient credit, expiring, and needs reconciliation.
- A mail identity contains its provider, public sender address, and stable private mailbox reference. Store the signed AgentMail inbox reference and MCP credentials outside fleet backups.
- A discover operation returns bounded, sourced organization records. A mail operation returns provider-issued message and thread IDs. An unknown outcome has its own state.
- Every paid tool call has a durable reservation, approved maximum cost, correlation ID, and recorded result or unresolved status.

The adapter must validate actual tool schemas and response envelopes. Select fixed versions or reject incompatible schema changes. An owner-approved draft binds the recipient, mailbox, subject, content, and attachments to the action. Keep send and spend approval in the local executor even if the MCP server advertises its own approval mechanism.

Do not automatically migrate an existing Gmail conversation to a new address. Preserve the recorded sender and old threads; stop or retain the old connection for those conversations according to the owner's decision.

## Implementation order

Land PR 1, then PR 2, then PR 3, then PR 4. Each depends on its predecessor. PR 5 is optional and can branch after PR 1, but should land after the sales workflow if the one-connection experience is the priority.

```text
PR 1 -> PR 2 -> PR 3 -> PR 4
    \-> PR 5 (optional)
```

All checks use Node 22. Each PR runs `pnpm typecheck` and the relevant existing tests. Drive the dashboard through the project's `verify` skill with a disposable fleet and a fixture MCP server. Keep outbound requests blocked in fixture runs. Before each PR, record trunk endpoint latency with the same fixture, payload, and browser viewport; compare repeated measurements after the change. The proposed local performance gate is no more than 100 ms added median time for a local status or sales-list request over 20 warm samples. Tool network latency is separate and must have explicit timeouts. Do not claim a live provider performance measurement from fixture runs.

### PR 1. Prove and introduce the MCP connection

- [ ] Dependencies: current local sales and inference runtime.
- [ ] Files: `package.json`, lockfile, new `src/integrations/mcp.ts`, connector tests, backup rules.
- [ ] First verify with the owner's authorized test project that Instant is available, the session can expose both toolkits, and actual charge information can be reconciled. Read tool metadata and schemas before making paid calls. If Instant is unavailable, or platform costs exceed the approved budget, stop this route before coding against an assumption.
- [ ] Use the maintained MCP TypeScript SDK and Streamable HTTP. Restrict the endpoint to the configured trusted service. Persist credentials privately and validate the tool allowlist, identity, and reconnect behavior.
- [ ] Create one fixed-tool session programmatically where supported. Do not give the raw MCP endpoint, credential, or generic execution tools to agents.
- [ ] Unit check: fixture server covers handshake, listed tools, valid results, incompatible schemas, timeouts, revocation, and redacted errors.
- [ ] Live check: an authorized test project's read-only tool discovery returns the required schemas. Disconnect and restart the local client; verify account status. No inbox provisioning or sending yet.
- [ ] Performance check: status does not contact the network on each page load. Apply the shared local latency gate.

### PR 2. Replace required search credentials with MCP discovery

- [ ] Dependencies: PR 1.
- [ ] Files: `src/sales.ts`, `src/dashboard/sales-service.ts`, new `src/integrations/mcp-sales.ts`, sales tests.
- [ ] Keep the existing daily search claim and queue-once semantics. Route a bounded public search through the MCP executor using one basic search and at most eight usable organization results per UTC day.
- [ ] Validate and persist title, URL, evidence, and time. Search results cannot qualify recipients or authorize messages. Do not collect personal contact details from search results.
- [ ] Reserve the approved tool cost before execution, record actual reported charges, and stop on unknown outcomes, unavailable credit, or changed pricing. Published price descriptions are not guaranteed maximum quotes.
- [ ] Unit check: malformed results, duplicates, depleted credit, concurrent refresh, and ambiguous tool outcomes.
- [ ] Live check: use the real Sales route with a fixture MCP search. Show cited prospects, restart, and verify a second request that day cannot trigger another search. With explicit spending authorization, repeat once against the provider.
- [ ] Performance check: compare sales-list latency with 100 existing leads. Verify one search call per day, including concurrent scheduling and manual requests.

### PR 3. Dedicated inbox and end-to-end payment workflow

- [ ] Dependencies: PR 2.
- [ ] Files: `src/sales.ts`, `src/dashboard/sales-service.ts`, `src/integrations/mcp-sales.ts`, current mail adapter, `src/orders.ts` or `src/order-operations.ts` only if a shared payment invariant needs a fix, sales and payment tests.
- [ ] Provision one mailbox after explicit owner approval of the one-month expense. Persist the returned identity and expiry. Reconcile a lost provisioning response before creating another inbox. Request explicit renewal approval.
- [ ] Poll the dedicated inbox at a bounded interval, persist a durable cursor and deduplicate message IDs. Distinguish an inbound customer enquiry from a reply to an existing sales conversation. Present a new enquiry for owner qualification before sending. Support approved documents through the existing CSV upload flow.
- [ ] Send only the stored, approved message to its single approved recipient. Preserve opt-outs, sender identification, and contact suppression. Track delivery failures and complaints where available.
- [ ] Confirm whether managed AgentMail exposes sufficient sent-message correlation and delivery evidence through MCP. The published managed send schema does not expose the native AgentMail idempotency header. Use local claims and exact sent-message reconciliation; never assume blind retries are safe.
- [ ] Preserve the invoice, exact matching receipt, deterministic comparison, and receipt recheck at report delivery. Never authorize payment or create a fake receipt through remote tools.
- [ ] Unit check: signed mailbox reference isolation, duplicate inbound events, wrong thread, opt-out, ambiguous send, expiry, insufficient credit, and rejected approvals.
- [ ] Live check: a disposable fleet with a fixture MCP server completes the current discovery-to-delivery journey. Run `src/__tests__/report-order-pay-gate.test.ts`. Test a reversed payment after report draft preparation. With explicit owner authorization, provision a real test inbox and verify a round trip with an owner-controlled recipient only. Verify actual costs and recovery using the provider's available records.
- [ ] Performance check: poll with a fixture containing 100 recorded conversations. Verify bounded page sizes, bounded calls per poll, and no overlap or duplicated side effects.

### PR 4. One-connection onboarding and release verification

- [ ] Dependencies: PR 3.
- [ ] Files: `src/dashboard/public/workspace-sales.*`, `workspace-pages.js`, `workspace-sidebar.js`, setup and finance views as needed, `src/dashboard/server.ts`, `AGENTS.md`.
- [ ] Replace the required Brave and Gmail setup forms with one **Connect business tools** entry point. Show discovered capabilities, exact setup cost, mailbox address, renewal date, and remaining approved allowance.
- [ ] Do not auto-enable paid operations when the connection is incomplete. Expose connection errors, pause, renewal, and unresolved receipt review in the existing Inbox.
- [ ] Default to the managed MCP connection for new installations. Preserve existing Gmail/Brave configurations for continuing fleets; avoid a new signup requirement for those users.
- [ ] Add an inbound enquiry flow and a copyable business address. Make clear that the address and research tools do not themselves bring customers.
- [ ] Unit check: partial capabilities, disconnected account, unavailable credits, restart and migration of preexisting sales records.
- [ ] Live check: complete setup on the disposable dashboard with one MCP fixture connection. Prove search, enquiry, approval, invoice, payment, and verified delivery. Verify desktop and 390 px mobile. Run `scripts/verify-dashboard-audit.mjs` and the existing ChatGPT plan fallback test.
- [ ] Performance check: compare Home, Inbox, and Sales load latency against the trunk baseline. Polling must not block dashboard navigation.
- [ ] Owner reviews the changed setup and Sales pages before release.

### PR 5. Optional Archipelago MCP server for an AI host

- [ ] Dependencies: PR 1. Separate from the sales provider connection.
- [ ] Files: new `src/mcp/server.ts`, CLI registration, scoped service reads, owner approval requests, documentation, tests.
- [ ] Start with local stdio and read-only agent, job, sales, and finance summaries. Add narrowly scoped draft or job-request tools only for clients that support them. Owner decisions remain in Archipelago.
- [ ] For an eligible remote host, use a separately authenticated MCP endpoint or supported private tunnel. Do not publish the existing dashboard or unrestricted finance APIs.
- [ ] Unit check: only declared tools are callable; unauthorized accounts cannot read private records.
- [ ] Live check: a real local MCP client lists agents and sales summaries from disposable state. Test eligible ChatGPT read/fetch support separately if the owner chooses that host.
- [ ] Performance check: compare MCP read latency with the equivalent local service read and apply the shared latency gate.
- [ ] Owner reviews remote access and any new write tools before enabling them.

## Research verification and unresolved questions

The current baseline passed `sales-dashboard.test.ts` and `report-order-pay-gate.test.ts` under Node 22 on 6 December 2026. The former drives discovery, agent drafting, message approval, reply tracking, invoicing, and paid delivery with fixture services. The latter checks that unpaid, short-paid, and reversed orders cannot enqueue work.

The key feasibility questions cannot be settled without an authorized provider project: Instant eligibility and top-up options, actual MCP session tool schemas, signed inbox provisioning and renewal, stable reconciliations after an uncertain send, delivery event visibility, and account-specific send restrictions. PR 1 is the decision gate; a successful fixture does not prove these provider behaviors.

No customer acquisition, revenue, mailbox delivery, or live tool charges have been demonstrated in this investigation. Connecting a mailbox and finding prospects do not establish customer demand. Use customer-initiated enquiries, requested quotes, referrals, and approved distribution channels as the sources of permission. Measure actual enquiries, accepted offers, confirmed receipts, repeat purchases, and direct costs after launch.
